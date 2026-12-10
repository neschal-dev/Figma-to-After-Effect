import { test, after, before } from "node:test";
import assert from "node:assert/strict";
import { startHarness, request, pair, authJson, newTransferId, beginBody, type Harness } from "./helpers.ts";

let h: Harness;
before(async () => {
  h = await startHarness({ pairing: { ttlMs: 10 * 60 * 1000, maxUses: 100, maxFailures: 5, failureWindowMs: 60000, lockMs: 60000 } });
});
after(async () => {
  await h.stop();
});

test("health works for a correct Host, with no secrets in the body", async () => {
  const r = await request(h.port, { method: "GET", path: "/v1/health" });
  assert.equal(r.status, 200);
  assert.equal(r.json.protocol, "figma-to-ae.transfer");
  assert.equal(JSON.stringify(r.json).includes("token"), false);
  assert.equal(r.headers["cache-control"], "no-store");
  assert.equal(r.headers["x-content-type-options"], "nosniff");
});

test("rejects foreign Host headers (DNS rebinding defence)", async () => {
  for (const host of ["evil.example", `evil.example:${h.port}`, "localhost", `localhost:${h.port + 1}`, "127.0.0.1.evil.example"]) {
    const r = await request(h.port, { method: "GET", path: "/v1/health", headers: { Host: host } });
    assert.equal(r.status, 403, host);
    assert.equal(r.json.error.code, "E_BAD_HOST");
  }
});

test("accepts localhost, 127.0.0.1 and [::1] host names with the right port", async () => {
  for (const host of [`localhost:${h.port}`, `127.0.0.1:${h.port}`, `[::1]:${h.port}`, `LOCALHOST:${h.port}`]) {
    const r = await request(h.port, { method: "GET", path: "/v1/health", headers: { Host: host } });
    assert.equal(r.status, 200, host);
  }
});

test("rejects web origins; allows 'null' (Figma/CEP) and absent origin", async () => {
  for (const origin of ["https://evil.example", "http://localhost:3000", "https://www.figma.com", "file://"]) {
    const r = await request(h.port, { method: "GET", path: "/v1/health", headers: { Origin: origin } });
    assert.equal(r.status, 403, origin);
    assert.equal(r.json.error.code, "E_BAD_ORIGIN");
    assert.equal(r.headers["access-control-allow-origin"], undefined, "no CORS grant for rejected origins");
  }
  const ok = await request(h.port, { method: "GET", path: "/v1/health", headers: { Origin: "null" } });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers["access-control-allow-origin"], "null");
  assert.notEqual(ok.headers["access-control-allow-origin"], "*");
});

test("CORS preflight returns allowed headers and honours private-network preflight", async () => {
  const r = await request(h.port, {
    method: "OPTIONS",
    path: "/v1/transfers",
    headers: { Origin: "null", "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization,content-type", "Access-Control-Request-Private-Network": "true" },
  });
  assert.equal(r.status, 204);
  assert.match(String(r.headers["access-control-allow-headers"]), /Authorization/);
  assert.equal(r.headers["access-control-allow-private-network"], "true");
});

test("preflight from a foreign origin or host is refused", async () => {
  const a = await request(h.port, { method: "OPTIONS", path: "/v1/transfers", headers: { Origin: "https://evil.example" } });
  assert.equal(a.status, 403);
  const b = await request(h.port, { method: "OPTIONS", path: "/v1/transfers", headers: { Host: "evil.example" } });
  assert.equal(b.status, 403);
});

test("transfer routes require a valid bearer token of the right role", async () => {
  const id = newTransferId();
  const noAuth = await request(h.port, { method: "POST", path: "/v1/transfers", headers: { "Content-Type": "application/json" }, body: "{}" });
  assert.equal(noAuth.status, 401);
  const bad = await request(h.port, { method: "POST", path: "/v1/transfers", headers: authJson("A".repeat(43)), body: "{}" });
  assert.equal(bad.status, 401);
  const malformed = await request(h.port, { method: "POST", path: "/v1/transfers", headers: { Authorization: "Bearer short", "Content-Type": "application/json" }, body: "{}" });
  assert.equal(malformed.status, 401);
  // a panel token must not work on plugin routes
  const panelToken = await pair(h, "panel");
  const wrongRole = await request(h.port, { method: "GET", path: `/v1/transfers/${id}`, headers: { Authorization: `Bearer ${panelToken}` } });
  assert.equal(wrongRole.status, 401);
});

test("tokens are stored only as hashes", async () => {
  const token = await pair(h, "plugin");
  const { readFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const stored = readFileSync(join(h.dir, "companion", "clients.json"), "utf8");
  assert.equal(stored.includes(token), false);
  assert.match(stored, /tokenHash/);
});

test("pairing: wrong code fails, then lockout after repeated failures, even for the right code", async () => {
  const h2 = await startHarness();
  try {
    for (let i = 0; i < 4; i++) {
      const r = await request(h2.port, { method: "POST", path: "/v1/pair", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: "AAAA-BBBB", role: "plugin", name: "x" }) });
      assert.equal(r.status, 401);
      assert.equal(r.json.error.code, "E_PAIRING_FAILED");
    }
    const fifth = await request(h2.port, { method: "POST", path: "/v1/pair", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: "AAAA-BBBB", role: "plugin", name: "x" }) });
    assert.equal(fifth.status, 429);
    const right = await request(h2.port, { method: "POST", path: "/v1/pair", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: h2.companion.pairing.display(), role: "plugin", name: "x" }) });
    assert.equal(right.status, 429, "locked even with the correct code");
    assert.equal(right.json.error.code, "E_PAIRING_LOCKED");
  } finally {
    await h2.stop();
  }
});

test("pairing: code is limited in uses and expires", async () => {
  const h2 = await startHarness({ pairing: { ttlMs: 10 * 60 * 1000, maxUses: 2, maxFailures: 5, failureWindowMs: 60000, lockMs: 60000 } });
  try {
    await pair(h2, "plugin");
    await pair(h2, "panel");
    await assert.rejects(() => pair(h2, "plugin"), /pairing failed: 401/);
  } finally {
    await h2.stop();
  }
  const h3 = await startHarness({ pairing: { ttlMs: 1, maxUses: 4, maxFailures: 5, failureWindowMs: 60000, lockMs: 60000 } });
  try {
    await new Promise((r) => setTimeout(r, 15));
    await assert.rejects(() => pair(h3, "plugin"), /pairing failed: 401/);
  } finally {
    await h3.stop();
  }
});

test("pairing requests are validated and size-limited", async () => {
  const r = await request(h.port, { method: "POST", path: "/v1/pair", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: "x", role: "admin", name: "n" }) });
  assert.equal(r.status, 400);
  const big = await request(h.port, { method: "POST", path: "/v1/pair", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: "x".repeat(5000), role: "plugin", name: "n" }) });
  assert.equal(big.status, 413);
});

test("control bodies must be JSON, valid, and under the size cap", async () => {
  const token = await pair(h, "plugin");
  const wrongType = await request(h.port, { method: "POST", path: "/v1/transfers", headers: { Authorization: `Bearer ${token}`, "Content-Type": "text/plain" }, body: "{}" });
  assert.equal(wrongType.status, 415);
  const notJson = await request(h.port, { method: "POST", path: "/v1/transfers", headers: authJson(token), body: "{nope" });
  assert.equal(notJson.status, 400);
  const huge = await request(h.port, { method: "POST", path: "/v1/transfers", headers: authJson(token), body: JSON.stringify({ pad: "x".repeat(h.cfg.limits.maxControlBodyBytes + 10) }) });
  assert.equal(huge.status, 413);
});

test("unknown paths, methods and query strings are refused", async () => {
  const token = await pair(h, "plugin");
  assert.equal((await request(h.port, { method: "GET", path: "/" })).status, 404);
  assert.equal((await request(h.port, { method: "GET", path: "/v1/health?x=1" })).status, 404);
  assert.equal((await request(h.port, { method: "GET", path: "/v1/../etc/passwd" })).status, 404);
  assert.equal((await request(h.port, { method: "POST", path: "/v1/health" })).status, 405);
  assert.equal((await request(h.port, { method: "GET", path: "/v1/transfers/ZZ" , headers: { Authorization: `Bearer ${token}` } })).status, 404);
});

test("begin rejects path traversal and unsupported protocol major", async () => {
  const token = await pair(h, "plugin");
  const evil = beginBody(newTransferId(), [{ id: "ir", path: "../../outside.json", mime: "application/json", data: Buffer.from("{}") }]);
  const r1 = await request(h.port, { method: "POST", path: "/v1/transfers", headers: authJson(token), body: JSON.stringify(evil) });
  assert.equal(r1.status, 400);
  assert.equal(r1.json.error.code, "E_INVALID_MANIFEST");

  const v2 = beginBody(newTransferId(), [{ id: "ir", path: "ir/main.json", mime: "application/json", data: Buffer.from("{}") }]);
  (v2["protocol"] as any).major = 2;
  const r2 = await request(h.port, { method: "POST", path: "/v1/transfers", headers: authJson(token), body: JSON.stringify(v2) });
  assert.equal(r2.status, 400);
  assert.equal(r2.json.error.code, "E_PROTOCOL_VERSION");
});

test("errors never leak stack traces or file system paths", async () => {
  const token = await pair(h, "plugin");
  const r = await request(h.port, { method: "GET", path: `/v1/transfers/${newTransferId()}`, headers: { Authorization: `Bearer ${token}` } });
  assert.equal(r.status, 404);
  assert.equal(/at |\.ts|node_modules|\/tmp\//.test(r.raw), false);
});

test("logs never contain tokens or pairing codes", async () => {
  const token = await pair(h, "plugin");
  const code = h.companion.pairing.display().replace("-", "");
  const dump = JSON.stringify(h.logs);
  assert.equal(dump.includes(token), false);
  assert.equal(dump.includes(code), false);
});
