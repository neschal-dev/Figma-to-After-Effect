import { test } from "node:test";
import assert from "node:assert/strict";
import { buildCall, createRunner, jsStringLiteral } from "../src/runner.ts";

test("jsStringLiteral is ASCII-only and round-trips through JSON.parse", () => {
  for (const s of ["C:/Users/Ana/AppData/x", 'quote " backslash \\', "line\nbreak", "caf\u00e9 \u4e2d\u6587 \ud83d\ude00", "\u2028 \u2029", "\u0000\u001f"]) {
    const lit = jsStringLiteral(s);
    assert.match(lit, /^[\x20-\x7e]*$/, "ASCII only");
    assert.equal(JSON.parse(lit), s);
  }
});

test("buildCall normalises Windows paths and escapes them", () => {
  assert.equal(buildCall("buildTransfer", "C:\\Users\\Jos\u00e9\\t"), 'FigmaToAE.buildTransfer("C:/Users/Jos\\u00e9/t")');
  assert.equal(buildCall("selfTest"), "FigmaToAE.selfTest()");
});

function harness(evalImpl: (script: string) => Promise<string>) {
  const reports: Array<{ id: string; state: string; summary?: unknown }> = [];
  const logs: string[] = [];
  const runner = createRunner({ evalScript: evalImpl, report: (id, state, summary) => reports.push({ id, state, summary }), log: (m) => logs.push(m) });
  return { runner, reports, logs };
}

const ID1 = "a".repeat(32);
const ID2 = "b".repeat(32);

test("successful build reports building then built with the summary", async () => {
  const { runner, reports } = harness(async () => JSON.stringify({ ok: true, warnings: 2, errors: 0, durationMs: 15 }));
  assert.equal(runner.enqueue(ID1, "C:\\t\\" + ID1), true);
  await runner.idle();
  assert.deepEqual(reports.map((r) => r.state), ["building", "built"]);
  assert.deepEqual(reports[1]!.summary, { warnings: 2, errors: 0, durationMs: 15 });
});

test("builder failure is reported as failed with its message", async () => {
  const { runner, reports } = harness(async () => JSON.stringify({ ok: false, warnings: 0, errors: 1, code: "E_INTEGRITY", message: "Size mismatch" }));
  runner.enqueue(ID1, "/x");
  await runner.idle();
  assert.equal(reports[1]!.state, "failed");
  assert.equal((reports[1]!.summary as any).message, "Size mismatch");
});

test("'EvalScript error.' (host script not loaded) and evalScript rejections become failed reports, never throws", async () => {
  const a = harness(async () => "EvalScript error.");
  a.runner.enqueue(ID1, "/x");
  await a.runner.idle();
  assert.equal(a.reports[1]!.state, "failed");
  assert.match((a.reports[1]!.summary as any).message, /did not return a result/);

  const b = harness(async () => { throw new Error("bridge gone"); });
  b.runner.enqueue(ID1, "/x");
  await b.runner.idle();
  assert.equal(b.reports[1]!.state, "failed");
  assert.match((b.reports[1]!.summary as any).message, /bridge gone/);
});

test("builds are serialised and duplicates (companion re-announcements) are ignored", async () => {
  let active = 0;
  let maxActive = 0;
  const order: string[] = [];
  const { runner } = harness(async (script) => {
    active++;
    maxActive = Math.max(maxActive, active);
    order.push(script.includes(ID1) ? "1" : "2");
    await new Promise((r) => setTimeout(r, 15));
    active--;
    return JSON.stringify({ ok: true, warnings: 0, errors: 0 });
  });
  assert.equal(runner.enqueue(ID1, "/t/" + ID1), true);
  assert.equal(runner.enqueue(ID2, "/t/" + ID2), true);
  assert.equal(runner.enqueue(ID1, "/t/" + ID1), false, "duplicate ignored");
  await runner.idle();
  assert.equal(maxActive, 1);
  assert.deepEqual(order, ["1", "2"]);
  assert.equal(runner.pending(), 0);
});
