import http from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocketServer, type WebSocket } from "ws";
import {
  API_PREFIX,
  PANEL_REPORTABLE_STATES,
  PROTOCOL_ID,
  PROTOCOL_MAJOR,
  PROTOCOL_MINOR,
  ProtocolError,
  isValidTransferId,
  validateBeginRequest,
  type CompanionToPanel,
  type ErrorBody,
  type StatusRecord,
  type TransferState,
} from "../../transfer-protocol/src/index.ts";
import type { CompanionConfig } from "./config.ts";
import { ClientStore, PairingManager, isAllowedHost, isAllowedOrigin, type ClientRole } from "./security.ts";
import { TransferStore, type Logger } from "./store.ts";
import { terminateAfterGrace } from "./ws-util.ts";

const RE_HEALTH = /^\/v1\/health$/;
const RE_PAIR = /^\/v1\/pair$/;
const RE_TRANSFERS = /^\/v1\/transfers$/;
const RE_TRANSFER = /^\/v1\/transfers\/([0-9a-f]{32})$/;
const RE_COMMIT = /^\/v1\/transfers\/([0-9a-f]{32})\/commit$/;
const RE_FILE = /^\/v1\/transfers\/([0-9a-f]{32})\/files\/([a-z0-9_-]{1,64})$/;
const SHA_RE = /^[0-9a-fA-F]{64}$/;

export interface Companion {
  start(): Promise<{ port: number; ipv6: boolean }>;
  stop(): Promise<void>;
  readonly store: TransferStore;
  readonly pairing: PairingManager;
  readonly clients: ClientStore;
  panelCount(): number;
}

export function createCompanion(cfg: CompanionConfig, log: Logger): Companion {
  const store = new TransferStore(cfg, log);
  const clients = new ClientStore(cfg.dataDir);
  const pairing = new PairingManager(cfg.pairing);
  const panels = new Set<WebSocket>();
  let boundPort = cfg.port;
  let sweeper: NodeJS.Timeout | undefined;

  // ---------- helpers ----------

  function securityHeaders(res: ServerResponse): void {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
  }

  /**
   * Read and throw away the rest of a request body, bounded by bytes and time. Resolves true if the whole body
   * was consumed. The caller only responds after this resolves, so the connection is never closed under a client
   * that is still sending (a close with unread inbound data is a TCP reset, and after a reset Windows clients
   * discard the response they were about to read).
   */
  function discardBody(req: IncomingMessage): Promise<boolean> {
    return new Promise((resolve) => {
      if (req.readableEnded) return resolve(true);
      if (req.destroyed) return resolve(false);
      let bytes = 0;
      const finish = (complete: boolean): void => {
        clearTimeout(timer);
        req.off("data", onData);
        req.off("end", onEnd);
        req.off("close", onClose);
        resolve(complete);
      };
      const onData = (chunk: Buffer): void => {
        bytes += chunk.length;
        if (bytes > cfg.earlyRejectDrain.maxBytes) finish(false);
      };
      const onEnd = (): void => finish(true);
      const onClose = (): void => finish(false);
      const timer = setTimeout(() => finish(false), cfg.earlyRejectDrain.maxMs);
      req.on("data", onData);
      req.once("end", onEnd);
      req.once("close", onClose);
      req.resume();
    });
  }

  function hasUnreadBody(req: IncomingMessage): boolean {
    if (req.readableEnded) return false;
    return req.headers["transfer-encoding"] !== undefined || Number(req.headers["content-length"] ?? 0) > 0;
  }

  /**
   * For a response that has already been written but not ended: keep discarding the request body until it
   * finishes or the linger time passes, then end the response, which closes the socket.
   */
  function lingerThenEnd(req: IncomingMessage, res: ServerResponse): void {
    const finish = (): void => {
      clearTimeout(timer);
      req.off("end", finish);
      req.off("close", finish);
      if (!res.writableEnded && !res.destroyed) res.end();
    };
    const timer = setTimeout(finish, cfg.earlyRejectLingerMs);
    req.once("end", finish);
    req.once("close", finish);
    req.resume();
  }

  async function sendJson(req: IncomingMessage, res: ServerResponse, status: number, body: unknown): Promise<void> {
    securityHeaders(res);
    const text = JSON.stringify(body);
    const drained = hasUnreadBody(req) ? await discardBody(req) : true;
    if (res.headersSent || res.writableEnded || res.destroyed) return;
    // If the client is still sending past our drain limits, answer now and close later; the connection cannot be reused.
    if (!drained) res.setHeader("Connection", "close");
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(text) });
    if (drained) {
      res.end(text);
      return;
    }
    // Content-Length is set, so the client has the complete response now, while the socket is still open. Ending
    // the response at once would reset the connection, and a Windows client would lose what it had not yet read.
    res.write(text);
    lingerThenEnd(req, res);
  }

  async function sendError(req: IncomingMessage, res: ServerResponse, err: unknown): Promise<void> {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    if (err instanceof ProtocolError) {
      const body: ErrorBody = { error: { code: err.code, message: err.message } };
      await sendJson(req, res, err.httpStatus, body);
      return;
    }
    log("http.error", { name: (err as Error)?.name ?? "unknown" });
    const body: ErrorBody = { error: { code: "E_INTERNAL", message: "Internal error" } };
    await sendJson(req, res, 500, body);
  }

  /**
   * Read a bounded JSON body. Listener-based on purpose: stopping early must NOT destroy the request stream
   * (which would destroy the socket before the error response can be sent); the unread remainder is discarded
   * by sendJson via discardBody.
   */
  function readJson(req: IncomingMessage, max: number): Promise<unknown> {
    const ct = req.headers["content-type"] ?? "";
    if (!ct.toLowerCase().startsWith("application/json")) return Promise.reject(new ProtocolError("E_BAD_REQUEST", "Content-Type must be application/json", 415));
    const declared = req.headers["content-length"];
    if (declared !== undefined && Number(declared) > max) return Promise.reject(new ProtocolError("E_TOO_LARGE", "Body too large", 413));
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let size = 0;
      const cleanup = (): void => {
        req.off("data", onData);
        req.off("end", onEnd);
        req.off("error", onError);
        req.off("close", onClose);
      };
      const onData = (chunk: Buffer): void => {
        size += chunk.length;
        if (size > max) {
          cleanup();
          req.pause(); // stop collecting; sendJson will discard the remainder under its limits
          reject(new ProtocolError("E_TOO_LARGE", "Body too large", 413));
          return;
        }
        chunks.push(chunk);
      };
      const onEnd = (): void => {
        cleanup();
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        } catch {
          reject(new ProtocolError("E_BAD_REQUEST", "Body is not valid JSON", 400));
        }
      };
      const onError = (): void => {
        cleanup();
        reject(new ProtocolError("E_BAD_REQUEST", "Request body could not be read", 400));
      };
      const onClose = (): void => {
        if (!req.readableEnded) onError();
      };
      req.on("data", onData);
      req.once("end", onEnd);
      req.once("error", onError);
      req.once("close", onClose);
    });
  }

  function bearer(req: IncomingMessage): string | undefined {
    const h = req.headers["authorization"];
    if (typeof h !== "string") return undefined;
    const m = /^Bearer ([A-Za-z0-9_-]{20,100})$/.exec(h);
    return m?.[1];
  }

  function requireRole(req: IncomingMessage, role: ClientRole): void {
    const c = clients.authenticate(bearer(req));
    if (!c || c.role !== role) throw new ProtocolError("E_UNAUTHORIZED", "Missing or invalid credentials", 401);
  }

  function applyCors(req: IncomingMessage, res: ServerResponse): void {
    const origin = req.headers["origin"];
    res.setHeader("Vary", "Origin");
    if (origin === "null") res.setHeader("Access-Control-Allow-Origin", "null");
  }

  // ---------- HTTP routing ----------

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? "";
    const url = req.url ?? "";

    if (!isAllowedHost(req.headers["host"], boundPort)) throw new ProtocolError("E_BAD_HOST", "Host not allowed", 403);
    const origin = req.headers["origin"];
    if (!isAllowedOrigin(typeof origin === "string" ? origin : undefined) || Array.isArray(origin)) {
      throw new ProtocolError("E_BAD_ORIGIN", "Origin not allowed", 403);
    }
    if (!url.startsWith(`${API_PREFIX}/`) || url.includes("?") || url.includes("#") || url.length > 200) {
      throw new ProtocolError("E_NOT_FOUND", "Not found", 404);
    }
    applyCors(req, res);

    if (method === "OPTIONS") {
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, X-Content-SHA256");
      res.setHeader("Access-Control-Max-Age", "600");
      if (req.headers["access-control-request-private-network"] === "true") res.setHeader("Access-Control-Allow-Private-Network", "true");
      securityHeaders(res);
      res.writeHead(204);
      res.end();
      return;
    }

    // ----- public routes -----
    if (RE_HEALTH.test(url)) {
      if (method !== "GET") throw new ProtocolError("E_METHOD_NOT_ALLOWED", "Use GET", 405);
      await sendJson(req, res, 200, { protocol: PROTOCOL_ID, major: PROTOCOL_MAJOR, minor: PROTOCOL_MINOR, companionVersion: cfg.companionVersion });
      return;
    }

    if (RE_PAIR.test(url)) {
      if (method !== "POST") throw new ProtocolError("E_METHOD_NOT_ALLOWED", "Use POST", 405);
      const body = (await readJson(req, 2048)) as Record<string, unknown>;
      const code = body?.["code"];
      const role = body?.["role"];
      const name = body?.["name"];
      if (typeof code !== "string" || code.length > 32 || (role !== "plugin" && role !== "panel") || typeof name !== "string" || name.length < 1 || name.length > 60) {
        throw new ProtocolError("E_BAD_REQUEST", "Expected { code, role: 'plugin'|'panel', name }", 400);
      }
      const outcome = pairing.redeem(code);
      if (outcome === "locked") throw new ProtocolError("E_PAIRING_LOCKED", "Too many failed attempts; try again later", 429);
      if (outcome === "invalid") throw new ProtocolError("E_PAIRING_FAILED", "Pairing code invalid or expired", 401);
      const { clientId, token } = await clients.add(role, name.replace(/[^\w .-]/g, "_"));
      log("pair.ok", { clientId, role });
      await sendJson(req, res, 201, { clientId, token, role });
      return;
    }

    // ----- authenticated plugin routes -----
    if (RE_TRANSFERS.test(url)) {
      if (method !== "POST") throw new ProtocolError("E_METHOD_NOT_ALLOWED", "Use POST", 405);
      requireRole(req, "plugin");
      const body = await readJson(req, cfg.limits.maxControlBodyBytes);
      const parsed = validateBeginRequest(body, cfg.limits);
      if (!parsed.ok) {
        const status = parsed.code === "E_TOO_LARGE" ? 413 : 400;
        throw new ProtocolError(parsed.code, parsed.message, status);
      }
      await store.begin(parsed.value);
      await sendJson(req, res, 201, { transferId: parsed.value.transferId, state: "receiving" satisfies TransferState });
      return;
    }

    let m = RE_FILE.exec(url);
    if (m) {
      if (method !== "PUT") throw new ProtocolError("E_METHOD_NOT_ALLOWED", "Use PUT", 405);
      requireRole(req, "plugin");
      const clHeader = req.headers["content-length"];
      const contentLength = typeof clHeader === "string" && /^\d{1,12}$/.test(clHeader) ? Number(clHeader) : undefined;
      const shaHeader = req.headers["x-content-sha256"];
      if (shaHeader !== undefined && (typeof shaHeader !== "string" || !SHA_RE.test(shaHeader))) {
        throw new ProtocolError("E_BAD_REQUEST", "Invalid X-Content-SHA256", 400);
      }
      const result = await store.putFile(m[1]!, m[2]!, req, contentLength, shaHeader as string | undefined);
      await sendJson(req, res, 200, { fileId: m[2], size: result.size, sha256: result.sha256 });
      return;
    }

    m = RE_COMMIT.exec(url);
    if (m) {
      if (method !== "POST") throw new ProtocolError("E_METHOD_NOT_ALLOWED", "Use POST", 405);
      requireRole(req, "plugin");
      req.resume();
      const id = m[1]!;
      const result = await store.commit(id);
      await sendJson(req, res, 200, { transferId: id, state: "committed" satisfies TransferState, fileCount: result.fileCount, totalBytes: result.totalBytes });
      broadcast({ type: "transfer.committed", transferId: id, path: result.path });
      return;
    }

    m = RE_TRANSFER.exec(url);
    if (m) {
      requireRole(req, "plugin");
      const id = m[1]!;
      if (method === "GET") {
        await sendJson(req, res, 200, await store.getStatus(id));
        return;
      }
      if (method === "DELETE") {
        await store.abort(id);
        await sendJson(req, res, 200, { transferId: id, state: "aborted" satisfies TransferState });
        return;
      }
      throw new ProtocolError("E_METHOD_NOT_ALLOWED", "Use GET or DELETE", 405);
    }

    throw new ProtocolError("E_NOT_FOUND", "Not found", 404);
  }

  function makeHttpServer(): http.Server {
    const server = http.createServer({ maxHeaderSize: 16 * 1024 }, (req, res) => {
      route(req, res).catch((err) => sendError(req, res, err)).catch(() => res.destroy());
    });
    server.headersTimeout = 10_000;
    server.keepAliveTimeout = 5_000;
    server.timeout = 60_000; // socket inactivity
    server.on("clientError", (_err, socket) => {
      if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      else socket.destroy();
    });
    return server;
  }

  // ---------- WebSocket (panel) ----------

  const wss = new WebSocketServer({ noServer: true, maxPayload: cfg.limits.maxWsMessageBytes, perMessageDeflate: false });

  function send(ws: WebSocket, msg: CompanionToPanel): void {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
  }

  function broadcast(msg: CompanionToPanel): void {
    for (const ws of panels) send(ws, msg);
  }

  function rejectUpgrade(socket: import("node:stream").Duplex, status: string): void {
    socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
    socket.destroy();
  }

  function onUpgrade(req: IncomingMessage, socket: import("node:stream").Duplex, head: Buffer): void {
    const origin = req.headers["origin"];
    if (req.url !== `${API_PREFIX}/panel`) return rejectUpgrade(socket, "404 Not Found");
    if (!isAllowedHost(req.headers["host"], boundPort)) return rejectUpgrade(socket, "403 Forbidden");
    if (Array.isArray(origin) || !isAllowedOrigin(origin)) return rejectUpgrade(socket, "403 Forbidden");
    wss.handleUpgrade(req, socket, head, (ws) => handlePanel(ws));
  }

  function handlePanel(ws: WebSocket): void {
    let authed = false;
    const timer = setTimeout(() => {
      if (!authed) ws.close(4401, "auth timeout");
    }, cfg.wsAuthTimeoutMs);

    ws.on("close", () => {
      clearTimeout(timer);
      panels.delete(ws);
    });
    ws.on("error", () => terminateAfterGrace(ws, cfg.wsErrorGraceMs));

    // Messages from one connection are processed strictly in order. Handling them concurrently let a
    // "built" report race ahead of the preceding "building" write and be rejected as an illegal transition.
    let chain: Promise<void> = Promise.resolve();
    ws.on("message", (data, isBinary) => {
      chain = chain.then(() => onMessage(data, isBinary)).catch(() => ws.terminate());
    });

    async function onMessage(data: import("ws").RawData, isBinary: boolean): Promise<void> {
      if (isBinary) return ws.close(4400, "text only");
      let msg: unknown;
      try {
        msg = JSON.parse(data.toString("utf8"));
      } catch {
        return ws.close(4400, "bad json");
      }
      if (typeof msg !== "object" || msg === null) return ws.close(4400, "bad message");
      const m = msg as Record<string, unknown>;

      if (!authed) {
        if (m["type"] !== "auth" || typeof m["token"] !== "string") return ws.close(4401, "auth required");
        const c = clients.authenticate(m["token"]);
        if (!c || c.role !== "panel") return ws.close(4401, "unauthorized");
        authed = true;
        clearTimeout(timer);
        panels.add(ws);
        send(ws, { type: "authenticated" });
        send(ws, { type: "hello", protocolMajor: PROTOCOL_MAJOR, companionVersion: cfg.companionVersion });
        for (const p of await store.listPending()) send(ws, { type: "transfer.committed", transferId: p.transferId, path: p.path });
        return;
      }

      if (m["type"] === "transfer.status") {
        const id = m["transferId"];
        const state = m["state"];
        const summary = parseSummary(m["summary"]);
        if (!isValidTransferId(id) || typeof state !== "string" || !(PANEL_REPORTABLE_STATES as readonly string[]).includes(state)) {
          return send(ws, { type: "error", code: "E_BAD_REQUEST", message: "Invalid transfer.status" });
        }
        try {
          await store.setStatus(id, state as TransferState, summary);
        } catch (err) {
          const e = err instanceof ProtocolError ? err : new ProtocolError("E_INTERNAL", "Internal error", 500);
          send(ws, { type: "error", code: e.code, message: e.message });
        }
        return;
      }
      send(ws, { type: "error", code: "E_BAD_REQUEST", message: "Unknown message type" });
    }
  }

  function parseSummary(v: unknown): StatusRecord["summary"] | undefined {
    if (typeof v !== "object" || v === null) return undefined;
    const s = v as Record<string, unknown>;
    const warnings = Number(s["warnings"]);
    const errors = Number(s["errors"]);
    if (!Number.isFinite(warnings) || !Number.isFinite(errors)) return undefined;
    const out: NonNullable<StatusRecord["summary"]> = { warnings: Math.max(0, Math.trunc(warnings)), errors: Math.max(0, Math.trunc(errors)) };
    if (typeof s["durationMs"] === "number" && Number.isFinite(s["durationMs"])) out.durationMs = Math.trunc(s["durationMs"]);
    if (typeof s["message"] === "string") out.message = s["message"].slice(0, 300);
    return out;
  }

  // ---------- lifecycle ----------

  const servers: http.Server[] = [];

  return {
    store,
    pairing,
    clients,
    panelCount: () => panels.size,

    async start() {
      await store.init();
      await clients.load();
      const s4 = makeHttpServer();
      s4.on("upgrade", onUpgrade);
      await new Promise<void>((resolve, reject) => {
        s4.once("error", reject);
        s4.listen(cfg.port, "127.0.0.1", () => resolve());
      });
      servers.push(s4);
      boundPort = (s4.address() as AddressInfo).port;

      let ipv6 = false;
      if (cfg.listenIPv6) {
        const s6 = makeHttpServer();
        s6.on("upgrade", onUpgrade);
        try {
          await new Promise<void>((resolve, reject) => {
            s6.once("error", reject);
            s6.listen(boundPort, "::1", () => resolve());
          });
          servers.push(s6);
          ipv6 = true;
        } catch (err) {
          log("listen.ipv6.unavailable", { code: (err as NodeJS.ErrnoException).code ?? "unknown" });
        }
      }
      sweeper = setInterval(() => {
        void store.expireStale().then(() => store.prune()).catch(() => {});
      }, 60_000);
      sweeper.unref();
      log("listening", { port: boundPort, ipv6 });
      return { port: boundPort, ipv6 };
    },

    async stop() {
      if (sweeper) clearInterval(sweeper);
      for (const ws of panels) ws.terminate();
      panels.clear();
      await Promise.all(
        servers.map(
          (s) =>
            new Promise<void>((resolve) => {
              s.closeAllConnections();
              s.close(() => resolve());
            }),
        ),
      );
      servers.length = 0;
    },
  };
}
