import { test, after, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { WebSocket } from "ws";
import { loadConfig } from "../src/config.ts";
import { startHarness, request, pair, authJson, newTransferId, beginBody, type Harness } from "./helpers.ts";

let h: Harness;
let pluginToken: string;
let panelToken: string;
const irData = Buffer.from('{"ir":1}');

before(async () => {
  const base = loadConfig({ FTA_PORT: "47822" });
  h = await startHarness({
    wsAuthTimeoutMs: 300,
    pairing: { ttlMs: 600000, maxUses: 100, maxFailures: 5, failureWindowMs: 60000, lockMs: 60000 },
    limits: { ...base.limits, maxConcurrentTransfers: 100 },
  });
  pluginToken = await pair(h, "plugin");
  panelToken = await pair(h, "panel");
});
after(async () => {
  await h.stop();
});

type Msg = Record<string, any>;
interface Conn {
  ws: WebSocket;
  messages: Msg[];
  waitFor(pred: (m: Msg) => boolean, ms?: number): Promise<Msg>;
  closed: Promise<{ code: number }>;
}

function connect(opts: { origin?: string; host?: string } = {}): Promise<Conn> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {};
    if (opts.host) headers["Host"] = opts.host;
    const ws = new WebSocket(`ws://127.0.0.1:${h.port}/v1/panel`, { headers, ...(opts.origin ? { origin: opts.origin } : {}) });
    const messages: Msg[] = [];
    const waiters: Array<{ pred: (m: Msg) => boolean; resolve: (m: Msg) => void }> = [];
    ws.on("message", (d) => {
      const m = JSON.parse(d.toString());
      messages.push(m);
      for (const w of [...waiters]) if (w.pred(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); }
    });
    const closed = new Promise<{ code: number }>((r) => ws.on("close", (code) => r({ code })));
    ws.on("unexpected-response", (_req, res) => reject(Object.assign(new Error(`HTTP ${res.statusCode}`), { status: res.statusCode })));
    ws.on("error", () => {});
    ws.on("open", () =>
      resolve({
        ws,
        messages,
        closed,
        waitFor(pred, ms = 2000) {
          const hit = messages.find(pred);
          if (hit) return Promise.resolve(hit);
          return new Promise((res, rej) => {
            const t = setTimeout(() => rej(new Error("timeout waiting for message")), ms);
            waiters.push({ pred, resolve: (m) => { clearTimeout(t); res(m); } });
          });
        },
      }),
    );
  });
}

async function authedPanel(): Promise<Conn> {
  const c = await connect();
  c.ws.send(JSON.stringify({ type: "auth", token: panelToken }));
  await c.waitFor((m) => m["type"] === "authenticated");
  return c;
}

async function commitOne(id = newTransferId()): Promise<string> {
  const files = [{ id: "ir", path: "ir/main.json", mime: "application/json", data: irData }];
  await request(h.port, { method: "POST", path: "/v1/transfers", headers: authJson(pluginToken), body: JSON.stringify(beginBody(id, files)) });
  await request(h.port, { method: "PUT", path: `/v1/transfers/${id}/files/ir`, headers: { Authorization: `Bearer ${pluginToken}`, "Content-Type": "application/octet-stream" }, body: irData });
  const c = await request(h.port, { method: "POST", path: `/v1/transfers/${id}/commit`, headers: { Authorization: `Bearer ${pluginToken}` } });
  assert.equal(c.status, 200);
  return id;
}

test("upgrade is refused for foreign origins and hosts", async () => {
  await assert.rejects(() => connect({ origin: "https://evil.example" }), (e: any) => e.status === 403);
  await assert.rejects(() => connect({ host: "evil.example" }), (e: any) => e.status === 403);
});

test("a connection that never authenticates is closed after the timeout", async () => {
  const c = await connect();
  const { code } = await c.closed;
  assert.equal(code, 4401);
});

test("first message must be auth; wrong token and plugin-role token are refused", async () => {
  const a = await connect();
  a.ws.send(JSON.stringify({ type: "transfer.status" }));
  assert.equal((await a.closed).code, 4401);

  const b = await connect();
  b.ws.send(JSON.stringify({ type: "auth", token: "A".repeat(43) }));
  assert.equal((await b.closed).code, 4401);

  const c = await connect();
  c.ws.send(JSON.stringify({ type: "auth", token: pluginToken }));
  assert.equal((await c.closed).code, 4401, "plugin token must not grant panel access");
  assert.equal(c.messages.length, 0, "nothing is sent before authentication");
});

test("authenticated panel receives hello and committed-transfer notifications", async () => {
  const c = await authedPanel();
  await c.waitFor((m) => m["type"] === "hello");
  const id = await commitOne();
  const note = await c.waitFor((m) => m["type"] === "transfer.committed" && m["transferId"] === id);
  assert.equal(note["path"], join(h.dir, "transfers", id));
  c.ws.close();
});

test("transfers committed while no panel is connected are delivered when it connects (queue)", async () => {
  const id = await commitOne();
  const c = await authedPanel();
  const note = await c.waitFor((m) => m["type"] === "transfer.committed" && m["transferId"] === id);
  assert.ok(note);
  c.ws.close();
});

test("panel status reports update status.json through valid transitions only", async () => {
  const id = await commitOne();
  const c = await authedPanel();
  c.ws.send(JSON.stringify({ type: "transfer.status", transferId: id, state: "built" })); // illegal: committed -> built
  const err = await c.waitFor((m) => m["type"] === "error");
  assert.equal(err["code"], "E_BAD_STATE");

  c.ws.send(JSON.stringify({ type: "transfer.status", transferId: id, state: "building" }));
  c.ws.send(JSON.stringify({ type: "transfer.status", transferId: id, state: "built", summary: { warnings: 2, errors: 0, durationMs: 123, message: "ok" } }));
  for (let i = 0; i < 50; i++) {
    const st = JSON.parse(readFileSync(join(h.dir, "transfers", id, "status.json"), "utf8"));
    if (st.state === "built") {
      assert.deepEqual(st.summary, { warnings: 2, errors: 0, durationMs: 123, message: "ok" });
      c.ws.close();
      return;
    }
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.fail("status never reached 'built'");
});

test("invalid status messages are rejected without side effects", async () => {
  const c = await authedPanel();
  for (const bad of [
    { type: "transfer.status", transferId: "../../x", state: "built" },
    { type: "transfer.status", transferId: newTransferId(), state: "committed" },
    { type: "transfer.status", transferId: newTransferId(), state: "building" }, // unknown transfer
    { type: "nope" },
  ]) {
    c.messages.length = 0;
    c.ws.send(JSON.stringify(bad));
    const m = await c.waitFor((x) => x["type"] === "error");
    assert.equal(typeof m["code"], "string");
  }
  c.ws.close();
});

test("oversized and binary frames close the connection", async () => {
  const c = await authedPanel();
  c.ws.send("x".repeat(70 * 1024));
  const { code } = await c.closed;
  assert.equal(code, 1009);

  const d = await authedPanel();
  d.ws.send(Buffer.from([1, 2, 3]));
  assert.equal((await d.closed).code, 4400);
});
