import { PROTOCOL_ID, PROTOCOL_MAJOR, PROTOCOL_MINOR, type BeginRequest, type FileEntry, type StatusRecord } from "../../transfer-protocol/src/index.ts";
import { IR_MAJOR, IR_MINOR } from "../../ir/src/index.ts";
import { CompanionError, type Client } from "./client.ts";
import { buildIr, type FrameLike, type RectLike } from "./extract.ts";
import { pngSize } from "./png.ts";
import { utf8Encode } from "./utf8.ts";

export interface SendDeps {
  client: Client;
  rect: RectLike;
  frame: FrameLike;
  /** PNG of the rectangle at 1x using absolute bounds. */
  exportRect: () => Promise<Uint8Array>;
  /** PNG of the whole frame at 1x, kept as the visual reference. */
  exportFrame: () => Promise<Uint8Array>;
  newTransferId: () => string;
  onProgress: (message: string) => void;
  pluginVersion: string;
}

/** 32 lowercase hex chars. Uniqueness only: the id is not a secret (authentication is the bearer token). */
export function randomTransferId(random: () => number = Math.random): string {
  let s = "";
  for (let i = 0; i < 32; i++) s += Math.floor(random() * 16).toString(16);
  return s;
}

export async function sendTransfer(d: SendDeps): Promise<{ transferId: string; fileCount: number; totalBytes: number }> {
  d.onProgress("Rendering assets…");
  const rectPng = await d.exportRect();
  const framePng = await d.exportFrame();
  const dims = pngSize(rectPng);
  if (!dims) throw new CompanionError("E_EXPORT", "Figma did not return a valid PNG for the rectangle", 0);

  const ir = buildIr(d.frame, d.rect, { fileId: "node-png", width: dims.width, height: dims.height });
  const irBytes = utf8Encode(JSON.stringify(ir));

  const payloads: Array<{ entry: FileEntry; bytes: Uint8Array }> = [
    { entry: { id: "ir", role: "ir", path: "ir/main.json", mime: "application/json", size: irBytes.length }, bytes: irBytes },
    { entry: { id: "node-png", role: "asset", path: "assets/node.png", mime: "image/png", size: rectPng.length }, bytes: rectPng },
    { entry: { id: "reference", role: "reference", path: "reference.png", mime: "image/png", size: framePng.length }, bytes: framePng },
  ];

  const transferId = d.newTransferId();
  const begin: BeginRequest = {
    protocol: { id: PROTOCOL_ID, major: PROTOCOL_MAJOR, minor: PROTOCOL_MINOR },
    transferId,
    source: { app: "figma", pluginVersion: d.pluginVersion },
    irVersion: { major: IR_MAJOR, minor: IR_MINOR },
    frame: { nodeId: d.frame.id, name: d.frame.name, width: d.frame.width, height: d.frame.height },
    files: payloads.map((p) => p.entry),
  };

  d.onProgress("Starting transfer…");
  await d.client.begin(begin);
  try {
    let n = 0;
    for (const p of payloads) {
      n++;
      d.onProgress(`Uploading ${n}/${payloads.length}: ${p.entry.path}`);
      await d.client.putFile(transferId, p.entry.id, p.bytes);
    }
    d.onProgress("Committing…");
    await d.client.commit(transferId);
  } catch (err) {
    await d.client.abort(transferId).catch(() => {}); // best effort; the companion also expires stale transfers
    throw err;
  }
  return { transferId, fileCount: payloads.length, totalBytes: payloads.reduce((n, p) => n + p.bytes.length, 0) };
}

export interface WaitOptions {
  pollMs: number;
  timeoutMs: number;
  onState: (s: StatusRecord) => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/** Poll until After Effects reports built/failed. Returns the last status seen (possibly still 'committed'). */
export async function waitForBuild(client: Client, transferId: string, o: WaitOptions): Promise<StatusRecord> {
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = o.now ?? Date.now;
  const deadline = now() + o.timeoutMs;
  let last = await client.status(transferId);
  o.onState(last);
  while (last.state !== "built" && last.state !== "failed" && now() < deadline) {
    await sleep(o.pollMs);
    const next = await client.status(transferId);
    if (next.state !== last.state) o.onState(next);
    last = next;
  }
  return last;
}
