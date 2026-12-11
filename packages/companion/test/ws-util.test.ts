import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { terminateAfterGrace } from "../src/ws-util.ts";
import { sleep } from "./helpers.ts";

function fakeWs() {
  const ee = new EventEmitter();
  let terminated = 0;
  return { ws: { terminate: () => { terminated++; }, once: (e: "close", cb: () => void) => ee.once(e, cb) }, close: () => ee.emit("close"), terminated: () => terminated };
}

test("terminateAfterGrace never terminates synchronously (the close frame must get a chance to be delivered)", async () => {
  const f = fakeWs();
  terminateAfterGrace(f.ws, 40);
  assert.equal(f.terminated(), 0, "not terminated immediately");
  await sleep(10);
  assert.equal(f.terminated(), 0, "still not terminated inside the grace period");
});

test("terminateAfterGrace is only a safety net: it terminates a peer that never completes the handshake", async () => {
  const f = fakeWs();
  terminateAfterGrace(f.ws, 30);
  await sleep(80);
  assert.equal(f.terminated(), 1);
});

test("terminateAfterGrace does nothing once the close handshake completes", async () => {
  const f = fakeWs();
  terminateAfterGrace(f.ws, 30);
  f.close();
  await sleep(80);
  assert.equal(f.terminated(), 0);
});
