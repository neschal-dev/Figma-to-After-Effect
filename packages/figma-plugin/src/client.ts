import { API_PREFIX, PROTOCOL_ID, PROTOCOL_MAJOR, PROTOCOL_MINOR, type BeginRequest, type StatusRecord } from "../../transfer-protocol/src/index.ts";

/** The subset of Figma's main-thread fetch we use (see FetchOptions/FetchResponse in @figma/plugin-typings). */
export type FetchLike = (
  url: string,
  init?: { method?: string; headers?: { [name: string]: string }; body?: Uint8Array | string },
) => Promise<{ ok: boolean; status: number; json(): Promise<any>; text(): Promise<string> }>;

export class CompanionError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = "CompanionError";
    this.code = code;
    this.status = status;
  }
}

export interface ClientOptions {
  fetch: FetchLike;
  baseUrl: string;
  getToken: () => string | null;
  /** Per-request timeout. Figma's fetch has no AbortSignal, so this stops waiting; it cannot cancel the request. */
  timeoutMs?: number;
}

export interface Client {
  health(): Promise<{ protocol: string; major: number; minor: number; companionVersion: string }>;
  pair(code: string, name: string): Promise<{ token: string; clientId: string }>;
  begin(req: BeginRequest): Promise<void>;
  putFile(transferId: string, fileId: string, bytes: Uint8Array): Promise<{ size: number; sha256: string }>;
  commit(transferId: string): Promise<void>;
  status(transferId: string): Promise<StatusRecord>;
  abort(transferId: string): Promise<void>;
}

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new CompanionError("E_TIMEOUT", `${label} timed out after ${Math.round(ms / 1000)} s`, 0)), ms);
    p.then(
      (v) => { clearTimeout(t); resolve(v); },
      (e) => { clearTimeout(t); reject(e); },
    );
  });
}

export function createClient(opts: ClientOptions): Client {
  const timeoutMs = opts.timeoutMs ?? 120_000;

  async function call<T>(method: string, path: string, body: Uint8Array | string | undefined, contentType: string | null, auth: boolean): Promise<T> {
    const headers: { [k: string]: string } = {};
    if (contentType) headers["Content-Type"] = contentType;
    if (auth) {
      const token = opts.getToken();
      if (!token) throw new CompanionError("E_UNAUTHORIZED", "Not paired with the companion yet", 401);
      headers["Authorization"] = `Bearer ${token}`;
    }
    let res;
    try {
      res = await withTimeout(opts.fetch(`${opts.baseUrl}${API_PREFIX}${path}`, { method, headers, ...(body !== undefined ? { body } : {}) }), timeoutMs, `${method} ${path}`);
    } catch (e) {
      if (e instanceof CompanionError) throw e;
      throw new CompanionError("E_NETWORK", "Cannot reach the companion. Is it running, and is its port listed in the plugin manifest (devAllowedDomains)?", 0);
    }
    let payload: any = null;
    try {
      payload = await res.json();
    } catch {
      /* empty or non-JSON body */
    }
    if (!res.ok) {
      const err = payload?.error;
      throw new CompanionError(String(err?.code ?? "E_HTTP"), String(err?.message ?? `HTTP ${res.status}`), res.status);
    }
    return payload as T;
  }

  const json = (v: unknown): string => JSON.stringify(v);

  return {
    health: () => call("GET", "/health", undefined, null, false),
    async pair(code, name) {
      const r = await call<{ token: string; clientId: string }>("POST", "/pair", json({ code, role: "plugin", name }), "application/json", false);
      return { token: r.token, clientId: r.clientId };
    },
    async begin(req) {
      await call("POST", "/transfers", json(req), "application/json", true);
    },
    putFile: (id, fileId, bytes) => call("PUT", `/transfers/${id}/files/${fileId}`, bytes, "application/octet-stream", true),
    async commit(id) {
      await call("POST", `/transfers/${id}/commit`, undefined, null, true);
    },
    status: (id) => call("GET", `/transfers/${id}`, undefined, null, true),
    async abort(id) {
      await call("DELETE", `/transfers/${id}`, undefined, null, true);
    },
  };
}

export const PROTOCOL_DESCRIPTOR = { id: PROTOCOL_ID, major: PROTOCOL_MAJOR, minor: PROTOCOL_MINOR } as const;
