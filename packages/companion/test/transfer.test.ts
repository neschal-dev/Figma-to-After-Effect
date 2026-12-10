import { test, after, before } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { startHarness, request, pair, authJson, newTransferId, beginBody, sha256, rawPartialUpload, sleep, type Harness } from "./helpers.ts";

let h: Harness;
let token: string;
before(async () => {
  const base = (await import("../src/config.ts")).loadConfig({ FTA_PORT: "47822" });
  h = await startHarness({
    pairing: { ttlMs: 600000, maxUses: 100, maxFailures: 5, failureWindowMs: 60000, lockMs: 60000 },
    limits: { ...base.limits, maxConcurrentTransfers: 100 },
  });
  token = await pair(h, "plugin");
});
after(async () => {
  await h.stop();
});

const irData = Buffer.from(JSON.stringify({ hello: "ir" }));
const pngData = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), randomBytes(5000)]);

async function begin(id: string, files = [{ id: "ir", path: "ir/main.json", mime: "application/json", data: irData }, { id: "n1", path: "assets/n1.png", mime: "image/png", data: pngData }]) {
  const r = await request(h.port, { method: "POST", path: "/v1/transfers", headers: authJson(token), body: JSON.stringify(beginBody(id, files)) });
  return r;
}

async function put(id: string, fileId: string, data: Buffer, extra: Record<string, string> = {}, ct = "application/octet-stream") {
  return request(h.port, { method: "PUT", path: `/v1/transfers/${id}/files/${fileId}`, headers: { Authorization: `Bearer ${token}`, "Content-Type": ct, ...extra }, body: data });
}

const commit = (id: string) => request(h.port, { method: "POST", path: `/v1/transfers/${id}/commit`, headers: { Authorization: `Bearer ${token}` } });
const finalDir = (id: string) => join(h.dir, "transfers", id);
const stagingDir = (id: string) => join(h.dir, "transfers", ".staging", id);

test("happy path: begin, upload, commit produces a complete, verified folder", async () => {
  const id = newTransferId();
  assert.equal((await begin(id)).status, 201);
  const r1 = await put(id, "ir", irData);
  assert.equal(r1.status, 200);
  assert.equal(r1.json.sha256, sha256(irData));
  assert.equal((await put(id, "n1", pngData)).status, 200);
  const c = await commit(id);
  assert.equal(c.status, 200);
  assert.equal(c.json.state, "committed");

  assert.equal(existsSync(stagingDir(id)), false, "staging is gone after commit");
  const dir = finalDir(id);
  for (const f of ["manifest.json", "commit.json", "status.json", "ir/main.json", "assets/n1.png"]) assert.equal(existsSync(join(dir, f)), true, f);
  assert.equal(readdirSync(dir, { recursive: true }).some((f) => String(f).endsWith(".part") || String(f).endsWith(".tmp")), false, "no temp files remain");

  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
  for (const f of manifest.files) {
    assert.equal(f.sha256, sha256(readFileSync(join(dir, f.path))), `manifest hash matches bytes for ${f.path}`);
    assert.equal(f.size, readFileSync(join(dir, f.path)).length);
  }
  const rec = JSON.parse(readFileSync(join(dir, "commit.json"), "utf8"));
  assert.equal(rec.fileCount, 2);
  assert.equal(rec.totalBytes, irData.length + pngData.length);
  assert.equal(JSON.parse(readFileSync(join(dir, "status.json"), "utf8")).state, "committed");
});

test("size mismatch (Content-Length differs from declared) is rejected and leaves nothing behind", async () => {
  const id = newTransferId();
  await begin(id);
  const r = await put(id, "n1", pngData.subarray(0, 100));
  assert.equal(r.status, 400);
  assert.equal(r.json.error.code, "E_SIZE_MISMATCH");
  assert.equal(readdirSync(stagingDir(id), { recursive: true }).some((f) => String(f).endsWith("n1.png") || String(f).endsWith(".part")), false);
  const c = await commit(id);
  assert.equal(c.status, 409);
  assert.equal(c.json.error.code, "E_INCOMPLETE");
  assert.equal(existsSync(finalDir(id)), false);
});

test("a declared hash that does not match the bytes is rejected (E_HASH_MISMATCH)", async () => {
  const id = newTransferId();
  await begin(id);
  const r = await put(id, "ir", irData, { "X-Content-SHA256": sha256("different") });
  assert.equal(r.status, 422);
  assert.equal(r.json.error.code, "E_HASH_MISMATCH");
  const ok = await put(id, "ir", irData, { "X-Content-SHA256": sha256(irData) });
  assert.equal(ok.status, 200, "can retry the same file after a failed attempt");
});

test("manifest-declared sha256 is enforced too", async () => {
  const id = newTransferId();
  const body = beginBody(id, [{ id: "ir", path: "ir/main.json", mime: "application/json", data: irData }]);
  (body["files"] as any[])[0].sha256 = sha256("wrong");
  assert.equal((await request(h.port, { method: "POST", path: "/v1/transfers", headers: authJson(token), body: JSON.stringify(body) })).status, 201);
  const r = await put(id, "ir", irData);
  assert.equal(r.status, 422);
});

test("missing Content-Length (chunked upload) is refused with 411", async () => {
  const id = newTransferId();
  await begin(id);
  const { default: http } = await import("node:http");
  const outcome = await new Promise<{ status?: number; error?: string }>((resolve) => {
    const req = http.request({ host: "127.0.0.1", port: h.port, method: "PUT", path: `/v1/transfers/${id}/files/ir`, headers: { Host: `localhost:${h.port}`, Authorization: `Bearer ${token}`, "Transfer-Encoding": "chunked" } }, (res) => {
      res.resume();
      resolve({ status: res.statusCode });
    });
    req.on("error", (e) => resolve({ error: (e as NodeJS.ErrnoException).code ?? String(e) }));
    req.write(irData);
    req.end();
  });
  assert.deepEqual(outcome, { status: 411 }, `expected a 411 response, got ${JSON.stringify(outcome)}`);
  assert.equal(existsSync(join(stagingDir(id), "ir", "main.json")), false, "nothing was stored");
});

test("truncated upload (client disconnects mid-body) never produces a committed transfer", async () => {
  const id = newTransferId();
  await begin(id);
  const { socket, ready } = rawPartialUpload(h.port, `/v1/transfers/${id}/files/n1`, token, pngData.length, pngData.subarray(0, 1000));
  await ready;
  await sleep(50);
  socket.destroy();
  await sleep(150);
  const leftovers = existsSync(stagingDir(id)) ? readdirSync(stagingDir(id), { recursive: true }).map(String) : [];
  assert.equal(leftovers.some((f) => f.endsWith(".part")), false, "partial file removed");
  assert.equal(leftovers.some((f) => f.endsWith("n1.png")), false);
  assert.equal(existsSync(finalDir(id)), false);
  const c = await commit(id);
  assert.equal(c.status, 409);
});

test("atomic visibility: a half-uploaded transfer is invisible outside staging", async () => {
  const id = newTransferId();
  await begin(id);
  assert.equal((await put(id, "ir", irData)).status, 200);
  const { socket, ready } = rawPartialUpload(h.port, `/v1/transfers/${id}/files/n1`, token, pngData.length, pngData.subarray(0, 2000));
  await ready;
  await sleep(100);
  assert.equal(existsSync(finalDir(id)), false, "final folder must not exist before commit");
  assert.equal(readdirSync(join(h.dir, "transfers")).includes(id), false);
  // finish the upload and commit
  socket.write(pngData.subarray(2000));
  await sleep(150);
  socket.destroy();
  const c = await commit(id);
  assert.equal(c.status, 200);
  assert.equal(existsSync(join(finalDir(id), "commit.json")), true);
});

test("uploading the same file twice is refused; unknown file ids 404", async () => {
  const id = newTransferId();
  await begin(id);
  assert.equal((await put(id, "ir", irData)).status, 200);
  const dup = await put(id, "ir", irData);
  assert.equal(dup.status, 409);
  assert.equal(dup.json.error.code, "E_FILE_EXISTS");
  assert.equal((await put(id, "ghost", irData)).status, 404);
  assert.equal((await put(newTransferId(), "ir", irData)).status, 404);
});

test("per-file size limit from config is enforced at begin", async () => {
  const h2 = await startHarness({ limits: { ...h.cfg.limits, maxFileBytes: 1000 }, pairing: h.cfg.pairing });
  try {
    const t = await pair(h2, "plugin");
    const r = await request(h2.port, { method: "POST", path: "/v1/transfers", headers: authJson(t), body: JSON.stringify(beginBody(newTransferId(), [{ id: "ir", path: "ir/main.json", mime: "application/json", data: Buffer.alloc(2000) }])) });
    assert.equal(r.status, 413);
  } finally {
    await h2.stop();
  }
});

test("duplicate transfer ids conflict; concurrency limit returns 429", async () => {
  const id = newTransferId();
  assert.equal((await begin(id)).status, 201);
  const dup = await begin(id);
  assert.equal(dup.status, 409);
  assert.equal(dup.json.error.code, "E_TRANSFER_EXISTS");

  const h2 = await startHarness({ limits: { ...h.cfg.limits, maxConcurrentTransfers: 1 } });
  try {
    const t = await pair(h2, "plugin");
    const mk = () => request(h2.port, { method: "POST", path: "/v1/transfers", headers: authJson(t), body: JSON.stringify(beginBody(newTransferId(), [{ id: "ir", path: "ir/main.json", mime: "application/json", data: irData }])) });
    assert.equal((await mk()).status, 201);
    const second = await mk();
    assert.equal(second.status, 429);
    assert.equal(second.json.error.code, "E_BUSY");
  } finally {
    await h2.stop();
  }
});

test("a committed id cannot be begun again", async () => {
  const id = newTransferId();
  await begin(id);
  await put(id, "ir", irData);
  await put(id, "n1", pngData);
  assert.equal((await commit(id)).status, 200);
  const again = await begin(id);
  assert.equal(again.status, 409);
});

test("abort removes staging and the transfer cannot then be committed", async () => {
  const id = newTransferId();
  await begin(id);
  await put(id, "ir", irData);
  const del = await request(h.port, { method: "DELETE", path: `/v1/transfers/${id}`, headers: { Authorization: `Bearer ${token}` } });
  assert.equal(del.status, 200);
  assert.equal(existsSync(stagingDir(id)), false);
  assert.equal((await commit(id)).status, 404);
});

test("status endpoint follows the lifecycle: receiving then committed", async () => {
  const id = newTransferId();
  await begin(id);
  const s1 = await request(h.port, { method: "GET", path: `/v1/transfers/${id}`, headers: { Authorization: `Bearer ${token}` } });
  assert.equal(s1.json.state, "receiving");
  await put(id, "ir", irData);
  await put(id, "n1", pngData);
  await commit(id);
  const s2 = await request(h.port, { method: "GET", path: `/v1/transfers/${id}`, headers: { Authorization: `Bearer ${token}` } });
  assert.equal(s2.json.state, "committed");
});

test("startup removes stale staging left by a previous process", async () => {
  const id = newTransferId();
  await begin(id);
  await put(id, "ir", irData);
  assert.equal(existsSync(stagingDir(id)), true);
  await h.companion.store.init(); // simulates a restart
  assert.equal(existsSync(stagingDir(id)), false);
});

test("stale receiving transfers expire", async () => {
  const id = newTransferId();
  await begin(id);
  const expired = await h.companion.store.expireStale(Date.now() + 2 * 60 * 60 * 1000);
  assert.equal(expired.includes(id), true);
  assert.equal(existsSync(stagingDir(id)), false);
});

test("prune keeps only the newest finished transfers and never deletes pending ones", async () => {
  const h2 = await startHarness({ retainTransfers: 2, pairing: h.cfg.pairing });
  try {
    const t = await pair(h2, "plugin");
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) {
      const id = newTransferId();
      ids.push(id);
      await request(h2.port, { method: "POST", path: "/v1/transfers", headers: authJson(t), body: JSON.stringify(beginBody(id, [{ id: "ir", path: "ir/main.json", mime: "application/json", data: irData }])) });
      await request(h2.port, { method: "PUT", path: `/v1/transfers/${id}/files/ir`, headers: { Authorization: `Bearer ${t}`, "Content-Type": "application/octet-stream" }, body: irData });
      await request(h2.port, { method: "POST", path: `/v1/transfers/${id}/commit`, headers: { Authorization: `Bearer ${t}` } });
      await h2.companion.store.setStatus(id, "building");
      await h2.companion.store.setStatus(id, "built", { warnings: 0, errors: 0 });
      await sleep(15);
    }
    // one pending (committed, not built)
    const pending = newTransferId();
    await request(h2.port, { method: "POST", path: "/v1/transfers", headers: authJson(t), body: JSON.stringify(beginBody(pending, [{ id: "ir", path: "ir/main.json", mime: "application/json", data: irData }])) });
    await request(h2.port, { method: "PUT", path: `/v1/transfers/${pending}/files/ir`, headers: { Authorization: `Bearer ${t}`, "Content-Type": "application/octet-stream" }, body: irData });
    await request(h2.port, { method: "POST", path: `/v1/transfers/${pending}/commit`, headers: { Authorization: `Bearer ${t}` } });

    await h2.companion.store.prune();
    const remaining = readdirSync(join(h2.dir, "transfers")).filter((n) => !n.startsWith("."));
    assert.equal(remaining.includes(pending), true, "pending transfer kept");
    assert.equal(remaining.filter((n) => ids.includes(n)).length, 2, "only the 2 newest finished kept");
    assert.equal(remaining.includes(ids[3]!), true);
  } finally {
    await h2.stop();
  }
});

test("status transitions are validated and status.json is replaced atomically", async () => {
  const id = newTransferId();
  await begin(id);
  await put(id, "ir", irData);
  await put(id, "n1", pngData);
  await commit(id);
  await assert.rejects(() => h.companion.store.setStatus(id, "built"), /Cannot move/);
  await h.companion.store.setStatus(id, "building");
  const done = await h.companion.store.setStatus(id, "built", { warnings: 1, errors: 0, durationMs: 42 });
  assert.equal(done.state, "built");
  const onDisk = JSON.parse(readFileSync(join(finalDir(id), "status.json"), "utf8"));
  assert.equal(onDisk.summary.warnings, 1);
  assert.equal(readdirSync(finalDir(id)).some((f) => f.endsWith(".tmp")), false);
  // simulate manual corruption of an unrelated file: status read still works
  writeFileSync(join(finalDir(id), "report.json"), "{}");
  assert.equal((await h.companion.store.getStatus(id)).state, "built");
});

test("path traversal via file ids or URL segments cannot escape staging", async () => {
  const id = newTransferId();
  await begin(id);
  for (const p of [`/v1/transfers/${id}/files/..%2f..%2fx`, `/v1/transfers/${id}/files/../../x`, `/v1/transfers/${id}/files/a.b`]) {
    const r = await request(h.port, { method: "PUT", path: p, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/octet-stream" }, body: Buffer.from("x") });
    assert.equal(r.status, 404, p);
  }
  assert.equal(existsSync(join(h.dir, "x")), false);
});
