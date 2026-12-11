import { homedir } from "node:os";
import { join } from "node:path";
import { DEFAULT_LIMITS, DEFAULT_PORT, type Limits } from "../../transfer-protocol/src/index.ts";

export interface CompanionConfig {
  port: number;
  listenIPv6: boolean;
  dataDir: string;
  limits: Limits;
  /** Committed transfers in a terminal state beyond this count are deleted, oldest first. */
  retainTransfers: number;
  /** Receiving transfers idle longer than this are expired. */
  stagingTtlMs: number;
  companionVersion: string;
  pairing: { ttlMs: number; maxUses: number; maxFailures: number; failureWindowMs: number; lockMs: number };
  wsAuthTimeoutMs: number;
  /**
   * When a request is rejected before its body was read, the body is read and discarded (up to these limits)
   * before the error is sent, so the connection is never reset under a client that is still sending. Past a
   * limit the error is sent immediately and the connection is closed after earlyRejectLingerMs.
   */
  earlyRejectDrain: { maxBytes: number; maxMs: number };
  /**
   * Past a drain limit, how long to keep reading after the error was sent and before closing. Closing at once
   * resets the connection, and a Windows client then loses the response it had not read yet.
   */
  earlyRejectLingerMs: number;
  /** After a WebSocket 'error', how long to let the close handshake finish before terminating the socket. */
  wsErrorGraceMs: number;
}

export function defaultDataDir(platform: string = process.platform, env: NodeJS.ProcessEnv = process.env): string {
  if (platform === "win32") return join(env["LOCALAPPDATA"] ?? join(homedir(), "AppData", "Local"), "FigmaToAE");
  return join(env["XDG_DATA_HOME"] ?? join(homedir(), ".local", "share"), "figma-to-ae");
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, overrides: Partial<CompanionConfig> = {}): CompanionConfig {
  const portRaw = env["FTA_PORT"];
  const port = portRaw !== undefined ? Number(portRaw) : DEFAULT_PORT;
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error(`Invalid FTA_PORT: ${String(portRaw)}`);
  return {
    port,
    listenIPv6: env["FTA_IPV6"] !== "0",
    dataDir: env["FTA_DATA_DIR"] ?? defaultDataDir(),
    limits: { ...DEFAULT_LIMITS },
    retainTransfers: 20,
    stagingTtlMs: 60 * 60 * 1000,
    companionVersion: "0.1.0",
    pairing: { ttlMs: 10 * 60 * 1000, maxUses: 4, maxFailures: 5, failureWindowMs: 60 * 1000, lockMs: 60 * 1000 },
    wsAuthTimeoutMs: 5000,
    earlyRejectDrain: { maxBytes: 64 * 1024 * 1024, maxMs: 10_000 },
    earlyRejectLingerMs: 2000,
    wsErrorGraceMs: 2000,
    ...overrides,
  };
}
