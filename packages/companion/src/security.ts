import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { promises as fsp } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "./fsutil.ts";
import type { CompanionConfig } from "./config.ts";

export function sha256hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

/**
 * DNS-rebinding defence: a request must be addressed to one of our own loopback names and port.
 * A malicious page that rebinds its domain to 127.0.0.1 still sends Host: evil.example.
 */
export function isAllowedHost(hostHeader: string | undefined, port: number): boolean {
  if (!hostHeader) return false;
  const h = hostHeader.toLowerCase();
  return h === `localhost:${port}` || h === `127.0.0.1:${port}` || h === `[::1]:${port}`;
}

/**
 * Origin hygiene. Figma plugin iframes and CEP panels (file://) send "Origin: null"; non-browser clients
 * send none. Any real web origin (https://evil.example) is refused outright.
 *
 * NOTE: this is NOT an authentication boundary. A sandboxed iframe on any web page can also produce
 * "Origin: null". Authentication (bearer token) is what protects the API.
 */
export function isAllowedOrigin(originHeader: string | undefined): boolean {
  return originHeader === undefined || originHeader === "null";
}

export type ClientRole = "plugin" | "panel";

interface ClientRecord {
  clientId: string;
  role: ClientRole;
  name: string;
  tokenHash: string; // sha256 hex of the token; the token itself is never stored
  createdAt: string;
}

export class ClientStore {
  private clients: ClientRecord[] = [];
  private readonly file: string;

  constructor(dataDir: string) {
    this.file = join(dataDir, "companion", "clients.json");
  }

  async load(): Promise<void> {
    try {
      const parsed = JSON.parse(await fsp.readFile(this.file, "utf8")) as { clients?: ClientRecord[] };
      this.clients = Array.isArray(parsed.clients) ? parsed.clients : [];
    } catch {
      this.clients = [];
    }
  }

  async add(role: ClientRole, name: string): Promise<{ clientId: string; token: string }> {
    const token = randomBytes(32).toString("base64url"); // 256-bit
    const clientId = randomBytes(8).toString("hex");
    this.clients.push({ clientId, role, name, tokenHash: sha256hex(token), createdAt: new Date().toISOString() });
    await writeFileAtomic(this.file, JSON.stringify({ clients: this.clients }, null, 2));
    return { clientId, token };
  }

  /** Constant-time comparison of token digests. Returns the matching client, or null. */
  authenticate(token: string | undefined): ClientRecord | null {
    if (!token || token.length > 200) return null;
    const digest = createHash("sha256").update(token).digest();
    let match: ClientRecord | null = null;
    for (const c of this.clients) {
      const stored = Buffer.from(c.tokenHash, "hex");
      if (stored.length === digest.length && timingSafeEqual(stored, digest)) match = c; // no early exit
    }
    return match;
  }

  async revoke(clientId: string): Promise<boolean> {
    const before = this.clients.length;
    this.clients = this.clients.filter((c) => c.clientId !== clientId);
    if (this.clients.length === before) return false;
    await writeFileAtomic(this.file, JSON.stringify({ clients: this.clients }, null, 2));
    return true;
  }

  list(): Array<Pick<ClientRecord, "clientId" | "role" | "name" | "createdAt">> {
    return this.clients.map(({ clientId, role, name, createdAt }) => ({ clientId, role, name, createdAt }));
  }
}

const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no I, L, O, 0, 1

export class PairingManager {
  private code = "";
  private expiresAt = 0;
  private usesLeft = 0;
  private failures: number[] = [];
  private lockedUntil = 0;

  private readonly cfg: CompanionConfig["pairing"];
  private readonly now: () => number;

  constructor(cfg: CompanionConfig["pairing"], now: () => number = Date.now) {
    this.cfg = cfg;
    this.now = now;
    this.issue();
  }

  issue(): { code: string; expiresAt: number } {
    let c = "";
    for (let i = 0; i < 8; i++) c += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
    this.code = c;
    this.expiresAt = this.now() + this.cfg.ttlMs;
    this.usesLeft = this.cfg.maxUses;
    return { code: this.display(), expiresAt: this.expiresAt };
  }

  display(): string {
    return `${this.code.slice(0, 4)}-${this.code.slice(4)}`;
  }

  expiry(): number {
    return this.expiresAt;
  }

  isLocked(): boolean {
    return this.now() < this.lockedUntil;
  }

  /** Returns "ok", "invalid" (wrong/expired/used up) or "locked" (too many recent failures). */
  redeem(input: string): "ok" | "invalid" | "locked" {
    const t = this.now();
    if (t < this.lockedUntil) return "locked";
    this.failures = this.failures.filter((f) => t - f < this.cfg.failureWindowMs);
    const normalized = input.toUpperCase().replace(/[^A-Z0-9]/g, "");
    const a = Buffer.from(normalized.padEnd(16, "\0").slice(0, 16));
    const b = Buffer.from(this.code.padEnd(16, "\0").slice(0, 16));
    const same = timingSafeEqual(a, b) && normalized.length === this.code.length;
    if (same && t < this.expiresAt && this.usesLeft > 0) {
      this.usesLeft--;
      this.failures = [];
      return "ok";
    }
    this.failures.push(t);
    if (this.failures.length >= this.cfg.maxFailures) {
      this.lockedUntil = t + this.cfg.lockMs;
      this.failures = [];
      return "locked";
    }
    return "invalid";
  }
}
