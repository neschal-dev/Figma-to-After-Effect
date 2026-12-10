import { test } from "node:test";
import assert from "node:assert/strict";
import { parseJson, stringifyJson } from "../src/lib/json.ts";

const samples: unknown[] = [
  null, true, false, 0, -0.5, 1e21, 3.14159, "", "plain", 'quote " and \\ backslash', "line\nbreak\ttab\r", "unicode \u00e9\u4e2d\ud83d\ude00", "\u2028\u2029", "ctrl\u0001\u001f",
  [], {}, [1, [2, [3, []]]], { a: { b: { c: [1, { d: null }] } } },
  { id: "node-1", x: 1.25, path: [[0, 0], [10.5, 20.25]], visible: true, name: "Layer \u00e9" },
];

test("parse(stringify(x)) round-trips and agrees with native JSON", () => {
  for (const v of samples) {
    const text = stringifyJson(v);
    assert.deepEqual(parseJson(text), JSON.parse(JSON.stringify(v)), text);
    assert.deepEqual(parseJson(JSON.stringify(v)), JSON.parse(JSON.stringify(v)));
    assert.deepEqual(JSON.parse(text), JSON.parse(JSON.stringify(v)), "output of stringifyJson is valid JSON");
  }
});

test("parses whitespace, escapes and exponents like native JSON", () => {
  const text = ' \n\t{ "a" : [ 1 , 2e3 , -4.5E-2 , "\\u0041\\n\\/" ] , "b":{ } } ';
  assert.deepEqual(parseJson(text), JSON.parse(text));
});

test("rejects malformed input with a coded error and never evaluates it", () => {
  const bad = ["", "{", "[1,]", '{"a":1,}', "{'a':1}", "nul", "01", "1.", '"abc', '"\\x"', "[1] x", '{"a" 1}', "undefined", "NaN", "__proto__", "(function(){})()", '"\\u12G4"', '"line\nbreak"'];
  for (const t of bad) {
    assert.throws(() => parseJson(t), (e: any) => e.code === "E_JSON", JSON.stringify(t));
  }
});

test("deeply nested input is refused instead of overflowing the stack", () => {
  assert.throws(() => parseJson("[".repeat(500) + "]".repeat(500)), (e: any) => e.code === "E_JSON");
});

test("stringify skips undefined/functions in objects, maps non-finite numbers to null, supports indent", () => {
  assert.equal(stringifyJson({ a: undefined, b: () => 1, c: 1 }), '{"c":1}');
  assert.equal(stringifyJson([Number.NaN, Infinity]), "[null,null]");
  assert.equal(stringifyJson({ a: [1] }, "  "), '{\n  "a": [\n    1\n  ]\n}');
});

test("keys named like Object.prototype members are data; '__proto__' is refused (prototype safety)", () => {
  const v = parseJson('{"constructor": 2, "hasOwnProperty": 3, "toString": 4}') as Record<string, number>;
  assert.equal(Object.keys(v).length, 3);
  assert.equal(v["constructor"], 2);
  assert.throws(() => parseJson('{"__proto__": {"polluted": true}}'), (e: any) => e.code === "E_JSON");
  assert.throws(() => parseJson('{"a":{"__proto__":1}}'), (e: any) => e.code === "E_JSON");
  assert.equal(({} as Record<string, unknown>)["polluted"], undefined);
});

test("parses a large document (informational timing, not a performance claim for ExtendScript)", () => {
  const arr = [];
  for (let i = 0; i < 20000; i++) arr.push({ id: "n" + i, x: i * 1.25, path: [[0, 0], [10.5, 20.25]], ok: true });
  const text = JSON.stringify({ nodes: arr });
  const t0 = performance.now();
  const out = parseJson(text) as { nodes: unknown[] };
  const ms = performance.now() - t0;
  assert.equal(out.nodes.length, 20000);
  console.log(`    [info] parsed ${(text.length / 1e6).toFixed(1)} MB in ${ms.toFixed(0)} ms on Node (NOT representative of ExtendScript; see selfTest().jsonPerf in AE)`);
});
