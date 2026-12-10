// Figma plugin main thread. All network traffic goes through Figma's main-thread fetch (no UI iframe
// relay): exported bytes stay in the sandbox and are PUT straight to the companion.
import { DEFAULT_PORT } from "../../transfer-protocol/src/index.ts";
import { createClient, CompanionError } from "./client.ts";
import { checkSelection, type FrameLike, type PaintLike, type RectLike } from "./extract.ts";
import { randomTransferId, sendTransfer, waitForBuild } from "./send.ts";

const PLUGIN_VERSION = "0.1.0";
const TOKEN_KEY = "companion-token";
const BASE_URL = `http://localhost:${DEFAULT_PORT}`;

let token: string | null = null;
let busy = false;

const client = createClient({ fetch, baseUrl: BASE_URL, getToken: () => token });

figma.showUI(__html__, { width: 320, height: 300, themeColors: true });

type UiMessage = { type: "ready" } | { type: "pair"; code: string } | { type: "send" } | { type: "unpair" };

function toUi(msg: { type: "state"; paired: boolean; busy: boolean; message: string; level: "info" | "ok" | "warn" | "error"; selection: string }): void {
  figma.ui.postMessage(msg);
}

function selectionSummary(): string {
  const sel = figma.currentPage.selection;
  const r = checkSelection(sel, parentFrame, toRect);
  return r.ok ? `Ready: “${r.rect.name}” in “${r.frame.name}”` : r.message;
}

function parentFrame(n: unknown): FrameLike | null {
  const p = (n as SceneNode).parent;
  if (!p || p.type !== "FRAME") return null;
  return { id: p.id, name: p.name, type: p.type, width: p.width, height: p.height };
}

function toRect(n: unknown): RectLike {
  const r = n as RectangleNode;
  return {
    id: r.id,
    name: r.name,
    type: r.type,
    x: r.x,
    y: r.y,
    width: r.width,
    height: r.height,
    rotation: r.rotation,
    opacity: r.opacity,
    visible: r.visible,
    blendMode: r.blendMode,
    fills: r.fills === figma.mixed ? "mixed" : (r.fills as readonly Paint[]).map(toPaint),
    strokes: (r.strokes as readonly Paint[]).map(toPaint),
    effects: r.effects.map((e) => ({ type: e.type, visible: e.visible })),
    cornerRadius: r.cornerRadius === figma.mixed ? "mixed" : r.cornerRadius,
  };
}

function toPaint(p: Paint): PaintLike {
  const out: PaintLike = { type: p.type, visible: p.visible };
  if (p.opacity !== undefined) out.opacity = p.opacity;
  if (p.type === "SOLID") out.color = { r: p.color.r, g: p.color.g, b: p.color.b };
  return out;
}

function describe(err: unknown): string {
  if (err instanceof CompanionError) return `${err.message} (${err.code})`;
  return err instanceof Error ? err.message : String(err);
}

async function refresh(message?: string, level: "info" | "ok" | "warn" | "error" = "info"): Promise<void> {
  let msg = message;
  if (!msg) {
    if (!token) msg = "Not paired. Enter the pairing code shown by the companion.";
    else msg = selectionSummary();
  }
  toUi({ type: "state", paired: token !== null, busy, message: msg, level, selection: selectionSummary() });
}

async function doPair(code: string): Promise<void> {
  try {
    const r = await client.pair(code, "Figma plugin");
    token = r.token;
    await figma.clientStorage.setAsync(TOKEN_KEY, token);
    await refresh("Paired with the companion.", "ok");
  } catch (e) {
    await refresh(describe(e), "error");
  }
}

async function doSend(): Promise<void> {
  if (busy) return;
  if (!token) return refresh("Not paired yet.", "warn");
  const sel = checkSelection(figma.currentPage.selection, parentFrame, toRect);
  if (!sel.ok) return refresh(sel.message, "warn");
  busy = true;
  try {
    await client.health(); // fail fast with a clear message if the companion is not running
    const node = figma.currentPage.selection[0] as RectangleNode;
    const frameNode = node.parent as FrameNode;
    const sent = await sendTransfer({
      client,
      rect: sel.rect,
      frame: sel.frame,
      exportRect: () => node.exportAsync({ format: "PNG", constraint: { type: "SCALE", value: 1 }, useAbsoluteBounds: true }),
      exportFrame: () => frameNode.exportAsync({ format: "PNG", constraint: { type: "SCALE", value: 1 }, useAbsoluteBounds: true }),
      newTransferId: () => randomTransferId(),
      onProgress: (m) => void refresh(m, "info"),
      pluginVersion: PLUGIN_VERSION,
    });
    await refresh(`Sent ${sent.fileCount} files (${Math.round(sent.totalBytes / 1024)} KB). Waiting for After Effects…`, "info");
    const final = await waitForBuild(client, sent.transferId, {
      pollMs: 500,
      timeoutMs: 30_000,
      onState: (s) => void refresh(`Transfer ${s.state}…`, "info"),
    });
    if (final.state === "built") {
      const w = final.summary?.warnings ?? 0;
      await refresh(w > 0 ? `Built in After Effects with ${w} warning(s). See report.json in the transfer folder.` : "Built in After Effects.", w > 0 ? "warn" : "ok");
    } else if (final.state === "failed") {
      await refresh(`After Effects reported a failure: ${final.summary?.message ?? "see report.json"}`, "error");
    } else {
      await refresh("Transfer is committed, but the After Effects panel has not picked it up. Is the panel open and paired?", "warn");
    }
  } catch (e) {
    await refresh(describe(e), "error");
  } finally {
    busy = false;
    await refresh();
  }
}

figma.ui.onmessage = (msg: UiMessage) => {
  if (msg.type === "ready") void refresh();
  else if (msg.type === "pair") void doPair(String(msg.code));
  else if (msg.type === "send") void doSend();
  else if (msg.type === "unpair") {
    token = null;
    void figma.clientStorage.deleteAsync(TOKEN_KEY).then(() => refresh("Unpaired."));
  }
};

figma.on("selectionchange", () => void refresh());

void figma.clientStorage.getAsync(TOKEN_KEY).then((t) => {
  token = typeof t === "string" ? t : null;
  return refresh();
});
