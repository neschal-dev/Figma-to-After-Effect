import type { FileRole } from "./constants.ts";
import type { TransferState } from "./lifecycle.ts";

export interface Version {
  major: number;
  minor: number;
}

export interface FileEntry {
  /** Stable id used in upload URLs. [a-z0-9_-]{1,64}. */
  id: string;
  role: FileRole;
  /** Relative POSIX path inside the transfer folder. Validated; never used to build paths unchecked. */
  path: string;
  mime: string;
  /** Exact byte size, declared up front. Enforced on upload. */
  size: number;
  /** Optional client-declared SHA-256 (hex). Verified if present. The companion always records its own. */
  sha256?: string;
}

export interface FrameInfo {
  nodeId: string;
  name: string;
  width: number;
  height: number;
}

/** Body of POST /v1/transfers. */
export interface BeginRequest {
  protocol: { id: string; major: number; minor: number };
  /** 32 lowercase hex chars (128-bit random), chosen by the client. */
  transferId: string;
  source: { app: "figma"; pluginVersion: string };
  irVersion: Version;
  frame: FrameInfo;
  files: FileEntry[];
}

/** manifest.json inside a committed transfer. Companion-authored; every file has a sha256. */
export interface CommittedManifest {
  protocol: { id: string; major: number; minor: number };
  transferId: string;
  source: { app: "figma"; pluginVersion: string };
  irVersion: Version;
  frame: FrameInfo;
  createdAt: string;
  committedAt: string;
  files: Array<FileEntry & { sha256: string }>;
}

/** commit.json: written by the companion immediately before the atomic directory rename. */
export interface CommitRecord {
  protocol: { id: string; major: number; minor: number };
  transferId: string;
  state: "committed";
  committedAt: string;
  /** SHA-256 over canonicalJson(manifest.json content). Lets tools detect manifest tampering. */
  manifestSha256: string;
  fileCount: number;
  totalBytes: number;
}

/** status.json: the only mutable file in a committed transfer; replaced atomically (tmp + rename). */
export interface StatusRecord {
  transferId: string;
  state: TransferState;
  updatedAt: string;
  /** Short, size-capped summary from the builder (never the full report). */
  summary?: { warnings: number; errors: number; durationMs?: number; message?: string };
}

/** Messages on the companion <-> panel WebSocket. */
export type CompanionToPanel =
  | { type: "hello"; protocolMajor: number; companionVersion: string }
  | { type: "authenticated" }
  | { type: "transfer.committed"; transferId: string; path: string }
  | { type: "error"; code: string; message: string };

export type PanelToCompanion =
  | { type: "auth"; token: string }
  | { type: "transfer.status"; transferId: string; state: TransferState; summary?: StatusRecord["summary"] };
