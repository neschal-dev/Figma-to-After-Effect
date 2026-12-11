# Transfer protocol v1

Status: implemented in `packages/transfer-protocol` and `packages/companion`; exercised by the 119-test suite (including a plugin-to-companion-to-builder end-to-end test) on Linux. **Not yet run on Windows.**

## 1. Purpose and guarantees

The protocol moves one design transfer (IR + assets) from the Figma plugin to After Effects through the local companion. It guarantees:

1. **Atomic publication.** After Effects can only ever see a transfer folder that was complete when it was published. Partial uploads are invisible.
2. **Detectable damage.** Truncation, size drift, hash mismatch and tampering with the manifest are detected at defined points (section 6).
3. **Explicit lifecycle.** Every transfer has exactly one state; illegal transitions are refused.
4. **Versioned.** Protocol and IR versions are checked; unknown major versions are rejected, never guessed at.

Non-goals for v1: resumable uploads, delta updates, multi-machine transfer, encryption (loopback only).

## 2. Versioning

| Item | Value | Rule |
|---|---|---|
| Protocol id | `figma-to-ae.transfer` | Must match exactly. |
| Protocol version | `1.0` (major.minor) | Different **major** is rejected (`E_PROTOCOL_VERSION`). A newer **minor** is accepted; unknown fields are dropped, never stored. |
| IR version | `1.0` | Checked separately by the builder (`E_IR_INVALID`). |

Adding optional fields is a minor bump. Changing the meaning or removing a field is a major bump.

## 3. Lifecycle

```
            +--> aborted   (client DELETE, or error during upload)
            +--> expired   (idle longer than stagingTtl, or companion restart)
receiving --+--> rejected  (reserved)
            +--> committed --> building --> built
                                 |  ^         |
                                 v  +---------+  (rebuild allowed)
                               failed
```

* `receiving` exists only in the companion's staging area (`transfers/.staging/<id>`). After Effects never reads there.
* `committed`, `building`, `built`, `failed` are recorded in `status.json` inside the published folder.
* Transitions are defined once in `packages/transfer-protocol/src/lifecycle.ts` and enforced by the companion. Status changes for one transfer are serialised (a race between two panel messages was found by a test and fixed).
* After Effects reports `building` / `built` / `failed` through the panel; the plugin polls `GET /v1/transfers/{id}`.

## 4. Folder layout

```
%LOCALAPPDATA%\FigmaToAE\
  companion\clients.json            hashed tokens only
  companion\logs\companion-YYYY-MM-DD.log
  transfers\
    .staging\<id>\...               mutable, companion-only, wiped on startup
    <id>\                           published, immutable except the two files marked *
      manifest.json                 companion-authored; every file has size + sha256
      commit.json                   written LAST inside staging; marks a complete folder
      status.json *                 replaced atomically (tmp + rename)
      report.json *                 written by the AE builder (tmp + rename)
      ir\main.json
      assets\<name>.png
      reference.png
```

`<id>` is 32 lowercase hex characters chosen by the client.

## 5. Atomic write rules

1. Each uploaded file is streamed to `<path>.part`, verified, flushed (`fsync`), then renamed to its final name, all inside staging.
2. At commit the companion writes `manifest.json`, `status.json`, then `commit.json` (each via tmp + rename), then publishes the folder with **one directory rename** `staging/<id>` to `transfers/<id>`. Both are on the same volume, so the rename is a single metadata operation.
3. A reader that sees `transfers/<id>` sees every file. A reader that finds no `commit.json` must refuse the folder (the builder does: `E_NOT_COMMITTED`).
4. On Windows, `rename` can fail with `EPERM`/`EACCES`/`EBUSY` while antivirus or the indexer holds a freshly written file. The companion retries on `win32` for those codes only, with exponential back-off (about 3 s total), then reports the original error.
5. **Known gap:** Node cannot `fsync` a directory on Windows, so durability of the final rename across a power cut is left to NTFS journaling. Atomic *visibility* is unaffected. *(Unverified assumption; see the checklist.)*

## 6. Integrity: what is checked, where

| Layer | Check | Where |
|---|---|---|
| Declared size | Every file's exact byte size is declared in `begin`; `Content-Length` must equal it; body longer than declared is cut off (`E_TOO_LARGE`) | Companion, per upload |
| Truncation | Premature connection close removes the `.part` file; commit then fails `E_INCOMPLETE` | Companion |
| Content hash | SHA-256 computed while streaming and recorded in `manifest.json`. If the client declares a hash (manifest field or `X-Content-SHA256`), a mismatch is `E_HASH_MISMATCH`. | Companion |
| Completeness | Commit requires every declared file uploaded | Companion |
| Manifest consistency | `commit.json` carries `fileCount`, `totalBytes`, and `manifestSha256` | Companion writes; builder cross-checks count and total |
| Folder consistency | Folder name = `transferId` in manifest and commit record | Builder |
| File presence and size | Every manifest file exists with the recorded size | Builder (ExtendScript cannot hash) |

**Honest limits:** in v1 the plugin does not send hashes (the plugin sandbox has no `crypto`; a pure-JS SHA-256 is deferred until measurements say it is worth the cost), so a corruption between Figma's memory and the companion's socket would be caught only by the size check. The builder verifies sizes, not hashes. Both are listed as residual risks, not solved problems.

## 7. HTTP API (loopback only)

All paths are under `/v1`. Bodies are JSON unless noted. Errors are `{ "error": { "code", "message" } }`.

| Method and path | Auth | Purpose |
|---|---|---|
| `GET /health` | none | Protocol and companion version. No secrets. |
| `POST /pair` | none (pairing code) | `{code, role: "plugin"|"panel", name}` gives `{clientId, token}` |
| `POST /transfers` | plugin | Begin: declares frame, IR version and the exact file list. Returns `201` and state `receiving`. |
| `PUT /transfers/{id}/files/{fileId}` | plugin | Raw bytes. `Content-Length` required and equal to the declared size. Optional `X-Content-SHA256`. |
| `POST /transfers/{id}/commit` | plugin | Verify, publish atomically, notify panels. |
| `GET /transfers/{id}` | plugin | Current `StatusRecord`. |
| `DELETE /transfers/{id}` | plugin | Abort while `receiving`. |
| `OPTIONS *` | none | CORS preflight (see security doc). |

WebSocket `ws://localhost:{port}/v1/panel` (panel only): first message must be `{type:"auth", token}` within 5 s. Companion sends `authenticated`, `hello`, then `transfer.committed {transferId, path}` for new and still-pending transfers. Panel sends `transfer.status {transferId, state, summary?}` with state `building`, `built` or `failed`. Messages from one connection are processed strictly in order.

## 8. Error codes

`E_BAD_REQUEST, E_BAD_HOST, E_BAD_ORIGIN, E_UNAUTHORIZED, E_PAIRING_FAILED, E_PAIRING_LOCKED, E_NOT_FOUND, E_METHOD_NOT_ALLOWED, E_PROTOCOL_VERSION, E_INVALID_MANIFEST, E_TOO_LARGE, E_LENGTH_REQUIRED, E_SIZE_MISMATCH, E_HASH_MISMATCH, E_FILE_EXISTS, E_INCOMPLETE, E_TRANSFER_EXISTS, E_BAD_STATE, E_BUSY, E_INTERNAL`. Builder-side codes (in `report.json`): `E_NOT_FOUND, E_NOT_COMMITTED, E_PROTOCOL_VERSION, E_TRANSFER_INVALID, E_INTEGRITY, E_IR_INVALID, E_IO, E_AE_API, E_JSON, E_BUILD`.

## 9. Limits (defaults, configurable; limits are not performance claims)

Early-rejection drain 64 MiB / 10 s, then 2 s linger; control body 1 MiB; file 256 MiB; transfer 512 MiB; 2000 files; 2 concurrent receiving transfers; WebSocket message 64 KiB; staging TTL 1 h; 20 finished transfers retained.

## 10. Path safety

File paths are relative POSIX, at most 4 segments and 160 characters, characters `A-Za-z0-9._-` only, no leading dot, no trailing dot, no Windows device names (`con`, `nul`, `com1`...), unique case-insensitively, extension must match the MIME type, and reserved names (`manifest.json`, `commit.json`, `status.json`, `report.json`) cannot be uploaded. Upload URLs use declared file ids, never client-supplied paths.
