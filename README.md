# Figma to After Effects transfer tool

Personal tool. Target: **Windows, After Effects 2027, CEP (v1)**. Architecture: Figma plugin, local companion, CEP panel, ExtendScript builder, joined by a versioned, atomic transfer protocol.

> **Status: Task 1 (walking skeleton) is written and tested in a Linux sandbox. It has NOT been run in After Effects, Figma or on Windows.** The skeleton is complete when the steps in `docs/verification/task1-checklist.md` pass on your machine. Until then, treat every "works" below as "works against our mock of After Effects".

## What Task 1 does

Select **one rectangle inside a frame** in Figma, click *Send*. After Effects gets a composition the size of the frame containing a **native shape layer** at the same position and size, plus the Figma-rendered **PNG** of the rectangle on top for visual comparison. Not in scope: text, gradients, strokes, effects, rotation, groups, masks (unsupported properties are listed in `report.json`, never silently dropped).

## Quick start (Windows)

```powershell
node --version            # needs 22.18 or newer
npm install
npm run check             # typecheck + 119 tests + build
npm run build:debug       # same build, plus a CEP .debug file
powershell -ExecutionPolicy Bypass -File tools\dev-setup\setup-cep-dev.ps1
npm run companion         # prints a pairing code; leave it running
```

Then follow `docs/verification/task1-checklist.md` (probe, self-test, panel, plugin, comparison).

## Layout

```
packages/
  transfer-protocol/  versioned protocol: types, validation, lifecycle (environment-neutral)
  ir/                 intermediate representation types (Task 1 subset)
  companion/          loopback server: auth, atomic storage, WebSocket to the panel
  figma-plugin/       main-thread extraction and fetch client, tiny UI
  ae-builder/         TypeScript compiled to an ES3 ExtendScript bundle
    src/ae-dom/       the ONLY code that touches After Effects objects
hosts/ae-cep/         thin CEP panel (no Node.js)
tools/                build, ES3 gate, typecheck, Windows setup and probe scripts
docs/                 protocol, security, benchmarks, ADRs, future notes, checklist
```

## What is verified, and where

| Claim | Evidence | Where tested |
|---|---|---|
| Protocol validation, lifecycle, atomic publish, integrity checks | 119 automated tests (suite total) including crash-style cases (client disconnect mid-upload, stalled upload, tampered manifest) | Linux sandbox |
| Security controls: loopback, Host and Origin checks, tokens, pairing lock, limits, no leaks | Tests plus a smoke test of the **built** companion process with `curl` | Linux sandbox |
| Plugin client, companion and builder agree on the contract | End-to-end test using the real companion and the real ES3 bundle | Linux sandbox |
| Bundle is valid ES3 and avoids ES5 built-ins | acorn ES3 parse, AST gate, and a run inside a VM with those built-ins deleted (with a canary test) | Linux sandbox |
| Real bugs found by tests or by your Windows run, and fixed | status-update race on one WebSocket; `__proto__` key swallowed by the ES3 JSON parser; **Windows run:** doubled-drive path in two test files, and the server resetting connections it rejected while the client was still sending (HTTP 413 and WebSocket 1009) | Linux sandbox, then your Windows run |
| **Windows behaviour** (rename retries, paths, firewall) | **not tested** | your machine, checklist step 1 and 4 |
| **After Effects 2027 DOM** (match names, value shapes, coordinates) | **assumed; tested only against our own mock** | your machine, checklist step 7 |
| **CEP panel loads; WebSocket from `file://`** | **not tested** | checklist steps 3 and 5 |
| **Figma main-thread fetch to localhost** | **not tested** (typings and docs only) | checklist step 6 |
| PowerShell scripts, `panel.ts` and `main.ts` (Figma adapters), `ui.html` | typechecked only; **never executed** | checklist |

## Known limits of Task 1

Rectangle only, axis-aligned, solid fill; rotation not applied; no SHA-256 from the plugin (sizes are enforced, the companion hashes); the builder checks sizes not hashes; no visual-diff automation; composition duration and frame rate are fixed (5 s, 30 fps).

## Documents

* `docs/protocol/transfer-protocol-v1.md`: lifecycle, atomic writes, integrity layers
* `docs/security/companion-security.md`: threat model, controls, residual risks
* `docs/benchmarks/measurement-plan.md`: accuracy, fidelity and performance measured separately; all targets are hypotheses
* `docs/decisions/`: ADR-001 CEP, ADR-002 no Node in panel, ADR-003 build pipeline and Bolt evaluation, ADR-004 direct fetch
* `docs/future/commercial-considerations.md`: licensing, updates, diagnostics, compatibility (not implemented)
* `docs/verification/task1-checklist.md`: what to run on your machine and what to send back
