import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { bundleAeBuilder } from "../../../tools/lib/bundle-ae-builder.mjs";
import { createSandbox } from "../../ae-builder/test/ae-mock.ts";
import { makePng } from "../../ae-builder/test/fixtures.ts";
import { loadConfig } from "../../companion/src/config.ts";
import { startHarness, type Harness } from "../../companion/test/helpers.ts";
import { CompanionError, createClient, type Client, type FetchLike } from "../src/client.ts";
import { buildIr, checkSelection, listUnsupported, type FrameLike, type RectLike } from "../src/extract.ts";
import { pngSize } from "../src/png.ts";
import { randomTransferId, sendTransfer, waitForBuild } from "../src/send.ts";
import { utf8Encode } from "../src/utf8.ts";

let h: Harness;
let bundle = "";

before(async () => {
  const out = join(dirname(new URL(import.meta.url).pathname), "..", "..", "..", ".build", "test-bundle", "index.jsx");
  await bundleAeBuilder(out);
  bundle = readFileSync(out, "utf8");
  const base = loadConfig({ FTA_PORT: "47822" });
  h = await startHarness({
    pairing: { ttlMs: 600000, maxUses: 100, maxFailures: 5, failureWindowMs: 60000, lockMs: 60000 },
    limits: { ...base.limits, maxConcurrentTransfers: 100 },
  });
});
after(async () => {
  await h.stop();
});

const nodeFetch: FetchLike = (url, init) => fetch(url, init as RequestInit) as unknown as ReturnType<FetchLike>;

function newClient(port = h.port, timeoutMs?: number): { client: Client; setToken: (t: string | null) => void } {
  let token: string | null = null;
  const client = createClient({ fetch: nodeFetch, baseUrl: `http://127.0.0.1:${port}`, getToken: () => token, ...(timeoutMs ? { timeoutMs } : {}) });
  return { client, setToken: (t) => (token = t) };
}

const frame: FrameLike = { id: "1:2", name: "Frame 1", type: "FRAME", width: 400, height: 300 };
function rect(over: Partial<RectLike> = {}): RectLike {
  return {
    id: "1:3", name: "Rectangle 2", type: "RECTANGLE", x: 40.5, y: 25, width: 120.25, height: 60, rotation: 0, opacity: 1, visible: true,
    blendMode: "PASS_THROUGH", fills: [{ type: "SOLID", color: { r: 0.2, g: 0.4, b: 0.8 }, opacity: 1 }], strokes: [], effects: [], cornerRadius: 0, ...over,
  };
}

test("utf8Encode matches TextEncoder, including emoji and lone surrogates", () => {
  for (const s of ["", "ascii", "caf\u00e9", "\u4e2d\u6587", "\ud83d\ude00 emoji", "lone \ud800 high", "lone \udc00 low", "\u0000\u007f\u0080\u07ff\u0800\uffff"]) {
    assert.deepEqual(Array.from(utf8Encode(s)), Array.from(new TextEncoder().encode(s)), JSON.stringify(s));
  }
});

test("pngSize reads IHDR and rejects non-PNG bytes", () => {
  assert.deepEqual(pngSize(makePng(13, 7)), { width: 13, height: 7 });
  assert.equal(pngSize(new Uint8Array([1, 2, 3])), null);
  assert.equal(pngSize(new Uint8Array(40)), null);
});

test("selection rules: exactly one RECTANGLE directly inside a FRAME", () => {
  const sel = (types: string[]) => types.map((type) => ({ type }));
  const run = (types: string[], parent: FrameLike | null) => checkSelection(sel(types), () => parent, () => rect());
  assert.equal(run([], frame).ok, false);
  assert.equal(run(["RECTANGLE", "RECTANGLE"], frame).ok, false);
  assert.equal(run(["TEXT"], frame).ok, false);
  assert.equal(run(["RECTANGLE"], null).ok, false);
  assert.equal(run(["RECTANGLE"], { ...frame, type: "GROUP" }).ok, false);
  assert.equal(run(["RECTANGLE"], frame).ok, true);
});

test("IR extraction: top visible solid fill wins; hidden and non-solid paints are handled honestly", () => {
  const solid = (r: number, visible = true, opacity = 1) => ({ type: "SOLID", visible, opacity, color: { r, g: 0, b: 0 } });
  assert.deepEqual(buildIr(frame, rect({ fills: [solid(0.1), solid(0.9)] }), null).nodes[0]!.fill, { r: 0.9, g: 0, b: 0, a: 1 });
  assert.deepEqual(buildIr(frame, rect({ fills: [solid(0.1), solid(0.9, false)] }), null).nodes[0]!.fill, { r: 0.1, g: 0, b: 0, a: 1 });
  assert.equal(buildIr(frame, rect({ fills: [solid(0.1), { type: "GRADIENT_LINEAR" }] }), null).nodes[0]!.fill, null, "a visible gradient on top must not be replaced by the solid below it");
  assert.equal(buildIr(frame, rect({ fills: "mixed" }), null).nodes[0]!.fill, null);
  assert.equal(buildIr(frame, rect({ fills: [solid(0.5, true, 0.25)] }), null).nodes[0]!.fill!.a, 0.25);
});

test("unsupported Figma features are listed explicitly", () => {
  assert.deepEqual(listUnsupported(rect()), []);
  const all = listUnsupported(rect({
    fills: [{ type: "SOLID", color: { r: 0, g: 0, b: 0 } }, { type: "IMAGE" }, { type: "SOLID", color: { r: 1, g: 1, b: 1 } }],
    strokes: [{ type: "SOLID" }], effects: [{ type: "DROP_SHADOW", visible: true }], cornerRadius: 8, blendMode: "MULTIPLY", visible: false,
  }));
  for (const k of ["fill:IMAGE", "fills:multiple", "strokes", "effects", "cornerRadius", "blendMode:MULTIPLY", "hidden"]) assert.ok(all.includes(k), k);
  assert.ok(listUnsupported(rect({ cornerRadius: "mixed" })).includes("cornerRadius:mixed"));
  assert.deepEqual(listUnsupported(rect({ strokes: [{ type: "SOLID", visible: false }], effects: [{ type: "BLUR", visible: false }] })), []);
});

test("buildIr places the asset by the node's top-left corner using the real PNG size", () => {
  const ir = buildIr(frame, rect(), { fileId: "node-png", width: 121, height: 60 });
  assert.deepEqual(ir.nodes[0]!.asset, { fileId: "node-png", x: 40.5, y: 25, width: 121, height: 60 });
  assert.equal(ir.frame.width, 400);
});

test("client: pairing, auth errors, unreachable companion and timeouts map to clear coded errors", async () => {
  const { client, setToken } = newClient();
  assert.equal((await client.health()).protocol, "figma-to-ae.transfer");
  await assert.rejects(() => client.status("0".repeat(32)), (e: any) => e instanceof CompanionError && e.code === "E_UNAUTHORIZED");
  await assert.rejects(() => client.pair("ZZZZ-ZZZZ", "t"), (e: any) => e.code === "E_PAIRING_FAILED");
  const p = await client.pair(h.companion.pairing.display(), "t");
  setToken(p.token);
  await assert.rejects(() => client.status("0".repeat(32)), (e: any) => e.code === "E_NOT_FOUND");

  const dead = newClient(1).client; // nothing listens on port 1
  await assert.rejects(() => dead.health(), (e: any) => e.code === "E_NETWORK" && /companion/i.test(e.message));

  const hang = createClient({ fetch: () => new Promise(() => {}), baseUrl: "http://x", getToken: () => "t", timeoutMs: 30 });
  await assert.rejects(() => hang.health(), (e: any) => e.code === "E_TIMEOUT");
});

async function pairedClient(): Promise<Client> {
  const { client, setToken } = newClient();
  setToken((await client.pair(h.companion.pairing.display(), "e2e")).token);
  return client;
}

function deps(client: Client, over: Record<string, unknown> = {}) {
  return {
    client,
    rect: rect(),
    frame,
    exportRect: async () => new Uint8Array(makePng(121, 60)),
    exportFrame: async () => new Uint8Array(makePng(400, 300, [200, 200, 200, 255])),
    newTransferId: () => randomTransferId(),
    onProgress: () => {},
    pluginVersion: "0.1.0-test",
    ...over,
  };
}

test("END-TO-END: plugin client -> real companion -> real ES3 builder bundle (mock AE)", async () => {
  const client = await pairedClient();
  const progress: string[] = [];
  const sent = await sendTransfer(deps(client, { onProgress: (m: string) => progress.push(m) }));
  assert.equal(sent.fileCount, 3);
  assert.ok(progress.length >= 4);

  const dir = join(h.dir, "transfers", sent.transferId);
  for (const f of ["manifest.json", "commit.json", "status.json", "ir/main.json", "assets/node.png", "reference.png"]) assert.equal(existsSync(join(dir, f)), true, f);
  const ir = JSON.parse(readFileSync(join(dir, "ir", "main.json"), "utf8"));
  assert.equal(ir.nodes[0].asset.width, 121);
  assert.equal((await client.status(sent.transferId)).state, "committed");

  const sandbox = createSandbox(bundle);
  const result = JSON.parse(sandbox.call("buildTransfer", dir.replace(/\\/g, "/")));
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.errors, 0);
  const comp = sandbox.state.comps[0];
  assert.equal(comp.width, 400);
  assert.equal(comp.layerList.length, 2);
  const report = JSON.parse(readFileSync(join(dir, "report.json"), "utf8"));
  assert.equal(report.nodes[0].maxAbsError, 0);
  assert.deepEqual(report.nodes[0].expected, { x: 40.5, y: 25, width: 120.25, height: 60 });

  // what the AE panel would report back; the plugin sees it through waitForBuild
  await h.companion.store.setStatus(sent.transferId, "building");
  await h.companion.store.setStatus(sent.transferId, "built", { warnings: result.warnings, errors: result.errors, durationMs: result.durationMs });
  const seen: string[] = [];
  const final = await waitForBuild(client, sent.transferId, { pollMs: 5, timeoutMs: 1000, onState: (s) => seen.push(s.state) });
  assert.equal(final.state, "built");
  assert.deepEqual(seen, ["built"]);
});

test("waitForBuild returns the last state (still committed) when After Effects never picks it up", async () => {
  const client = await pairedClient();
  const sent = await sendTransfer(deps(client));
  let t = 0;
  const final = await waitForBuild(client, sent.transferId, { pollMs: 10, timeoutMs: 100, onState: () => {}, now: () => t, sleep: async (ms) => { t += ms; } });
  assert.equal(final.state, "committed");
});

test("a failed upload aborts the transfer and leaves nothing in staging or transfers", async () => {
  const client = await pairedClient();
  const flaky: Client = { ...client, putFile: async (id, fileId, bytes) => { if (fileId === "node-png") throw new CompanionError("E_NETWORK", "boom", 0); return client.putFile(id, fileId, bytes); } };
  const id = randomTransferId();
  await assert.rejects(() => sendTransfer(deps(flaky, { newTransferId: () => id })), (e: any) => e.code === "E_NETWORK");
  assert.equal(existsSync(join(h.dir, "transfers", id)), false);
  assert.equal(existsSync(join(h.dir, "transfers", ".staging", id)), false, "aborted transfer removed from staging");
});

test("an invalid PNG from Figma is rejected before anything is sent", async () => {
  const client = await pairedClient();
  const before = readdirSync(join(h.dir, "transfers")).length;
  await assert.rejects(() => sendTransfer(deps(client, { exportRect: async () => new Uint8Array([1, 2, 3]) })), (e: any) => e.code === "E_EXPORT");
  assert.equal(readdirSync(join(h.dir, "transfers")).length, before);
});

test("randomTransferId has the right shape and is not constant", () => {
  const a = randomTransferId();
  assert.match(a, /^[0-9a-f]{32}$/);
  assert.notEqual(a, randomTransferId());
});
