import { test } from "node:test";
import assert from "node:assert/strict";
import { es3Gate } from "../lib/es3-gate.mjs";

const messages = (src: string): string[] => es3Gate(src, "t").map((p: { message: string }) => p.message);

test("accepts plain ES3", () => {
  assert.deepEqual(messages("var a = [1,2]; for (var i = 0; i < a.length; i++) { a[i] = a[i] + 1; } function f(x) { return x.fill + 1; }"), []);
});

test("rejects ES5+ method calls", () => {
  for (const src of ["[1].map(function(x){return x;})", "[1].forEach(function(){})", "Object.keys({})", "Array.isArray([])", "' a '.trim()", "Date.now()", "f.bind(null)", "[1].includes(1)", "x['filter'](f)"]) {
    assert.ok(messages(src).length > 0, src);
  }
});

test("rejects ES5+ globals but allows typeof probes", () => {
  assert.ok(messages("var x = JSON.parse('{}');").length > 0);
  assert.ok(messages("var p = new Promise(function(){});").length > 0);
  assert.ok(messages("console.log(1)").length > 0);
  assert.deepEqual(messages("var has = typeof JSON; var k = typeof Object.keys;"), []);
});

test("rejects syntax that is not ES3", () => {
  for (const src of ["var o = {default: 1};", "var o = {a: 1,};", "var x = [1,2,]; x.class = 2;", "const a = 1;", "var f = () => 1;", "var o = { get a() { return 1; } };", "var s = `t`;"]) {
    assert.ok(messages(src).length > 0, src);
  }
});

test("a property read named like an ES5 method is not a call and is allowed", () => {
  assert.deepEqual(messages("var n = {}; var f = n.fill; var m = n.map;"), []);
});
