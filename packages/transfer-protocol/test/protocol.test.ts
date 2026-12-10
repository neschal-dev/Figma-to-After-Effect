import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_LIMITS,
  PROTOCOL_ID,
  canonicalJson,
  canTransition,
  isSafeRelativePath,
  isTerminal,
  validateBeginRequest,
  type Limits,
} from "../src/index.ts";

const limits: Limits = { ...DEFAULT_LIMITS };
const TID = "0123456789abcdef0123456789abcdef";

function goodRequest(): Record<string, unknown> {
  return {
    protocol: { id: PROTOCOL_ID, major: 1, minor: 0 },
    transferId: TID,
    source: { app: "figma", pluginVersion: "0.1.0" },
    irVersion: { major: 1, minor: 0 },
    frame: { nodeId: "1:2", name: "Frame 1", width: 800, height: 600 },
    files: [
      { id: "ir", role: "ir", path: "ir/main.json", mime: "application/json", size: 120 },
      { id: "node1", role: "asset", path: "assets/node1.png", mime: "image/png", size: 4096 },
    ],
  };
}

test("accepts a well-formed begin request and copies known fields only", () => {
  const req = goodRequest();
  req["evil"] = "ignored";
  const r = validateBeginRequest(req, limits);
  assert.equal(r.ok, true);
  if (r.ok) {
    assert.equal(r.value.files.length, 2);
    assert.equal("evil" in r.value, false);
  }
});

test("rejects unsupported protocol major with E_PROTOCOL_VERSION", () => {
  const req = goodRequest();
  req["protocol"] = { id: PROTOCOL_ID, major: 2, minor: 0 };
  const r = validateBeginRequest(req, limits);
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.code, "E_PROTOCOL_VERSION");
});

test("accepts a newer minor version (forward compatible)", () => {
  const req = goodRequest();
  req["protocol"] = { id: PROTOCOL_ID, major: 1, minor: 7 };
  assert.equal(validateBeginRequest(req, limits).ok, true);
});

test("rejects wrong protocol id", () => {
  const req = goodRequest();
  req["protocol"] = { id: "other", major: 1, minor: 0 };
  assert.equal(validateBeginRequest(req, limits).ok, false);
});

test("path safety rejects traversal, absolute, backslash, drive, reserved names, dots", () => {
  const bad = [
    "../x.png", "a/../b.png", "/abs.png", "C:/x.png", "a\\b.png", "a//b.png", "", ".hidden.png",
    "con.png", "dir/NUL.json", "aux", "trailingdot.", "sp ace.png", "a/b/c/d/e.png", "..", ".", "a/./b.png",
    "x".repeat(200) + ".png", "caf\u00e9.png",
  ];
  for (const p of bad) assert.equal(isSafeRelativePath(p), false, `should reject ${JSON.stringify(p)}`);
  for (const p of ["a.png", "assets/n-1_2.png", "ir/main.json", "a/b/c/d.json"]) assert.equal(isSafeRelativePath(p), true, p);
});

test("rejects reserved and duplicate (case-insensitive) paths", () => {
  let req = goodRequest();
  (req["files"] as any[])[1].path = "Manifest.json";
  (req["files"] as any[])[1].mime = "application/json";
  assert.equal(validateBeginRequest(req, limits).ok, false);

  req = goodRequest();
  (req["files"] as any[])[1] = { id: "dup", role: "asset", path: "IR/Main.JSON", mime: "application/json", size: 1 };
  assert.equal(validateBeginRequest(req, limits).ok, false);
});

test("rejects extension/mime mismatch, bad role, bad sha256, missing ir file", () => {
  let req = goodRequest();
  (req["files"] as any[])[1].path = "assets/x.jpg";
  assert.equal(validateBeginRequest(req, limits).ok, false);

  req = goodRequest();
  (req["files"] as any[])[1].role = "script";
  assert.equal(validateBeginRequest(req, limits).ok, false);

  req = goodRequest();
  (req["files"] as any[])[1].sha256 = "xyz";
  assert.equal(validateBeginRequest(req, limits).ok, false);

  req = goodRequest();
  (req["files"] as any[])[0].role = "asset";
  assert.equal(validateBeginRequest(req, limits).ok, false);
});

test("enforces size limits", () => {
  const small: Limits = { ...limits, maxFileBytes: 1000 };
  assert.equal(validateBeginRequest(goodRequest(), small).ok, false);
  const total: Limits = { ...limits, maxTransferBytes: 4000 };
  const r = validateBeginRequest(goodRequest(), total);
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.code, "E_TOO_LARGE");
  const fewer: Limits = { ...limits, maxFilesPerTransfer: 1 };
  assert.equal(validateBeginRequest(goodRequest(), fewer).ok, false);
});

test("rejects non-integer, negative, and non-finite sizes and frame dimensions", () => {
  for (const size of [1.5, -1, Number.NaN, "10"]) {
    const req = goodRequest();
    (req["files"] as any[])[1].size = size;
    assert.equal(validateBeginRequest(req, limits).ok, false, String(size));
  }
  for (const w of [0, -5, Infinity, 100000]) {
    const req = goodRequest();
    (req["frame"] as any).width = w;
    assert.equal(validateBeginRequest(req, limits).ok, false, String(w));
  }
});

test("rejects malformed transferId and non-object bodies", () => {
  const req = goodRequest();
  req["transferId"] = "../../etc";
  assert.equal(validateBeginRequest(req, limits).ok, false);
  for (const body of [null, 5, "x", [], undefined]) assert.equal(validateBeginRequest(body, limits).ok, false);
});

test("canonicalJson is key-order independent and drops undefined", () => {
  assert.equal(canonicalJson({ b: 1, a: { d: 2, c: undefined, e: [3, { z: 1, y: 2 }] } }), '{"a":{"d":2,"e":[3,{"y":2,"z":1}]},"b":1}');
});

test("lifecycle transitions", () => {
  assert.equal(canTransition("receiving", "committed"), true);
  assert.equal(canTransition("committed", "building"), true);
  assert.equal(canTransition("building", "built"), true);
  assert.equal(canTransition("receiving", "built"), false);
  assert.equal(canTransition("aborted", "committed"), false);
  assert.equal(isTerminal("aborted"), true);
  assert.equal(isTerminal("built"), false);
});
