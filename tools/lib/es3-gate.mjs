// ES3 conformance gate for ExtendScript bundles.
//  1. The file must parse as ES3 (acorn, ecmaVersion 3, reserved words rejected even as property names).
//  2. It must not reference ES5+ built-ins that ExtendScript is not guaranteed to provide.
// This is a static check. tools/ae-run/run-selftest.jsx reports what the real engine provides.
import { parse } from "acorn";

// Unambiguous ES5+ members/globals. (indexOf/lastIndexOf are ambiguous with String methods; they are
// covered dynamically by tests that remove Array.prototype.indexOf before running the bundle.)
const BANNED_MEMBERS = new Set([
  "forEach", "map", "filter", "reduce", "reduceRight", "some", "every", "bind", "trim", "trimStart", "trimEnd",
  "isArray", "keys", "values", "entries", "create", "defineProperty", "defineProperties", "getPrototypeOf",
  "getOwnPropertyNames", "getOwnPropertyDescriptor", "freeze", "isFrozen", "seal", "assign", "from", "includes",
  "startsWith", "endsWith", "repeat", "padStart", "padEnd", "isInteger", "isFinite", "isNaN", "now", "stringify", "parse",
  "find", "findIndex", "fill", "flat", "flatMap", "matchAll", "replaceAll", "at",
]);
// Calls like Number.isFinite are banned, but plain isFinite()/isNaN() (ES1) are fine: only MemberExpressions are checked.
const BANNED_GLOBALS = new Set(["JSON", "Promise", "Map", "Set", "WeakMap", "WeakSet", "Symbol", "Proxy", "Reflect", "TextEncoder", "TextDecoder", "setTimeout", "setInterval", "console", "require", "module", "exports", "window", "document"]);

export function es3Gate(source, label = "bundle") {
  const problems = [];
  let ast;
  try {
    ast = parse(source, { ecmaVersion: 3, sourceType: "script", allowReserved: "never", locations: true });
  } catch (e) {
    return [{ line: e.loc?.line ?? 0, col: e.loc?.column ?? 0, message: `${label}: not valid ES3: ${e.message}` }];
  }
  const where = (n) => ({ line: n.loc.start.line, col: n.loc.start.column });
  (function walk(node, parent) {
    if (!node || typeof node.type !== "string") return;

    // Banned ES5+ methods: flag CALLS (obj.map(...), Object.keys(...)). Plain property reads such as the IR's
    // `node.fill` are data, not Array.prototype.fill, and `typeof Object.keys` is a legitimate feature probe.
    if (node.type === "CallExpression" && node.callee.type === "MemberExpression") {
      const m = node.callee;
      const name = m.computed ? (m.property.type === "Literal" ? String(m.property.value) : null) : m.property.name;
      if (name && BANNED_MEMBERS.has(name)) problems.push({ ...where(m), message: `${label}: ES5+ method call '.${name}()' is not available in ES3` });
    }

    // Banned globals: flag any use except `typeof X` probes, declarations and property keys.
    if (node.type === "Identifier" && BANNED_GLOBALS.has(node.name)) {
      const isPropertyKey = parent && ((parent.type === "MemberExpression" && parent.property === node && !parent.computed) || (parent.type === "Property" && parent.key === node && !parent.computed));
      const isDeclaration = parent && parent.type === "VariableDeclarator" && parent.id === node;
      const isTypeofProbe = parent && parent.type === "UnaryExpression" && parent.operator === "typeof";
      if (!isPropertyKey && !isDeclaration && !isTypeofProbe) problems.push({ ...where(node), message: `${label}: global '${node.name}' is not available in ExtendScript` });
    }
    for (const key of Object.keys(node)) {
      const v = node[key];
      if (Array.isArray(v)) for (const c of v) walk(c, node);
      else if (v && typeof v.type === "string") walk(v, node);
    }
  })(ast, null);
  return problems;
}
