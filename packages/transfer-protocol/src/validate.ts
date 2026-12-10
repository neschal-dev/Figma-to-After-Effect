import {
  FILE_ROLES,
  MIME_EXTENSIONS,
  PROTOCOL_ID,
  PROTOCOL_MAJOR,
  RESERVED_PATHS,
  type DEFAULT_LIMITS,
} from "./constants.ts";
import type { ErrorCode } from "./errors.ts";
import type { BeginRequest, FileEntry } from "./types.ts";

export type Limits = { -readonly [K in keyof typeof DEFAULT_LIMITS]: number };

export type Result<T> = { ok: true; value: T } | { ok: false; code: ErrorCode; message: string };

const ID_RE = /^[a-z0-9_-]{1,64}$/;
const TRANSFER_ID_RE = /^[0-9a-f]{32}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const SEGMENT_RE = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/;
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/** AE composition size limit (assumption from AE documentation; the builder re-checks against AE itself). */
export const MAX_FRAME_DIMENSION = 30000;
const MAX_PATH_LENGTH = 160;
const MAX_PATH_DEPTH = 4;

export function isValidTransferId(id: unknown): id is string {
  return typeof id === "string" && TRANSFER_ID_RE.test(id);
}

export function isValidFileId(id: unknown): id is string {
  return typeof id === "string" && ID_RE.test(id);
}

/**
 * Relative POSIX path safe on Windows and elsewhere. Rejects traversal, absolute paths, backslashes,
 * drive letters, dot-segments, Windows reserved device names, trailing dots/spaces and odd characters.
 */
export function isSafeRelativePath(p: unknown): p is string {
  if (typeof p !== "string" || p.length === 0 || p.length > MAX_PATH_LENGTH) return false;
  const segments = p.split("/");
  if (segments.length > MAX_PATH_DEPTH) return false;
  for (const seg of segments) {
    if (!SEGMENT_RE.test(seg)) return false; // also rejects "", ".", "..", leading dots, backslashes, ":", spaces
    if (seg.endsWith(".")) return false;
    if (WINDOWS_RESERVED.test(seg)) return false;
  }
  return true;
}

function fail<T>(code: ErrorCode, message: string): Result<T> {
  return { ok: false, code, message };
}

function isObj(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function isInt(v: unknown, min: number, max: number): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
}

function isDim(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v > 0 && v <= MAX_FRAME_DIMENSION;
}

function shortString(v: unknown, max: number): v is string {
  return typeof v === "string" && v.length >= 1 && v.length <= max;
}

/** Validate and normalise a begin request. Unknown fields are dropped (never stored or echoed). */
export function validateBeginRequest(input: unknown, limits: Limits): Result<BeginRequest> {
  if (!isObj(input)) return fail("E_BAD_REQUEST", "Body must be a JSON object");

  const protocol = input["protocol"];
  if (!isObj(protocol) || protocol["id"] !== PROTOCOL_ID || !isInt(protocol["major"], 0, 1000) || !isInt(protocol["minor"], 0, 1000)) {
    return fail("E_PROTOCOL_VERSION", "Missing or unrecognised protocol descriptor");
  }
  if (protocol["major"] !== PROTOCOL_MAJOR) {
    return fail("E_PROTOCOL_VERSION", `Unsupported protocol major version ${String(protocol["major"])}; companion speaks ${PROTOCOL_MAJOR}`);
  }

  if (!isValidTransferId(input["transferId"])) return fail("E_INVALID_MANIFEST", "transferId must be 32 lowercase hex characters");

  const source = input["source"];
  if (!isObj(source) || source["app"] !== "figma" || !shortString(source["pluginVersion"], 40)) {
    return fail("E_INVALID_MANIFEST", "source must be { app: 'figma', pluginVersion }");
  }

  const irVersion = input["irVersion"];
  if (!isObj(irVersion) || !isInt(irVersion["major"], 0, 1000) || !isInt(irVersion["minor"], 0, 1000)) {
    return fail("E_INVALID_MANIFEST", "irVersion must be { major, minor }");
  }

  const frame = input["frame"];
  if (!isObj(frame) || !shortString(frame["nodeId"], 64) || !shortString(frame["name"], 200) || !isDim(frame["width"]) || !isDim(frame["height"])) {
    return fail("E_INVALID_MANIFEST", "frame must be { nodeId, name, width, height } with sane dimensions");
  }

  const files = input["files"];
  if (!Array.isArray(files) || files.length === 0) return fail("E_INVALID_MANIFEST", "files must be a non-empty array");
  if (files.length > limits.maxFilesPerTransfer) return fail("E_TOO_LARGE", `Too many files (max ${limits.maxFilesPerTransfer})`);

  const seenIds = new Set<string>();
  const seenPaths = new Set<string>();
  const outFiles: FileEntry[] = [];
  let total = 0;
  let irCount = 0;

  for (const f of files) {
    if (!isObj(f)) return fail("E_INVALID_MANIFEST", "Each file entry must be an object");
    const { id, role, path, mime, size, sha256 } = f as Record<string, unknown>;
    if (!isValidFileId(id)) return fail("E_INVALID_MANIFEST", "Invalid file id");
    if (seenIds.has(id)) return fail("E_INVALID_MANIFEST", `Duplicate file id: ${id}`);
    seenIds.add(id);
    if (typeof role !== "string" || !(FILE_ROLES as readonly string[]).includes(role)) return fail("E_INVALID_MANIFEST", `Invalid role for ${id}`);
    if (!isSafeRelativePath(path)) return fail("E_INVALID_MANIFEST", `Unsafe path for ${id}`);
    const lower = path.toLowerCase(); // Windows file systems are case-insensitive
    if (seenPaths.has(lower)) return fail("E_INVALID_MANIFEST", `Duplicate path (case-insensitive): ${path}`);
    seenPaths.add(lower);
    if (RESERVED_PATHS.includes(lower)) return fail("E_INVALID_MANIFEST", `Reserved path: ${path}`);
    if (typeof mime !== "string" || !Object.prototype.hasOwnProperty.call(MIME_EXTENSIONS, mime)) return fail("E_INVALID_MANIFEST", `Unsupported mime for ${id}`);
    const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
    if (path.indexOf(".") < 0 || ext !== MIME_EXTENSIONS[mime]) return fail("E_INVALID_MANIFEST", `Path extension does not match mime for ${id}`);
    if (!isInt(size, 0, limits.maxFileBytes)) return fail("E_TOO_LARGE", `Invalid or oversized size for ${id} (max ${limits.maxFileBytes})`);
    total += size;
    if (total > limits.maxTransferBytes) return fail("E_TOO_LARGE", `Transfer exceeds ${limits.maxTransferBytes} bytes`);
    if (sha256 !== undefined && (typeof sha256 !== "string" || !SHA256_RE.test(sha256))) return fail("E_INVALID_MANIFEST", `Invalid sha256 for ${id}`);
    if (role === "ir") irCount++;
    const entry: FileEntry = { id, role: role as FileEntry["role"], path, mime, size };
    if (sha256 !== undefined) entry.sha256 = sha256;
    outFiles.push(entry);
  }
  if (irCount < 1) return fail("E_INVALID_MANIFEST", "At least one file with role 'ir' is required");

  return {
    ok: true,
    value: {
      protocol: { id: PROTOCOL_ID, major: protocol["major"], minor: protocol["minor"] },
      transferId: input["transferId"],
      source: { app: "figma", pluginVersion: source["pluginVersion"] },
      irVersion: { major: irVersion["major"], minor: irVersion["minor"] },
      frame: { nodeId: frame["nodeId"], name: frame["name"], width: frame["width"], height: frame["height"] },
      files: outFiles,
    },
  };
}
