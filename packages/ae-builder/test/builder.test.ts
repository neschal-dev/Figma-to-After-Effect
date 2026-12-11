import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync, truncateSync, renameSync } from "node:fs";
import { join, dirname } from "node:path";
import vmModule from "node:vm";

const require_vm = (): typeof vmModule => vmModule;
import { buildTestBundle } from "../../../tools/lib/test-bundle.mjs";
import { startHarness, type Harness } from "../../companion/test/helpers.ts";
import { loadConfig } from "../../companion/src/config.ts";
import { createSandbox } from "./ae-mock.ts";
import { commitTransfer, makePng, readJson, sampleIr } from "./fixtures.ts";

let h: Harness;
let bundle = "";
let disposeBundle = (): void => {};

before(async () => {
  const built = await buildTestBundle();
  bundle = built.source;
  disposeBundle = built.dispose;
  const base = loadConfig({ FTA_PORT: "47822" });
  h = await startHarness({
    pairing: { ttlMs: 600000, maxUses: 100, maxFailures: 5, failureWindowMs: 60000, lockMs: 60000 },
    limits: { ...base.limits, maxConcurrentTransfers: 100 },
  });
});
after(async () => {
  disposeBundle();
  await h.stop();
});

const run = (dir: string, sandbox = createSandbox(bundle)) => ({ sandbox, result: JSON.parse(sandbox.call("buildTransfer", dir)) });

test("builds a comp, a native rectangle at the exact centre-based position, and the PNG layer", async () => {
  const { dir, id } = await commitTransfer(h, sampleIr());
  const { sandbox, result } = run(dir);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.transferId, id);
  assert.equal(result.errors, 0);

  const comp = sandbox.state.comps[0];
  assert.equal(comp.name, "Frame 1");
  assert.equal(comp.width, 400);
  assert.equal(comp.height, 300);
  assert.equal(comp.layerList.length, 2);

  const shape = comp.layerList[0];
  const pos = shape.children.find((c: any) => c.matchName === "ADBE Transform Group").children.find((c: any) => c.matchName === "ADBE Position");
  assert.deepEqual(Array.from(pos.value), [40.5 + 120.25 / 2, 25 + 30]);
  const rect = shape.children[0].children[0].children[0].children[0];
  assert.equal(rect.matchName, "ADBE Vector Shape - Rect");
  assert.deepEqual(Array.from(rect.children[0].value), [120.25, 60]);

  const foot = comp.layerList[1];
  const fpos = foot.children[0].children.find((c: any) => c.matchName === "ADBE Position").value;
  assert.deepEqual(Array.from(fpos), [40.5 + 121 / 2, 25 + 60 / 2], "footage placed by its top-left corner");

  assert.equal(sandbox.state.undoOpen, 0, "undo group closed");
  assert.equal(sandbox.state.undoMax, 1, "single undo group for the whole transfer");
});

test("writes report.json with read-back geometry and zero error", async () => {
  const { dir } = await commitTransfer(h, sampleIr());
  const { result } = run(dir);
  assert.equal(result.ok, true);
  const report = readJson(join(dir, "report.json"));
  assert.equal(report.ok, true);
  assert.equal(report.reportVersion, 1);
  assert.equal(report.comp.width, 400);
  assert.equal(report.nodes.length, 1);
  assert.equal(report.nodes[0].strategy, "native+raster-asset");
  assert.equal(report.nodes[0].maxAbsError, 0);
  assert.deepEqual(report.nodes[0].actual, report.nodes[0].expected);
  assert.equal(report.nodes[0].layers.length, 2);
  assert.equal(report.ae.version, "27.0-mock");
});

test("non-zero rotation and unsupported properties produce explicit warnings, not silent output", async () => {
  const { dir } = await commitTransfer(h, sampleIr({ rotation: 15, unsupported: ["strokes", "effects"], fill: null }));
  const { result } = run(dir);
  assert.equal(result.ok, true);
  const report = readJson(join(dir, "report.json"));
  const w: string[] = report.nodes[0].warnings;
  assert.ok(w.some((x) => x.includes("rotation 15 not applied")));
  assert.ok(w.some((x) => x.includes("unsupported in Figma source: strokes")));
  assert.ok(w.some((x) => x.includes("no supported solid fill")));
  assert.equal(result.warnings >= 4, true);
});

test("fractional frame size is rounded for the comp and reported", async () => {
  const { dir } = await commitTransfer(h, sampleIr({ asset: undefined }, { nodeId: "1:2", name: "Frame 1", width: 400.5, height: 300 }));
  const { sandbox, result } = run(dir);
  assert.equal(result.ok, true);
  assert.equal(sandbox.state.comps[0].width, 401);
  assert.ok(readJson(join(dir, "report.json")).warnings.some((x: string) => x.includes("fractional")));
});

test("refuses a folder without commit.json (incomplete transfer) and builds nothing", async () => {
  const { dir } = await commitTransfer(h, sampleIr());
  rmSync(join(dir, "commit.json"));
  const { sandbox, result } = run(dir);
  assert.equal(result.ok, false);
  assert.equal(result.code, "E_NOT_COMMITTED");
  assert.equal(sandbox.state.comps.length, 0);
  assert.equal(sandbox.state.undoNames.length, 0, "no undo group opened for a rejected transfer");
});

test("detects a truncated asset (size differs from the manifest)", async () => {
  const { dir } = await commitTransfer(h, sampleIr());
  truncateSync(join(dir, "assets", "n1.png"), 20);
  const { sandbox, result } = run(dir);
  assert.equal(result.ok, false);
  assert.equal(result.code, "E_INTEGRITY");
  assert.equal(sandbox.state.comps.length, 0);
});

test("detects a missing file and a tampered manifest (count/size disagree with commit.json)", async () => {
  const a = await commitTransfer(h, sampleIr());
  rmSync(join(a.dir, "assets", "n1.png"));
  assert.equal(run(a.dir).result.code, "E_INTEGRITY");

  const b = await commitTransfer(h, sampleIr());
  const m = readJson(join(b.dir, "manifest.json"));
  m.files.pop();
  writeFileSync(join(b.dir, "manifest.json"), JSON.stringify(m));
  const r = run(b.dir).result;
  assert.equal(r.ok, false);
  assert.equal(r.code, "E_INTEGRITY");
});

test("rejects unsupported protocol major and mismatched folder name", async () => {
  const a = await commitTransfer(h, sampleIr());
  const c = readJson(join(a.dir, "commit.json"));
  c.protocol.major = 2;
  writeFileSync(join(a.dir, "commit.json"), JSON.stringify(c));
  assert.equal(run(a.dir).result.code, "E_PROTOCOL_VERSION");

  const b = await commitTransfer(h, sampleIr());
  const moved = join(dirname(b.dir), "0123456789abcdef0123456789abcdef").replace(/\\/g, "/"); // forward slashes, as the panel passes them
  renameSync(b.dir, moved);
  assert.equal(run(moved).result.code, "E_TRANSFER_INVALID");
});

test("rejects a manifest path that tries to escape the transfer folder", async () => {
  const { dir } = await commitTransfer(h, sampleIr());
  const m = readJson(join(dir, "manifest.json"));
  m.files[1].path = "../../outside.png";
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(m));
  assert.equal(run(dir).result.code, "E_TRANSFER_INVALID");
});

test("rejects invalid IR content with E_IR_INVALID", async () => {
  const bad = sampleIr({ opacity: 2 });
  const { dir } = await commitTransfer(h, bad);
  const r = run(dir).result;
  assert.equal(r.code, "E_IR_INVALID");
  const bad2 = sampleIr();
  (bad2.nodes[0] as any).type = "TEXT";
  const r2 = run((await commitTransfer(h, bad2)).dir).result;
  assert.equal(r2.code, "E_IR_INVALID");
});

test("an AE API failure mid-build is reported, the undo group is closed, and report.json records the error", async () => {
  const { dir } = await commitTransfer(h, sampleIr());
  const sandbox = createSandbox(bundle);
  sandbox.state.failOn = "addShape";
  const result = JSON.parse(sandbox.call("buildTransfer", dir));
  assert.equal(result.ok, false);
  assert.match(result.message, /addShape failed/);
  assert.equal(sandbox.state.undoOpen, 0, "undo group closed even on failure");
  const report = readJson(join(dir, "report.json"));
  assert.equal(report.ok, false);
  assert.equal(report.errors.length, 1);
});

test("builder survives a nonexistent folder with a clear error and never throws", () => {
  const sandbox = createSandbox(bundle);
  const result = JSON.parse(sandbox.call("buildTransfer", "/definitely/not/here"));
  assert.equal(result.ok, false);
  assert.equal(result.code, "E_NOT_FOUND");
});

test("selfTest returns a parseable environment report", () => {
  const sandbox = createSandbox(bundle);
  const out = JSON.parse(sandbox.call("selfTest"));
  assert.equal(out.ae.version, "27.0-mock");
  assert.equal(out.fileWrite.ok, true);
  assert.equal(out.fileWrite.utf8RoundTrip, true);
  assert.equal(out.builtins.JSON, "undefined", "sandbox really has no JSON");
  assert.equal(out.builtins["Object.keys"], "undefined");
  assert.equal(out.jsonPerf.roundTripOk, true);
  assert.equal(typeof out.jsonPerf.parseMs, "number");
});

test("canary: the sandbox really lacks ES5 built-ins, so a violation in the bundle would fail here", () => {
  const sandbox = createSandbox(bundle);
  const vm = require_vm();
  for (const snippet of ["[1, 2].map(function (x) { return x; })", "[1].indexOf(1)", "Object.keys({})", "JSON.stringify({})", "Array.isArray([])", "' x '.trim()", "Date.now()", "(function(){}).bind(null)"]) {
    assert.throws(() => vm.runInContext(snippet, sandbox.ctx), () => true, snippet); // errors come from another realm, so no instanceof check
  }
  // String.prototype.indexOf is ES3 and must still work.
  assert.equal(vm.runInContext("'abc'.indexOf('c')", sandbox.ctx), 2);
});

test("the bundle exposes only the FigmaToAE global API", () => {
  const sandbox = createSandbox(bundle);
  const vm = require_vm();
  assert.equal(vm.runInContext("typeof FigmaToAE", sandbox.ctx), "object");
  assert.equal(vm.runInContext("typeof FigmaToAE.buildTransfer", sandbox.ctx), "function");
  assert.equal(vm.runInContext("typeof FigmaToAE.selfTest", sandbox.ctx), "function");
  assert.equal(vm.runInContext("FigmaToAE.version", sandbox.ctx), "0.1.0");
});

test("makePng helper produces readable dimensions", () => {
  const p = makePng(7, 5);
  assert.equal(p.readUInt32BE(16), 7);
  assert.equal(p.readUInt32BE(20), 5);
});
