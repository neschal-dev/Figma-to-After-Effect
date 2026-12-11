// Regression tests for "the server must not reset a connection while the client is still sending".
//
// On Windows, closing a socket that still has unread inbound data sends a TCP RST, and the peer then discards
// data it has received but not yet read: the client sees ECONNRESET instead of the 413 response, or close code
// 1006 instead of 1009. Linux preserves that data, which hid the bug. These tests use a SLOW client that keeps
// sending after the rejection, which fails on any OS if the server resets the connection.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { startHarness, pair, request, authJson, sleep } from "./helpers.ts";
import { rawWsConnect } from "./raw-ws.ts";

const MiB = 1024 * 1024;

async function slowPost(port: number, token: string, totalBytes: number, chunkBytes: number, delayMs: number): Promise<{ status: number; body: any; errors: Error[]; closed: boolean; sentAll: boolean }> {
  const socket = net.connect(port, "127.0.0.1");
  const errors: Error[] = [];
  let data = "";
  socket.on("error", (e) => errors.push(e));
  socket.on("data", (d) => (data += d.toString("latin1")));
  const closed = new Promise<void>((r) => socket.on("close", () => r()));
  await new Promise<void>((r) => socket.on("connect", () => r()));
  socket.write(`POST /v1/transfers HTTP/1.1\r\nHost: localhost:${port}\r\nAuthorization: Bearer ${token}\r\nContent-Type: application/json\r\nContent-Length: ${totalBytes}\r\n\r\n`);
  let sent = 0;
  while (sent < totalBytes && !socket.destroyed) {
    const n = Math.min(chunkBytes, totalBytes - sent);
    await new Promise<void>((r) => socket.write(Buffer.alloc(n, 0x61), () => r()));
    sent += n;
    await sleep(delayMs);
  }
  const sentAll = sent === totalBytes && !socket.destroyed; // false if the server tore the connection down while we were still sending
  const deadline = Date.now() + 3000;
  while (!/\r\n\r\n[\s\S]*\}/.test(data) && Date.now() < deadline && !socket.destroyed) await sleep(20);
  const status = Number(/^HTTP\/1\.1 (\d{3})/.exec(data)?.[1] ?? 0);
  const bodyText = data.split("\r\n\r\n")[1] ?? "";
  let body: any;
  try { body = JSON.parse(bodyText); } catch { body = undefined; }
  const isClosed = await Promise.race([closed.then(() => true), sleep(1500).then(() => false)]);
  socket.destroy();
  return { status, body, errors, closed: isClosed, sentAll };
}

test("an oversized body that is rejected early still delivers the 413 to a client that keeps sending (no connection reset)", async () => {
  const h = await startHarness();
  try {
    const token = await pair(h, "plugin");
    const r = await slowPost(h.port, token, 3 * MiB, 256 * 1024, 15);
    assert.equal(r.sentAll, true, "the server must keep the connection open until the client has finished sending");
    assert.deepEqual(r.errors.map((e) => (e as NodeJS.ErrnoException).code), [], "the client must not see ECONNRESET/EPIPE while it is still sending");
    assert.equal(r.status, 413);
    assert.equal(r.body?.error?.code, "E_TOO_LARGE");
  } finally {
    await h.stop();
  }
});

test("a chunked body (no Content-Length) that exceeds the cap gets a 413 response, not a hang-up", async () => {
  const h = await startHarness();
  try {
    const token = await pair(h, "plugin");
    const outcome = await new Promise<{ status?: number; code?: string; err?: string }>((resolve) => {
      const req = http.request({ host: "127.0.0.1", port: h.port, method: "POST", path: "/v1/transfers", headers: { Host: `localhost:${h.port}`, Authorization: `Bearer ${token}`, "Content-Type": "application/json", "Transfer-Encoding": "chunked" } }, (res) => {
        let raw = "";
        res.on("data", (c) => (raw += c));
        res.on("end", () => resolve({ status: res.statusCode, code: JSON.parse(raw)?.error?.code }));
      });
      req.on("error", (e) => resolve({ err: (e as NodeJS.ErrnoException).code ?? String(e) }));
      (async () => {
        for (let i = 0; i < 4; i++) {
          if (!req.write(Buffer.alloc(600 * 1024, 0x61))) await new Promise((r) => req.once("drain", r));
          await sleep(15);
        }
        req.end();
      })();
    });
    assert.deepEqual(outcome, { status: 413, code: "E_TOO_LARGE" });
  } finally {
    await h.stop();
  }
});

test("the lingering-close is bounded: a client that never stops sending is answered and then disconnected", async () => {
  const h = await startHarness({ earlyRejectDrain: { maxBytes: 64 * 1024, maxMs: 400 } } as any);
  try {
    const token = await pair(h, "plugin");
    const r = await slowPost(h.port, token, 4 * MiB, 64 * 1024, 5);
    assert.equal(r.status, 413, "the rejection is still delivered");
    assert.equal(r.closed, true, "the server closes the connection once the drain limit is hit");
    // After the limit the server may reset the connection; that is the documented best-effort path. It must stay healthy.
    assert.equal((await request(h.port, { method: "GET", path: "/v1/health" })).status, 200);
  } finally {
    await h.stop();
  }
});

test("past the drain limit, the connection lingers after the response instead of being reset at once", async () => {
  const h = await startHarness({ earlyRejectDrain: { maxBytes: 64 * 1024, maxMs: 5000 }, earlyRejectLingerMs: 2000 });
  try {
    const token = await pair(h, "plugin");
    const socket = net.connect(h.port, "127.0.0.1");
    const errors: string[] = [];
    let data = "";
    let ended = false;
    socket.on("error", (e) => errors.push((e as NodeJS.ErrnoException).code ?? e.message));
    socket.on("data", (d) => (data += d.toString("latin1")));
    socket.on("end", () => (ended = true));
    await new Promise<void>((r) => socket.on("connect", () => r()));
    socket.write(`POST /v1/transfers HTTP/1.1\r\nHost: localhost:${h.port}\r\nAuthorization: Bearer ${token}\r\nContent-Type: application/json\r\nContent-Length: ${64 * MiB}\r\n\r\n`);
    socket.write(Buffer.alloc(256 * 1024, 0x61));
    const deadline = Date.now() + 3000;
    while (!data.includes("E_TOO_LARGE") && Date.now() < deadline) await sleep(10);
    assert.match(data, /^HTTP\/1\.1 413/);
    // The client has not finished sending: the server must keep reading for a while, so the response can be read.
    for (let i = 0; i < 10; i++) {
      socket.write(Buffer.alloc(16 * 1024, 0x61));
      await sleep(20);
    }
    assert.equal(ended, false, "the server closed the connection right after answering");
    assert.deepEqual(errors, []);
    const closeBy = Date.now() + 4000;
    while (!ended && !socket.destroyed && Date.now() < closeBy) await sleep(20);
    assert.equal(ended || socket.destroyed, true, "the linger period is bounded");
    socket.destroy();
  } finally {
    await h.stop();
  }
});

test("early rejection of a small body keeps working normally (response, then connection reusable)", async () => {
  const h = await startHarness();
  try {
    const token = await pair(h, "plugin");
    const bad = await request(h.port, { method: "POST", path: "/v1/transfers", headers: authJson(token), body: "{nope" });
    assert.equal(bad.status, 400);
    assert.equal((await request(h.port, { method: "GET", path: "/v1/health" })).status, 200);
  } finally {
    await h.stop();
  }
});

test("WebSocket: after an oversized frame the server completes the close handshake (1009) instead of destroying the socket mid-send", async () => {
  const h = await startHarness();
  try {
    const panelToken = await pair(h, "panel");
    const ws = await rawWsConnect(h.port);
    ws.sendText(JSON.stringify({ type: "auth", token: panelToken }));
    await ws.nextFrame((f) => f.opcode === 1 && JSON.parse(f.payload.toString()).type === "authenticated");

    const total = 300 * 1024; // far above the 64 KiB message cap
    const frame = ws.startFrame(1, total, 4096);
    const close = await ws.nextFrame((f) => f.opcode === 8);
    assert.equal(close.payload.readUInt16BE(0), 1009, "server announces 'message too big'");

    // The client has not finished sending. The server must keep the socket readable (discarding) rather than reset it.
    while (frame.remaining() > 0) {
      await frame.sendMore(8192);
      await sleep(3);
    }
    assert.deepEqual(ws.errors.map((e) => (e as NodeJS.ErrnoException).code), [], "no ECONNRESET/EPIPE while the client was still sending");

    ws.sendClose(1009); // finish the handshake from the client side
    await Promise.race([ws.closed, sleep(3000).then(() => assert.fail("server did not close the connection after the handshake"))]);
    assert.deepEqual(ws.errors.map((e) => (e as NodeJS.ErrnoException).code), []);
  } finally {
    await h.stop();
  }
});
