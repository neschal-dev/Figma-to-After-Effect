import { COMMIT_FILE, MANIFEST_FILE, PROTOCOL_ID, PROTOCOL_MAJOR } from "../../transfer-protocol/src/constants.ts";
import { fileExists, fileSize, folderExists, readText } from "./lib/fs.ts";
import { parseJson } from "./lib/json.ts";
import { codedError, isArray } from "./lib/util.ts";
import { validateIr } from "./ir-validate.ts";
import type { IrDocument } from "../../ir/src/index.ts";

export interface ManifestFile {
  id: string;
  role: string;
  path: string;
  mime: string;
  size: number;
  sha256: string;
}

export interface LoadedTransfer {
  dir: string;
  transferId: string;
  files: ManifestFile[];
  frame: { nodeId: string; name: string; width: number; height: number };
  ir: IrDocument;
}

function asObject(v: unknown, what: string): { [k: string]: unknown } {
  if (v === null || typeof v !== "object" || isArray(v)) throw codedError("E_TRANSFER_INVALID", what + " is not an object");
  return v as { [k: string]: unknown };
}

function safePath(p: unknown): p is string {
  return typeof p === "string" && p.length > 0 && p.length < 200 && p.indexOf("..") < 0 && p.charAt(0) !== "/" && p.indexOf("\\") < 0 && p.indexOf(":") < 0;
}

export function lastSegment(dir: string): string {
  const trimmed = dir.charAt(dir.length - 1) === "/" ? dir.substring(0, dir.length - 1) : dir;
  return trimmed.substring(trimmed.lastIndexOf("/") + 1);
}

/**
 * Load a committed transfer folder. Verifies what ExtendScript can cheaply verify: the commit marker,
 * protocol version, that every manifest file exists with the exact size recorded by the companion.
 * (SHA-256 was verified by the companion before commit; ExtendScript has no native hashing.)
 */
export function loadTransfer(dir: string): LoadedTransfer {
  if (!folderExists(dir)) throw codedError("E_NOT_FOUND", "Transfer folder not found: " + dir);
  const commitPath = dir + "/" + COMMIT_FILE;
  if (!fileExists(commitPath)) throw codedError("E_NOT_COMMITTED", "No commit.json: transfer is incomplete or not committed");
  const commit = asObject(parseJson(readText(commitPath)), "commit.json");
  const cproto = asObject(commit["protocol"], "commit.protocol");
  if (cproto["id"] !== PROTOCOL_ID || cproto["major"] !== PROTOCOL_MAJOR) {
    throw codedError("E_PROTOCOL_VERSION", "Unsupported transfer protocol (builder speaks " + PROTOCOL_MAJOR + ")");
  }
  if (commit["state"] !== "committed") throw codedError("E_NOT_COMMITTED", "commit.json state is not 'committed'");

  const manifest = asObject(parseJson(readText(dir + "/" + MANIFEST_FILE)), "manifest.json");
  const transferId = String(manifest["transferId"]);
  if (transferId !== String(commit["transferId"]) || transferId !== lastSegment(dir)) {
    throw codedError("E_TRANSFER_INVALID", "transferId mismatch between folder, manifest and commit record");
  }

  const rawFiles = manifest["files"];
  if (!isArray(rawFiles) || rawFiles.length === 0) throw codedError("E_TRANSFER_INVALID", "manifest has no files");
  const files: ManifestFile[] = [];
  for (let i = 0; i < rawFiles.length; i++) {
    const f = asObject(rawFiles[i], "manifest file entry");
    if (!safePath(f["path"])) throw codedError("E_TRANSFER_INVALID", "Unsafe path in manifest");
    const entry: ManifestFile = {
      id: String(f["id"]),
      role: String(f["role"]),
      path: f["path"] as string,
      mime: String(f["mime"]),
      size: Number(f["size"]),
      sha256: String(f["sha256"]),
    };
    const actual = fileSize(dir + "/" + entry.path);
    if (actual < 0) throw codedError("E_INTEGRITY", "Missing file: " + entry.path);
    if (actual !== entry.size) throw codedError("E_INTEGRITY", "Size mismatch for " + entry.path + ": expected " + entry.size + ", found " + actual);
    files.push(entry);
  }

  // Cheap cross-check against the companion's commit record (ExtendScript cannot hash files).
  let total = 0;
  for (let i = 0; i < files.length; i++) total += files[i]!.size;
  if (files.length !== Number(commit["fileCount"]) || total !== Number(commit["totalBytes"])) {
    throw codedError("E_INTEGRITY", "manifest.json disagrees with commit.json (file count or total size)");
  }

  let irFile: ManifestFile | null = null;
  for (let i = 0; i < files.length; i++) {
    if (files[i]!.role === "ir") {
      irFile = files[i]!;
      break;
    }
  }
  if (!irFile) throw codedError("E_TRANSFER_INVALID", "No IR file in manifest");

  const ir = parseJson(readText(dir + "/" + irFile.path));
  const problems = validateIr(ir, files);
  if (problems.length > 0) throw codedError("E_IR_INVALID", "Invalid IR: " + problems.slice(0, 5).join("; "));

  const frame = asObject(manifest["frame"], "manifest.frame");
  return {
    dir,
    transferId,
    files,
    ir: ir as IrDocument,
    frame: { nodeId: String(frame["nodeId"]), name: String(frame["name"]), width: Number(frame["width"]), height: Number(frame["height"]) },
  };
}
