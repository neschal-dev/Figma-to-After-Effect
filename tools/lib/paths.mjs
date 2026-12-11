// Cross-platform path helpers for the build tools and tests.
//
// RULE: never build a file system path from `new URL(import.meta.url).pathname`. On Windows that yields
// "/D:/proj/x" (a leading slash before the drive letter); join()/resolve() then treat it as "rooted on the
// current drive" and produce "D:\D:\proj\x", which is invalid. Use fileURLToPath() (via moduleDir() below).
import path from "node:path";
import { fileURLToPath } from "node:url";

/** The path flavour to use: Windows rules when `windows` is true (or, if omitted, when running on Windows). */
export function pathApi(windows) {
  return (windows ?? process.platform === "win32") ? path.win32 : path.posix;
}

/**
 * Directory of the module identified by import.meta.url, as a native path.
 * `windows` is for tests only: it forces Windows or POSIX parsing regardless of the host OS.
 */
export function moduleDir(metaUrl, { windows } = {}) {
  const api = pathApi(windows);
  return api.dirname(fileURLToPath(metaUrl, windows === undefined ? undefined : { windows }));
}

/** Absolute path of the repository root (this file lives in <root>/tools/lib). */
export function repoRoot() {
  return path.resolve(moduleDir(import.meta.url), "..", "..");
}

export function repoPath(...segments) {
  return path.join(repoRoot(), ...segments);
}

/**
 * Throw if `p` has the shape produced by the URL.pathname mistake, or any other malformed Windows path.
 * A Windows path has at most one drive colon, at index 1. A rooted path that starts with a drive
 * ("\D:\...") is never valid. POSIX paths are not checked (a colon is legal there).
 */
export function assertPlausiblePath(p, api = path) {
  if (typeof p !== "string" || p.length === 0) throw new TypeError("path must be a non-empty string");
  if (api.sep !== "\\") return;
  const body = p.replace(/^[\\/]{2}[?.][\\/]/, ""); // allow the \\?\ and \\.\ extended-length prefixes
  if (/^[\\/][A-Za-z]:/.test(body) || body.indexOf(":", 2) !== -1) {
    throw new Error(
      `Malformed Windows path: ${JSON.stringify(p)}. It looks like URL.pathname was used as a file path; ` +
        `use fileURLToPath() (see tools/lib/paths.mjs).`,
    );
  }
}

/**
 * Resolve an output path: absolute paths are normalised and used as given; relative paths are resolved against
 * `base` (the repository root by default), never against the current working directory.
 */
export function resolveOutputPath(p, base = repoRoot(), api = path) {
  assertPlausiblePath(p, api);
  return api.isAbsolute(p) ? api.normalize(p) : api.resolve(base, p);
}
