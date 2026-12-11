// Regression tests for the Windows path bug: `new URL(import.meta.url).pathname` yields "/D:/proj/x" on Windows,
// and join()/resolve() turned that into "D:\D:\proj\x". Windows path semantics are exercised through `path.win32`
// and fileURLToPath({ windows: true }), so these tests are meaningful on Linux as well as on Windows.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { bundleAeBuilder } from "../lib/bundle-ae-builder.mjs";
import { assertPlausiblePath, moduleDir, repoPath, repoRoot, resolveOutputPath } from "../lib/paths.mjs";
import { TEST_BUNDLE_DIR, buildTestBundle } from "../lib/test-bundle.mjs";

const w = path.win32;
const META = "file:///D:/figma-to-ae/packages/ae-builder/test/builder.test.ts"; // what import.meta.url looks like on Windows

test("the OLD pattern really produces the invalid doubled-drive path (documents the bug)", () => {
  const old = w.join(w.dirname(new URL(META).pathname), "..", "..", "..", ".build", "test-bundle", "index.jsx");
  assert.equal(old, "\\D:\\figma-to-ae\\.build\\test-bundle\\index.jsx");
  assert.equal(w.parse(old).root, "\\", "no drive letter: rooted on whatever the current drive is");
  assert.equal(w.resolve("D:\\figma-to-ae", old), "D:\\D:\\figma-to-ae\\.build\\test-bundle\\index.jsx", "the exact path from the failure report");
});

test("moduleDir() returns a valid native Windows directory for a Windows file URL", () => {
  const dir = moduleDir(META, { windows: true });
  assert.equal(dir, "D:\\figma-to-ae\\packages\\ae-builder\\test");
  assert.equal(w.parse(dir).root, "D:\\");
  assert.equal(w.resolve(dir, "..", "..", "..", ".build", "test-bundle", "index.jsx"), "D:\\figma-to-ae\\.build\\test-bundle\\index.jsx");
  assert.equal(moduleDir("file:///home/me/repo/tools/x.mjs", { windows: false }), "/home/me/repo/tools");
  assert.equal(moduleDir("file:///C:/Users/Jos%C3%A9/My%20Repo/tools/x.mjs", { windows: true }), "C:\\Users\\Jos\u00e9\\My Repo\\tools", "percent-encoding and spaces are decoded");
});

test("a path with the URL.pathname shape is rejected with an actionable message", () => {
  for (const bad of ["\\D:\\figma-to-ae\\.build\\x", "/D:/figma-to-ae/.build/x", "D:\\D:\\figma-to-ae\\.build\\x", "C:\\a\\C:\\b", "D:\\x:y"]) {
    assert.throws(() => assertPlausiblePath(bad, w), /fileURLToPath/, bad);
    assert.throws(() => resolveOutputPath(bad, "D:\\figma-to-ae", w), /Malformed Windows path/, bad);
  }
  assert.throws(() => assertPlausiblePath("", w), TypeError);
});

test("absolute Windows paths are used as given (never joined onto the project root)", () => {
  const base = "D:\\figma-to-ae";
  assert.equal(resolveOutputPath("D:\\figma-to-ae\\.build\\test-bundle\\run-1\\index.jsx", base, w), "D:\\figma-to-ae\\.build\\test-bundle\\run-1\\index.jsx");
  assert.equal(resolveOutputPath("E:\\elsewhere\\out\\index.jsx", base, w), "E:\\elsewhere\\out\\index.jsx", "a different drive is respected");
  assert.equal(resolveOutputPath("D:/figma-to-ae/.build/x/index.jsx", base, w), "D:\\figma-to-ae\\.build\\x\\index.jsx", "forward slashes are normalised");
  assert.equal(resolveOutputPath("\\\\server\\share\\out\\index.jsx", base, w), "\\\\server\\share\\out\\index.jsx", "UNC paths are valid");
  assert.equal(resolveOutputPath("\\\\?\\D:\\long\\path\\index.jsx", base, w), "\\\\?\\D:\\long\\path\\index.jsx", "extended-length prefix is valid");
  assert.equal(resolveOutputPath("C:\\Users\\Jos\u00e9\\My Repo\\.build\\x.jsx", base, w), "C:\\Users\\Jos\u00e9\\My Repo\\.build\\x.jsx", "spaces and non-ASCII are fine");
});

test("relative paths resolve against the repository root on Windows and POSIX alike", () => {
  const base = "D:\\figma-to-ae";
  for (const rel of [".build\\test-bundle\\index.jsx", ".build/test-bundle/index.jsx", ".\\.build\\test-bundle\\index.jsx"]) {
    assert.equal(resolveOutputPath(rel, base, w), "D:\\figma-to-ae\\.build\\test-bundle\\index.jsx", rel);
  }
  assert.equal(resolveOutputPath("..\\sibling\\out.jsx", base, w), "D:\\sibling\\out.jsx");
  const p = path.posix;
  assert.equal(resolveOutputPath(".build/test-bundle/index.jsx", "/home/u/repo", p), "/home/u/repo/.build/test-bundle/index.jsx");
  assert.equal(resolveOutputPath("/abs/out/index.jsx", "/home/u/repo", p), "/abs/out/index.jsx");
  assert.equal(resolveOutputPath("/tmp/a:b/index.jsx", "/home/u/repo", p), "/tmp/a:b/index.jsx", "a colon is legal in a POSIX path");
});

test("repoRoot()/repoPath() are native absolute paths and point at this repository", () => {
  assert.ok(path.isAbsolute(repoRoot()));
  assert.equal(JSON.parse(readFileSync(path.join(repoRoot(), "package.json"), "utf8")).name, "figma-to-ae");
  assert.equal(repoPath(".build", "test-bundle"), TEST_BUNDLE_DIR);
  assert.equal(repoRoot().includes(`${path.sep}${repoRoot().split(path.sep).slice(-1)[0]}${path.sep}${repoRoot().split(path.sep).slice(-1)[0]}`), false);
});

/** True if `source` contains executable code that takes .pathname of an import.meta.url URL. Comments are ignored. */
function usesUrlPathnameAsPath(source: string): boolean {
  const code = source
    .replace(/\/\*[\s\S]*?\*\//g, "") // block comments
    .split("\n")
    .filter((line) => !/^\s*\/\//.test(line)) // whole-line comments
    .join("\n");
  return /import\.meta\.url\s*\)[\s)]*\.\s*pathname/.test(code); // `...import.meta.url)` then any closing parens/whitespace, then `.pathname`
}

test("static guard self-check: it flags real code in every shape and ignores comments", () => {
  const flagged = [
    "const p = new URL(import.meta.url).pathname;",
    'const out = join(dirname(new URL(import.meta.url).pathname), "..");',
    "const u = new URL(import.meta.url);\nconst p = new URL(import.meta.url) . pathname;",
    "const here = new URL(\n  import.meta.url\n).pathname;",
    "x = (new URL(import.meta.url)).pathname",
  ];
  for (const src of flagged) assert.equal(usesUrlPathnameAsPath(src), true, src);
  const ignored = ["// new URL(import.meta.url).pathname is wrong", "/* new URL(import.meta.url).pathname */", "/**\n * `new URL(import.meta.url).pathname` yields /D:/x\n */", "const p = fileURLToPath(import.meta.url);"];
  for (const src of ignored) assert.equal(usesUrlPathnameAsPath(src), false, src);
});

test("static guard: no source file builds a path from URL.pathname of import.meta.url", () => {
  const offenders: string[] = [];
  const self = path.join("tools", "test", "paths.test.ts");
  (function walk(dir: string): void {
    for (const name of readdirSync(dir)) {
      if (["node_modules", "dist", ".build", ".git"].includes(name)) continue;
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(ts|mts|mjs|js|cjs)$/.test(name) && !full.endsWith(self) && usesUrlPathnameAsPath(readFileSync(full, "utf8"))) offenders.push(path.relative(repoRoot(), full));
    }
  })(repoRoot());
  assert.deepEqual(offenders, [], "use fileURLToPath() / moduleDir() instead of URL.pathname");
});

test("bundleAeBuilder: absolute and relative outputs land where expected, in parallel, independent of the working directory", async () => {
  const absDir = mkdtempSync(path.join(os.tmpdir(), "fta-bundle-abs-"));
  const absOut = path.join(absDir, "nested", "index.jsx");
  const relOut = path.join(".build", "regression-relative", `index-${process.pid}.jsx`); // relative: resolved against the repo root
  const expectedRel = repoPath(".build", "regression-relative", `index-${process.pid}.jsx`);
  const cwd = process.cwd();
  process.chdir(os.tmpdir()); // prove the working directory is irrelevant
  try {
    const [a, r] = await Promise.all([bundleAeBuilder(absOut), bundleAeBuilder(relOut)]); // two concurrent bundles must not collide
    assert.equal(a, absOut);
    assert.equal(r, expectedRel);
    assert.ok(existsSync(absOut) && readFileSync(absOut, "utf8").includes("FigmaToAE"));
    assert.ok(existsSync(expectedRel) && readFileSync(expectedRel, "utf8").includes("FigmaToAE"));
    assert.equal(existsSync(path.join(os.tmpdir(), ".build")), false, "nothing was written relative to the working directory");
    assert.deepEqual(readdirSync(repoPath(".build")).filter((n) => n.startsWith("ae-es5-")), [], "temporary tsc output directories are cleaned up");
  } finally {
    process.chdir(cwd);
    rmSync(absDir, { recursive: true, force: true });
    rmSync(repoPath(".build", "regression-relative"), { recursive: true, force: true });
  }
});

test("buildTestBundle(): output lives under <repo>/.build/test-bundle/run-*/ and dispose() removes it", async () => {
  const b = await buildTestBundle();
  try {
    assert.equal(path.dirname(path.dirname(b.file)), TEST_BUNDLE_DIR);
    assert.ok(path.basename(b.dir).startsWith("run-"));
    assert.ok(existsSync(b.file));
    assert.ok(b.source.includes("FigmaToAE"));
  } finally {
    b.dispose();
  }
  assert.equal(existsSync(b.dir), false);
});
