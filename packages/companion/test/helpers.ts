import http from "node:http";
import net from "node:net";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, type CompanionConfig } from "../src/config.ts";
import { createCompanion, type Companion } from "../src/server.ts";
import { PROTOCOL_ID } from "../../transfer-protocol/src/index.ts";

export interface Harness {
  companion: Companion;
  cfg: CompanionConfig;
  port: number;
  dir: string;
  logs: Array<{ event: string; fields?: Record<string, unknown> }>;
  stop(): Promise<void>;
}

export async function startHarness(overrides: Partial<CompanionConfig> = {}): Promise<Harness> {
  const dir = mkdtempSync(join(tmpdir(), "fta-test-"));
  const cfg = loadConfig({ FTA_PORT: "47822" }, { port: 0 as number, listenIPv6: false, dataDir: dir, ...overrides });
  const logs: Harness["logs"] = [];
  const companion = createCompanion(cfg, (event, fields) => logs.push({ event, fields }));
  const { port } = await companion.start();
  return {
    companion,
    cfg,
    port,
    dir,
    logs,
    async stop() {
      await companion.stop();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export interface Reply {
  status: number;
  headers: http.IncomingHttpHeaders;
  json: any;
  raw: string;
}

export function request(
  port: number,
  opts: { method: string; path: string; headers?: Record<string, string>; body?: Buffer | string },
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const body = typeof opts.body === "string" ? Buffer.from(opts.body) : opts.body;
    const headers: Record<string, string> = { Host: `localhost:${port}`, ...(opts.headers ?? {}) };
    if (body && headers["Content-Length"] === undefined) headers["Content-Length"] = String(body.length);
    const req = http.request({ host: "127.0.0.1", port, method: opts.method, path: opts.path, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        let json: any = undefined;
        try {
          json = raw ? JSON.parse(raw) : undefined;
        } catch {
          /* not json */
        }
        resolve({ status: res.statusCode ?? 0, headers: res.headers, json, raw });
      });
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

export async function pair(h: Harness, role: "plugin" | "panel", code?: string): Promise<string> {
  const r = await request(h.port, {
    method: "POST",
    path: "/v1/pair",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code: code ?? h.companion.pairing.display(), role, name: `test-${role}` }),
  });
  if (r.status !== 201) throw new Error(`pairing failed: ${r.status} ${r.raw}`);
  return r.json.token as string;
}

export const sha256 = (b: Buffer | string): string => createHash("sha256").update(b).digest("hex");

export function authJson(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
}

export function newTransferId(): string {
  return randomBytes(16).toString("hex");
}

export function beginBody(id: string, files: Array<{ id: string; path: string; mime: string; data: Buffer; role?: string }>): Record<string, unknown> {
  return {
    protocol: { id: PROTOCOL_ID, major: 1, minor: 0 },
    transferId: id,
    source: { app: "figma", pluginVersion: "0.1.0" },
    irVersion: { major: 1, minor: 0 },
    frame: { nodeId: "1:2", name: "Frame", width: 400, height: 300 },
    files: files.map((f) => ({ id: f.id, role: f.role ?? (f.mime === "application/json" ? "ir" : "asset"), path: f.path, mime: f.mime, size: f.data.length })),
  };
}

/** Raw socket upload that sends only part of the body, then optionally stalls or aborts. */
export function rawPartialUpload(port: number, path: string, token: string, declared: number, sent: Buffer): { socket: net.Socket; ready: Promise<void> } {
  const socket = net.connect(port, "127.0.0.1");
  const ready = new Promise<void>((resolve) => {
    socket.on("connect", () => {
      socket.write(
        `PUT ${path} HTTP/1.1\r\nHost: localhost:${port}\r\nAuthorization: Bearer ${token}\r\nContent-Type: application/octet-stream\r\nContent-Length: ${declared}\r\n\r\n`,
      );
      socket.write(sent, () => resolve());
    });
  });
  socket.on("error", () => {});
  return { socket, ready };
}

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
