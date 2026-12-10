// Minimal JSON parser/serializer in ES3-safe style. ExtendScript has no JSON object, and the common
// polyfill (json2) parses with eval(); this parser never evaluates its input.

import { codedError, hasOwn, isArray } from "./util.ts";

const MAX_DEPTH = 200;

export function parseJson(text: string): unknown {
  let i = 0;
  const n = text.length;

  function fail(msg: string): never {
    throw codedError("E_JSON", "JSON parse error at " + i + ": " + msg);
  }

  function ws(): void {
    while (i < n) {
      const c = text.charCodeAt(i);
      if (c === 32 || c === 10 || c === 13 || c === 9) i++;
      else break;
    }
  }

  function parseString(): string {
    i++; // opening quote
    let out = "";
    let start = i;
    while (i < n) {
      const c = text.charCodeAt(i);
      if (c === 34) {
        out += text.substring(start, i);
        i++;
        return out;
      }
      if (c < 32) fail("control character in string");
      if (c === 92) {
        out += text.substring(start, i);
        i++;
        const e = text.charAt(i);
        if (e === "n") out += "\n";
        else if (e === "t") out += "\t";
        else if (e === "r") out += "\r";
        else if (e === "b") out += "\b";
        else if (e === "f") out += "\f";
        else if (e === '"' || e === "\\" || e === "/") out += e;
        else if (e === "u") {
          const hex = text.substring(i + 1, i + 5);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail("bad unicode escape");
          out += String.fromCharCode(parseInt(hex, 16));
          i += 4;
        } else fail("bad escape");
        i++;
        start = i;
      } else i++;
    }
    return fail("unterminated string");
  }

  function parseNumber(): number {
    const m = /^-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?/.exec(text.substring(i, i + 40));
    if (!m) fail("bad number");
    i += m![0].length;
    return parseFloat(m![0]);
  }

  function parseValue(depth: number): unknown {
    if (depth > MAX_DEPTH) fail("nesting too deep");
    ws();
    if (i >= n) fail("unexpected end");
    const c = text.charAt(i);
    if (c === "{") {
      i++;
      const obj: { [k: string]: unknown } = {};
      ws();
      if (text.charAt(i) === "}") {
        i++;
        return obj;
      }
      for (;;) {
        ws();
        if (text.charAt(i) !== '"') fail("expected string key");
        const key = parseString();
        // Assigning obj["__proto__"] would change the object's prototype instead of creating a property
        // (native JSON.parse uses defineProperty, which ES3 lacks). Our data never uses this key: refuse it.
        if (key === "__proto__") fail("forbidden key '__proto__'");
        ws();
        if (text.charAt(i) !== ":") fail("expected ':'");
        i++;
        obj[key] = parseValue(depth + 1);
        ws();
        const d = text.charAt(i);
        i++;
        if (d === "}") return obj;
        if (d !== ",") fail("expected ',' or '}'");
      }
    }
    if (c === "[") {
      i++;
      const arr: unknown[] = [];
      ws();
      if (text.charAt(i) === "]") {
        i++;
        return arr;
      }
      for (;;) {
        arr.push(parseValue(depth + 1));
        ws();
        const d = text.charAt(i);
        i++;
        if (d === "]") return arr;
        if (d !== ",") fail("expected ',' or ']'");
      }
    }
    if (c === '"') return parseString();
    if (c === "-" || (c >= "0" && c <= "9")) return parseNumber();
    if (text.substring(i, i + 4) === "true") {
      i += 4;
      return true;
    }
    if (text.substring(i, i + 5) === "false") {
      i += 5;
      return false;
    }
    if (text.substring(i, i + 4) === "null") {
      i += 4;
      return null;
    }
    return fail("unexpected character '" + c + "'");
  }

  const v = parseValue(0);
  ws();
  if (i < n) fail("trailing characters");
  return v;
}

function quote(s: string): string {
  let out = '"';
  for (let k = 0; k < s.length; k++) {
    const c = s.charCodeAt(k);
    const ch = s.charAt(k);
    if (ch === '"') out += '\\"';
    else if (ch === "\\") out += "\\\\";
    else if (c === 10) out += "\\n";
    else if (c === 13) out += "\\r";
    else if (c === 9) out += "\\t";
    else if (c < 32 || c === 0x2028 || c === 0x2029) out += "\\u" + ("0000" + c.toString(16)).slice(-4);
    else out += ch;
  }
  return out + '"';
}

export function stringifyJson(value: unknown, indent?: string, level?: number): string {
  const lvl = level || 0;
  const pad = indent ? "\n" + new Array(lvl + 2).join(indent) : "";
  const padEnd = indent ? "\n" + new Array(lvl + 1).join(indent) : "";
  if (value === null || value === undefined) return "null";
  const t = typeof value;
  if (t === "string") return quote(value as string);
  if (t === "number") return isFinite(value as number) ? String(value) : "null";
  if (t === "boolean") return value ? "true" : "false";
  if (isArray(value)) {
    if (value.length === 0) return "[]";
    const parts: string[] = [];
    for (let k = 0; k < value.length; k++) parts.push(stringifyJson(value[k], indent, lvl + 1));
    return "[" + pad + parts.join("," + pad) + padEnd + "]";
  }
  const parts: string[] = [];
  const o = value as { [k: string]: unknown };
  for (const key in o) {
    if (!hasOwn(o, key) || o[key] === undefined || typeof o[key] === "function") continue;
    parts.push(quote(key) + (indent ? ": " : ":") + stringifyJson(o[key], indent, lvl + 1));
  }
  if (parts.length === 0) return "{}";
  return "{" + pad + parts.join("," + pad) + padEnd + "}";
}
