# Companion security requirements

Status: implemented in `packages/companion/src/{server,security,store}.ts`. Every control below has a test in `packages/companion/test/` unless marked otherwise. Tests ran on Linux only; Windows-specific behaviour is in the verification checklist.

## Threat model

The companion listens on loopback and accepts files that After Effects will turn into layers. Who can reach it:

1. **Any web page open in any browser on this machine** can try to send requests to `localhost`. This is the main remote threat.
2. **DNS-rebinding pages** can make a hostile domain resolve to 127.0.0.1 and then read responses.
3. **Other local processes**, including other Windows users' processes (loopback is machine-wide).
4. **Malformed or hostile files** sent by an authenticated client (bugs, or a stolen token).

Out of scope for v1: malware already running as the same user (it can read the token from Figma's or the panel's storage), network attackers (nothing listens beyond loopback), supply-chain attacks beyond keeping dependencies minimal.

## Requirements and status

| # | Requirement | How | Tested by |
|---|---|---|---|
| S1 | **Loopback binding only.** | Listens on `127.0.0.1`, and on `::1` when available. Never `0.0.0.0`. | smoke test of built binary shows `127.0.0.1` only; companion startup test |
| S2 | **Host header allow-list** (DNS rebinding). Accept only `localhost`, `127.0.0.1`, `[::1]` with the bound port. | Checked on every HTTP request and WebSocket upgrade, before routing. | `security.test.ts` (foreign hosts, wrong port, suffix tricks), `panel-ws.test.ts` |
| S3 | **Origin hygiene.** Refuse any web origin; allow absent or the literal `null` (Figma plugin and CEP panel). | HTTP and WebSocket. No CORS grant is ever issued to a refused origin. `Access-Control-Allow-Origin` is `null`, never `*`. | `security.test.ts`, `panel-ws.test.ts` |
| S4 | **Authentication is the real boundary.** `Origin: null` can be produced by any sandboxed iframe on any page, so the Origin check reduces noise but **does not authenticate**. | Every route except `health`, `pair` and preflight requires `Authorization: Bearer <token>`. Tokens carry a role (`plugin` or `panel`); a token for one role is refused for the other. | `security.test.ts`, `panel-ws.test.ts` |
| S5 | **Strong, revocable credentials.** | 256-bit random tokens. Only SHA-256 hashes are stored (`clients.json`). Comparison is constant-time over digests with no early exit. Clients can be revoked. | `security.test.ts` ("tokens are stored only as hashes") |
| S6 | **Pairing resists guessing.** | Short code (8 chars, about 39 bits), valid 10 min, max 4 uses, only on user action (printed on the companion console). After 5 failures in 60 s, pairing locks for 60 s, even for the correct code. | `security.test.ts` (lockout, expiry, use limit) |
| S7 | **Strict request validation.** | Exact-match route table (no decoding, no query strings), method allow-list, JSON content type, body size caps, schema validation that copies only known fields, safe-path rules (see protocol doc), reserved names, ids by regex. | `security.test.ts`, `transfer.test.ts`, `protocol.test.ts` |
| S8 | **Resource limits.** | Per-file, per-transfer and file-count caps; `Content-Length` required for uploads; running byte count enforced regardless of header; concurrency cap; header size cap (16 KiB); header, socket-inactivity and keep-alive timeouts; WebSocket 64 KiB max message and 5 s auth deadline. A request rejected before its body was read is answered **after** the body has been read and discarded (bounded: 64 MiB or 10 s by default), so the connection is never reset under a client that is still sending (on Windows a reset makes the client lose the response). Past the bound the error is sent, the body is still read and discarded for a short linger period (2 s by default), and then the connection is closed. After a WebSocket protocol error the close handshake is allowed to finish; `terminate()` is only a delayed fallback (2 s). | `transfer.test.ts`, `panel-ws.test.ts`, `early-close.test.ts`, `ws-util.test.ts` |
| S9 | **No information leakage.** | Errors carry a code and short message only; no stack traces or file system paths. Logs never contain tokens or pairing codes. The pairing code is shown only on the interactive console. | `security.test.ts`; smoke test (code not in log file) |
| S10 | **Least privilege.** | Runs as the current user on an unprivileged port (47821 by default). Data under `%LOCALAPPDATA%\FigmaToAE`, which inherits the user-only ACL of the profile *(assumption, to be confirmed on the target machine)*. Single runtime dependency (`ws`). | checklist |
| S11 | **Resilience.** | Stale staging wiped at startup; idle transfers expire; failed or aborted uploads leave nothing visible. | `transfer.test.ts` |

## Residual risks (accepted for v1, not hidden)

* A process running as the same user can read the stored token (Figma `clientStorage`, panel `localStorage`) and act as that client.
* A client that keeps sending more than the drain bound (64 MiB or 10 s) after a rejection is sent the error and given a 2 s linger period to read it; after that the connection is closed, and a client that has still not read the response can see a reset instead. The plugin sends only sizes it has declared, so this affects abusive or buggy clients, not normal use.
* Local denial of service: any local process can fill the concurrency slots or the pairing lock-out window (the lock-out can be triggered by anyone who can reach the port; it only blocks *new pairing* for 60 s).
* Traffic is plain HTTP on loopback. Acceptable on a single-user machine; revisit before any non-loopback use.
* Chrome's Local Network Access prompt behaviour inside Figma Desktop is unverified (see checklist, step 6).
* `Access-Control-Allow-Private-Network` is returned when asked; whether it is needed is unknown.

## Operating rules

* Run `npm audit` after every dependency change; keep runtime dependencies at one.
* Never log request headers or bodies.
* Never bind to anything but loopback without a new design review.
