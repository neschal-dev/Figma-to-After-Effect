// CEP panel glue. No Node.js: it only talks to the companion over WebSocket/HTTP and calls ExtendScript.
import { API_PREFIX, DEFAULT_PORT, type CompanionToPanel, type PanelToCompanion } from "../../../packages/transfer-protocol/src/index.ts";
import { bridgeFunctions, cepApiVersion, evalScript, hasBridge, hostEnvironment } from "./host-bridge.ts";
import { buildCall, createRunner } from "./runner.ts";

const PORT = DEFAULT_PORT;
const TOKEN_KEY = "figma-to-ae.panel-token";
const $ = (id: string): HTMLElement => document.getElementById(id)!;

let token: string | null = null;
let ws: WebSocket | null = null;
let retryMs = 1000;
let retryTimer: number | undefined;

function log(msg: string): void {
  const el = $("log");
  el.textContent += `${new Date().toLocaleTimeString()}  ${msg}\n`;
  el.scrollTop = el.scrollHeight;
}

function setText(id: string, text: string, cls: "ok" | "warn" | "bad" | "" = ""): void {
  const el = $(id);
  el.textContent = text;
  el.className = cls;
}

function storageGet(): string | null {
  try {
    return window.localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

function storageSet(v: string | null): boolean {
  try {
    if (v === null) window.localStorage.removeItem(TOKEN_KEY);
    else window.localStorage.setItem(TOKEN_KEY, v);
    return true;
  } catch {
    return false;
  }
}

function send(msg: PanelToCompanion): void {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}

const runner = createRunner({
  evalScript,
  log,
  report: (transferId, state, summary) => send({ type: "transfer.status", transferId, state, ...(summary ? { summary } : {}) }),
});

function connect(): void {
  window.clearTimeout(retryTimer);
  if (ws) {
    ws.onclose = null;
    ws.close();
  }
  if (!token) {
    setText("conn", "not paired", "warn");
    $("pairBox").hidden = false;
    return;
  }
  $("pairBox").hidden = true;
  setText("conn", "connecting…", "warn");
  const authToken: string = token; // captured: the module-level `token` may change before the socket opens
  const socket = new WebSocket(`ws://localhost:${PORT}${API_PREFIX}/panel`);
  ws = socket;
  socket.onopen = () => socket.send(JSON.stringify({ type: "auth", token: authToken } satisfies PanelToCompanion));
  socket.onmessage = (ev) => {
    let msg: CompanionToPanel;
    try {
      msg = JSON.parse(String(ev.data));
    } catch {
      return;
    }
    if (msg.type === "authenticated") {
      retryMs = 1000;
      setText("conn", "connected", "ok");
    } else if (msg.type === "transfer.committed") {
      if (runner.enqueue(msg.transferId, msg.path)) log(`Transfer ${msg.transferId.slice(0, 8)} received`);
    } else if (msg.type === "error") {
      log(`Companion: ${msg.code} ${msg.message}`);
    }
  };
  socket.onclose = (ev) => {
    if (ev.code === 4401) {
      token = null;
      storageSet(null);
      setText("conn", "token rejected: pair again", "bad");
      $("pairBox").hidden = false;
      return;
    }
    setText("conn", "disconnected (retrying)", "bad");
    retryTimer = window.setTimeout(connect, retryMs);
    retryMs = Math.min(retryMs * 2, 10_000);
  };
  socket.onerror = () => {
    /* onclose follows */
  };
}

async function pair(): Promise<void> {
  const code = (document.getElementById("code") as HTMLInputElement).value;
  try {
    const res = await fetch(`http://localhost:${PORT}${API_PREFIX}/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, role: "panel", name: "After Effects panel" }),
    });
    const body = await res.json();
    if (!res.ok) throw new Error(`${body?.error?.code ?? res.status}: ${body?.error?.message ?? "pairing failed"}`);
    token = String(body.token);
    if (!storageSet(token)) log("Warning: localStorage unavailable; you will need to pair again after restarting AE.");
    log("Paired.");
    connect();
  } catch (e) {
    log(`Pairing failed: ${String((e as Error).message ?? e)}`);
  }
}

async function showEnvironment(): Promise<void> {
  if (!hasBridge()) {
    setText("ae", "CEP bridge missing", "bad");
    log("window.__adobe_cep__ is not defined: this page is not running inside a CEP host.");
    return;
  }
  const env = hostEnvironment() as { appName?: string; appVersion?: string } | null;
  setText("ae", env ? `${env.appName ?? "?"} ${env.appVersion ?? "?"}` : "unknown", env ? "ok" : "warn");
  const api = cepApiVersion() as { major?: number; minor?: number; micro?: number } | null;
  setText("cep", api ? `${api.major}.${api.minor}.${api.micro}` : "unknown", api ? "ok" : "warn");
  log(`Bridge functions: ${bridgeFunctions().join(", ") || "(none)"}`);
  try {
    const v = await evalScript("typeof FigmaToAE === 'object' ? FigmaToAE.version : 'missing'");
    setText("builder", v === "missing" ? "not loaded" : `v${v}`, v === "missing" ? "bad" : "ok");
    if (v === "missing") log("host/index.jsx did not define FigmaToAE (ScriptPath not loaded?).");
  } catch (e) {
    setText("builder", "error", "bad");
    log(`evalScript failed: ${String((e as Error).message ?? e)}`);
  }
}

async function selfTest(): Promise<void> {
  const out = document.getElementById("selftestOut") as HTMLTextAreaElement;
  out.hidden = false;
  out.value = "Running…";
  try {
    out.value = await evalScript(buildCall("selfTest"));
    out.select();
  } catch (e) {
    out.value = `Self-test failed: ${String((e as Error).message ?? e)}`;
  }
}

$("pairBtn").addEventListener("click", () => void pair());
$("reconnect").addEventListener("click", () => connect());
$("selftest").addEventListener("click", () => void selfTest());
token = storageGet();
void showEnvironment().then(connect);
