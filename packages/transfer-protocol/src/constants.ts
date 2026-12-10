// Transfer protocol constants. Environment-neutral: no Node or DOM imports,
// because the Figma plugin sandbox, the companion and tests all import this.

export const PROTOCOL_ID = "figma-to-ae.transfer";
export const PROTOCOL_MAJOR = 1;
export const PROTOCOL_MINOR = 0;

/** Default loopback port. Must also appear in the Figma plugin manifest (devAllowedDomains). */
export const DEFAULT_PORT = 47821;

export const API_PREFIX = "/v1";

/** Defaults; the companion makes these configurable. These are limits, not performance claims. */
export const DEFAULT_LIMITS = {
  maxControlBodyBytes: 1024 * 1024, // JSON control messages
  maxFileBytes: 256 * 1024 * 1024,
  maxTransferBytes: 512 * 1024 * 1024,
  maxFilesPerTransfer: 2000,
  maxConcurrentTransfers: 2,
  maxWsMessageBytes: 64 * 1024,
} as const;

export const FILE_ROLES = ["ir", "asset", "fallback", "reference"] as const;
export type FileRole = (typeof FILE_ROLES)[number];

/** MIME types accepted for uploaded files, mapped to the only file extension allowed for each. */
export const MIME_EXTENSIONS: Readonly<Record<string, string>> = {
  "application/json": "json",
  "image/png": "png",
  "image/jpeg": "jpg",
};

export const MANIFEST_FILE = "manifest.json";
export const COMMIT_FILE = "commit.json";
export const STATUS_FILE = "status.json";
export const REPORT_FILE = "report.json";

/** Files the companion writes itself. Clients may not upload files with these paths. */
export const RESERVED_PATHS: readonly string[] = [MANIFEST_FILE, COMMIT_FILE, STATUS_FILE, REPORT_FILE];
