import { createHash } from "node:crypto";
import { createWriteStream, promises as fsp } from "node:fs";
import { dirname, join } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Readable } from "node:stream";
import {
  COMMIT_FILE,
  MANIFEST_FILE,
  PROTOCOL_ID,
  PROTOCOL_MAJOR,
  PROTOCOL_MINOR,
  STATUS_FILE,
  ProtocolError,
  canTransition,
  canonicalJson,
  isTerminal,
  type BeginRequest,
  type CommitRecord,
  type CommittedManifest,
  type FileEntry,
  type StatusRecord,
  type TransferState,
} from "../../transfer-protocol/src/index.ts";
import type { CompanionConfig } from "./config.ts";
import { exists, renameWithRetry, writeFileAtomic } from "./fsutil.ts";
import { sha256hex } from "./security.ts";

export type Logger = (event: string, fields?: Record<string, unknown>) => void;

interface ActiveTransfer {
  req: BeginRequest;
  createdAt: number;
  received: Map<string, { size: number; sha256: string }>;
  inflight: Set<string>;
  committing: boolean;
}

export class TransferStore {
  readonly transfersDir: string;
  readonly stagingDir: string;
  private readonly active = new Map<string, ActiveTransfer>();
  /** Per-transfer serialisation of status changes (several panels or messages may race). */
  private readonly statusLocks = new Map<string, Promise<unknown>>();

  private readonly cfg: CompanionConfig;
  private readonly log: Logger;

  constructor(cfg: CompanionConfig, log: Logger) {
    this.cfg = cfg;
    this.log = log;
    this.transfersDir = join(cfg.dataDir, "transfers");
    this.stagingDir = join(this.transfersDir, ".staging");
  }

  /** Startup: ensure directories exist and delete staging left over from a previous process. */
  async init(): Promise<void> {
    await fsp.mkdir(this.transfersDir, { recursive: true });
    await fsp.rm(this.stagingDir, { recursive: true, force: true });
    await fsp.mkdir(this.stagingDir, { recursive: true });
    await this.prune();
  }

  activeCount(): number {
    return this.active.size;
  }

  async begin(req: BeginRequest): Promise<void> {
    if (this.active.has(req.transferId) || (await exists(join(this.transfersDir, req.transferId)))) {
      throw new ProtocolError("E_TRANSFER_EXISTS", "A transfer with this id already exists", 409);
    }
    if (this.active.size >= this.cfg.limits.maxConcurrentTransfers) {
      throw new ProtocolError("E_BUSY", "Too many transfers in progress", 429);
    }
    await fsp.mkdir(join(this.stagingDir, req.transferId), { recursive: true });
    this.active.set(req.transferId, { req, createdAt: Date.now(), received: new Map(), inflight: new Set(), committing: false });
    this.log("transfer.begin", { transferId: req.transferId, files: req.files.length });
  }

  private getActive(id: string): ActiveTransfer {
    const t = this.active.get(id);
    if (!t) throw new ProtocolError("E_NOT_FOUND", "No such transfer in progress", 404);
    return t;
  }

  /**
   * Stream one file into staging. The body is written to "<path>.part", verified (exact size, SHA-256 if
   * declared), then renamed into place. Any failure removes the partial file and leaves the transfer
   * uncommitted.
   */
  async putFile(id: string, fileId: string, body: Readable, contentLength: number | undefined, declaredSha256: string | undefined): Promise<{ size: number; sha256: string }> {
    const t = this.getActive(id);
    if (t.committing) throw new ProtocolError("E_BAD_STATE", "Transfer is being committed", 409);
    const entry = t.req.files.find((f) => f.id === fileId);
    if (!entry) throw new ProtocolError("E_NOT_FOUND", "File id not declared in this transfer", 404);
    if (t.received.has(fileId) || t.inflight.has(fileId)) throw new ProtocolError("E_FILE_EXISTS", "File already uploaded", 409);
    if (contentLength === undefined) throw new ProtocolError("E_LENGTH_REQUIRED", "Content-Length is required", 411);
    if (contentLength !== entry.size) {
      throw new ProtocolError("E_SIZE_MISMATCH", `Content-Length ${contentLength} does not match declared size ${entry.size}`, 400);
    }

    const target = join(this.stagingDir, id, ...entry.path.split("/"));
    const part = `${target}.part`;
    await fsp.mkdir(dirname(target), { recursive: true });
    t.inflight.add(fileId);

    const hash = createHash("sha256");
    let bytes = 0;
    const limiter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        bytes += chunk.length;
        if (bytes > entry.size) return cb(new ProtocolError("E_TOO_LARGE", "Body exceeds declared size", 413));
        hash.update(chunk);
        cb(null, chunk);
      },
    });

    try {
      const out = createWriteStream(part, { flags: "wx" });
      await pipeline(body, limiter, out);
      if (bytes !== entry.size) throw new ProtocolError("E_SIZE_MISMATCH", `Received ${bytes} bytes, declared ${entry.size}`, 400);
      const digest = hash.digest("hex");
      const expected = (declaredSha256 ?? entry.sha256)?.toLowerCase();
      if (declaredSha256 && entry.sha256 && declaredSha256.toLowerCase() !== entry.sha256.toLowerCase()) {
        throw new ProtocolError("E_HASH_MISMATCH", "Header hash disagrees with manifest hash", 422);
      }
      if (expected && expected !== digest) throw new ProtocolError("E_HASH_MISMATCH", "SHA-256 does not match declared hash", 422);
      // Flush to disk before the file becomes visible under its final name.
      const fh = await fsp.open(part, "r+");
      try {
        await fh.sync();
      } finally {
        await fh.close();
      }
      await renameWithRetry(part, target);
      t.received.set(fileId, { size: bytes, sha256: digest });
      return { size: bytes, sha256: digest };
    } catch (err) {
      await fsp.rm(part, { force: true });
      if (err instanceof ProtocolError) throw err;
      // Premature close (client aborted), disk errors, etc.
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ERR_STREAM_PREMATURE_CLOSE") throw new ProtocolError("E_SIZE_MISMATCH", "Upload ended before the declared size was received", 400);
      this.log("transfer.put.error", { transferId: id, fileId, code: code ?? "unknown" });
      throw new ProtocolError("E_INTERNAL", "Could not store file", 500);
    } finally {
      t.inflight.delete(fileId);
    }
  }

  /** Verify completeness, write manifest + commit record, then publish with one atomic directory rename. */
  async commit(id: string): Promise<{ path: string; fileCount: number; totalBytes: number }> {
    const t = this.getActive(id);
    if (t.committing) throw new ProtocolError("E_BAD_STATE", "Commit already in progress", 409);
    if (t.inflight.size > 0) throw new ProtocolError("E_BAD_STATE", "Uploads still in progress", 409);
    const missing = t.req.files.filter((f) => !t.received.has(f.id)).map((f) => f.id);
    if (missing.length > 0) throw new ProtocolError("E_INCOMPLETE", `Missing files: ${missing.join(", ")}`, 409);
    t.committing = true;
    const staging = join(this.stagingDir, id);
    const finalDir = join(this.transfersDir, id);
    try {
      const now = new Date().toISOString();
      const files: CommittedManifest["files"] = t.req.files.map((f: FileEntry) => ({ ...f, sha256: t.received.get(f.id)!.sha256 }));
      const manifest: CommittedManifest = {
        protocol: { id: PROTOCOL_ID, major: PROTOCOL_MAJOR, minor: PROTOCOL_MINOR },
        transferId: id,
        source: t.req.source,
        irVersion: t.req.irVersion,
        frame: t.req.frame,
        createdAt: new Date(t.createdAt).toISOString(),
        committedAt: now,
        files,
      };
      const totalBytes = files.reduce((n, f) => n + f.size, 0);
      const manifestText = JSON.stringify(manifest, null, 2);
      const commit: CommitRecord = {
        protocol: { id: PROTOCOL_ID, major: PROTOCOL_MAJOR, minor: PROTOCOL_MINOR },
        transferId: id,
        state: "committed",
        committedAt: now,
        manifestSha256: sha256hex(canonicalJson(manifest)),
        fileCount: files.length,
        totalBytes,
      };
      const status: StatusRecord = { transferId: id, state: "committed", updatedAt: now };
      await writeFileAtomic(join(staging, MANIFEST_FILE), manifestText);
      await writeFileAtomic(join(staging, STATUS_FILE), JSON.stringify(status));
      await writeFileAtomic(join(staging, COMMIT_FILE), JSON.stringify(commit, null, 2)); // written last: its presence marks a complete folder
      await renameWithRetry(staging, finalDir); // the atomic publish step
      this.active.delete(id);
      this.log("transfer.committed", { transferId: id, files: files.length, totalBytes });
      return { path: finalDir, fileCount: files.length, totalBytes };
    } catch (err) {
      t.committing = false;
      if (err instanceof ProtocolError) throw err;
      this.log("transfer.commit.error", { transferId: id, code: (err as NodeJS.ErrnoException).code ?? "unknown" });
      throw new ProtocolError("E_INTERNAL", "Could not commit transfer", 500);
    }
  }

  async abort(id: string): Promise<void> {
    this.getActive(id);
    this.active.delete(id);
    await fsp.rm(join(this.stagingDir, id), { recursive: true, force: true });
    this.log("transfer.aborted", { transferId: id });
  }

  /** Expire receiving transfers that have been idle too long. Returns the ids expired. */
  async expireStale(now: number = Date.now()): Promise<string[]> {
    const expired: string[] = [];
    for (const [id, t] of this.active) {
      if (now - t.createdAt > this.cfg.stagingTtlMs && t.inflight.size === 0) {
        this.active.delete(id);
        await fsp.rm(join(this.stagingDir, id), { recursive: true, force: true });
        expired.push(id);
        this.log("transfer.expired", { transferId: id });
      }
    }
    return expired;
  }

  async getStatus(id: string): Promise<StatusRecord> {
    if (this.active.has(id)) return { transferId: id, state: "receiving", updatedAt: new Date(this.active.get(id)!.createdAt).toISOString() };
    try {
      return JSON.parse(await fsp.readFile(join(this.transfersDir, id, STATUS_FILE), "utf8")) as StatusRecord;
    } catch {
      throw new ProtocolError("E_NOT_FOUND", "No such transfer", 404);
    }
  }

  /** Record a post-commit state change reported by the CEP panel. */
  setStatus(id: string, state: TransferState, summary?: StatusRecord["summary"]): Promise<StatusRecord> {
    const prev = this.statusLocks.get(id) ?? Promise.resolve();
    const run = prev.catch(() => {}).then(() => this.setStatusLocked(id, state, summary));
    this.statusLocks.set(id, run);
    void run.then(
      () => { if (this.statusLocks.get(id) === run) this.statusLocks.delete(id); },
      () => { if (this.statusLocks.get(id) === run) this.statusLocks.delete(id); },
    );
    return run;
  }

  private async setStatusLocked(id: string, state: TransferState, summary?: StatusRecord["summary"]): Promise<StatusRecord> {
    const current = await this.getStatus(id);
    if (this.active.has(id)) throw new ProtocolError("E_BAD_STATE", "Transfer not committed yet", 409);
    if (!canTransition(current.state, state)) {
      throw new ProtocolError("E_BAD_STATE", `Cannot move from ${current.state} to ${state}`, 409);
    }
    const next: StatusRecord = { transferId: id, state, updatedAt: new Date().toISOString() };
    if (summary) next.summary = summary;
    await writeFileAtomic(join(this.transfersDir, id, STATUS_FILE), JSON.stringify(next));
    return next;
  }

  /** Committed transfers still waiting for the panel (for delivery when the panel connects). */
  async listPending(): Promise<Array<{ transferId: string; path: string }>> {
    const out: Array<{ transferId: string; path: string }> = [];
    for (const name of await fsp.readdir(this.transfersDir)) {
      if (name.startsWith(".")) continue;
      try {
        const st = JSON.parse(await fsp.readFile(join(this.transfersDir, name, STATUS_FILE), "utf8")) as StatusRecord;
        if (st.state === "committed") out.push({ transferId: name, path: join(this.transfersDir, name) });
      } catch {
        /* ignore folders without a readable status */
      }
    }
    return out;
  }

  /** Keep the newest N finished transfers; never touch pending (committed/building) ones. */
  async prune(): Promise<void> {
    const finished: Array<{ name: string; mtime: number }> = [];
    for (const name of await fsp.readdir(this.transfersDir)) {
      if (name.startsWith(".")) continue;
      try {
        const st = JSON.parse(await fsp.readFile(join(this.transfersDir, name, STATUS_FILE), "utf8")) as StatusRecord;
        if (st.state === "built" || st.state === "failed" || isTerminal(st.state)) {
          finished.push({ name, mtime: (await fsp.stat(join(this.transfersDir, name))).mtimeMs });
        }
      } catch {
        /* skip */
      }
    }
    finished.sort((a, b) => b.mtime - a.mtime);
    for (const old of finished.slice(this.cfg.retainTransfers)) {
      await fsp.rm(join(this.transfersDir, old.name), { recursive: true, force: true });
      this.log("transfer.pruned", { transferId: old.name });
    }
  }
}
