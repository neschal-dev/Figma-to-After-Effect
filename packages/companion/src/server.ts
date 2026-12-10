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

  function sendJson(req: IncomingMessage, res: ServerResponse, status: number, body: unknown): void {
    securityHeaders(res);
    const text = JSON.stringify(body);
    // If we have not consumed the request body, the connection cannot be reused safely.
    const unread = !req.readableEnded && (req.method === "PUT" || req.method === "POST");
    if (unread) res.setHeader("Connection", "close");
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(text) });
    res.end(text, () => {
      if (unread) req.destroy();
    });
  }

  function sendError(req: IncomingMessage, res: ServerResponse, err: unknown): void {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    if (err instanceof ProtocolError) {
      const body: ErrorBody = { error: { code: err.code, message: err.message } };
      sendJson(req, res, err.httpStatus, body);
      return;
    }
    log("http.error", { name: (err as Error)?.name ?? "unknown" });
    const body: ErrorBody = { error: { code: "E_INTERNAL", message: "Internal error" } };
    sendJson(req, res, 500, body);
  }

  async function readJson(req: IncomingMessage, max: number): Promise<unknown> {
    const ct = req.headers["content-type"] ?? "";
    if (!ct.toLowerCase().startsWith("application/json")) throw new ProtocolError("E_BAD_REQUEST", "Content-Type must be application/json", 415);
    const declared = req.headers["content-length"];
    if (declared !== undefined && Number(declared) > max) throw new ProtocolError("E_TOO_LARGE", "Body too large", 413);
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > max) throw new ProtocolError("E_TOO_LARGE", "Body too large", 413);
      chunks.push(chunk as Buffer);
    }
    try {
      return JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      throw new ProtocolError("E_BAD_REQUEST", "Body is not valid JSON", 400);
    }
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
      sendJson(req, res, 200, { protocol: PROTOCOL_ID, major: PROTOCOL_MAJOR, minor: PROTOCOL_MINOR, companionVersion: cfg.companionVersion });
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
      sendJson(req, res, 201, { clientId, token, role });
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
      sendJson(req, res, 201, { transferId: parsed.value.transferId, state: "receiving" satisfies TransferState });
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
      sendJson(req, res, 200, { fileId: m[2], size: result.size, sha256: result.sha256 });
      return;
    }

    m = RE_COMMIT.exec(url);
    if (m) {
      if (method !== "POST") throw new ProtocolError("E_METHOD_NOT_ALLOWED", "Use POST", 405);
      requireRole(req, "plugin");
      req.resume();
      const id = m[1]!;
      const result = await store.commit(id);
      sendJson(req, res, 200, { transferId: id, state: "committed" satisfies TransferState, fileCount: result.fileCount, totalBytes: result.totalBytes });
      broadcast({ type: "transfer.committed", transferId: id, path: result.path });
      return;
    }

    m = RE_TRANSFER.exec(url);
    if (m) {
      requireRole(req, "plugin");
      const id = m[1]!;
      if (method === "GET") {
        sendJson(req, res, 200, await store.getStatus(id));
        return;
      }
      if (method === "DELETE") {
        await store.abort(id);
        sendJson(req, res, 200, { transferId: id, state: "aborted" satisfies TransferState });
        return;
      }
      throw new ProtocolError("E_METHOD_NOT_ALLOWED", "Use GET or DELETE", 405);
    }

    throw new ProtocolError("E_NOT_FOUND", "Not found", 404);
  }

  function makeHttpServer(): http.Server {
    const server = http.createServer({ maxHeaderSize: 16 * 1024 }, (req, res) => {
      route(req, res).catch((err) => sendError(req, res, err));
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
    ws.on("error", () => ws.terminate());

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
