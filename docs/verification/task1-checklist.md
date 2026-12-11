# Task 1 verification checklist (run on your Windows machine, After Effects 2027)

**Why this exists.** Everything below the line "Verified in the Linux sandbox" in the README was tested without After Effects, Figma or Windows. The sandbox could prove the logic, protocol, security controls and the ES3 bundle against a *mock* of After Effects that encodes our *assumptions* about its DOM. It could not prove those assumptions. This checklist does.

Please run the steps in order and record what you see, including failures. A failure is a useful result: it tells us which assumption was wrong. Paste the results back using the template at the end.

Prerequisites: Windows, After Effects 2027 at `C:\Program Files\Adobe\Adobe After Effects 2027`, Figma Desktop, **Node.js 22.18 or newer** (`node --version`), this repository unzipped somewhere.

---

## Step 0: Environment probe (read-only)

```powershell
powershell -ExecutionPolicy Bypass -File tools\env-probe\probe.ps1
```

Record the whole output. It answers: Node version; AE install present; `CEPHtmlEngine.exe` version (the **CEP version**); registry debug flags; CEP extension folder contents; whether port 47821 is free; whether Creative Cloud Desktop is present.

*Resolves:* which CSXS runtime AE 2027 uses (the manifest asks for a minimum of 11.0).

## Step 1: Install, test and build on Windows

```powershell
npm install
npm run check
npm run build:debug
```

`npm run check` = typecheck + all tests (119 expected) + build. The tests passed on Linux; **running them on Windows is itself a check** of path handling, file locking and atomic renames. Record any failing test name and message.

*Resolves:* Windows behaviour of atomic rename, temp paths, and the companion's file handling.

## Step 2: ExtendScript self-test (no CEP panel involved)

In After Effects: **Edit > Preferences > Scripting & Expressions**, tick **Allow Scripts to Write Files and Access Network**. Then **File > Scripts > Run Script File...** and choose `dist\tools\run-selftest.jsx`.

It writes `figma-to-ae-selftest.json` to your Desktop. Send me that file. Look at these fields:

| Field | Meaning |
|---|---|
| `ae`, `extendScript` | Exact AE build and engine version |
| `builtins` | Which ES5 functions this ExtendScript really has (`"function"` or `"undefined"`). Our bundle works without any of them; this tells us what we could rely on. |
| `fileWrite.ok` and `utf8RoundTrip` | Whether scripts may write files and handle non-ASCII text |
| `apiSurface` | Whether `saveFrameToPng`, `applyPreset`, `TextDocument` and `app.fonts` exist in AE 2027 |
| `jsonPerf` | Real ExtendScript JSON speed on a ~4 MB document (`parseMs`) |

*Resolves:* is the ES3 bundle valid in the real engine, JSON parse cost, API availability.

## Step 3: CEP panel loads

```powershell
powershell -ExecutionPolicy Bypass -File tools\dev-setup\setup-cep-dev.ps1
```

Restart After Effects, then open **Window > Extensions (Legacy) > Figma to AE (dev)** (the menu may just say **Extensions**).

Record: does the panel appear? What do the rows say for **After Effects**, **CEP API** and **Builder script**? Copy the log line starting "Bridge functions:".

If it does not appear: confirm `%APPDATA%\Adobe\CEP\extensions\com.figmatoae.dev` exists and contains `CSXS\manifest.xml`; look for `CEP*-AEFT*.log` in `%TEMP%`; then try changing `Version="[22.0,99.9]"` to `"[22,99.9]"` in `hosts\ae-cep\CSXS\manifest.xml`, rebuild, restart AE. Report which variant worked.

*Resolves:* manifest validity on AE 2027, CEP runtime version, `window.__adobe_cep__` bridge, ScriptPath loading.

## Step 4: Start the companion

```powershell
npm run companion
```

Record: did a **Windows Firewall** prompt appear? (Loopback-only binding should not trigger one.) Note the pairing code shown in the console.

## Step 5: Pair the panel and test the WebSocket

In the panel, type the pairing code and press **Pair with companion**. Expect **Companion: connected**. Then press **Reconnect**, and also stop and restart the companion: the panel should say "disconnected (retrying)" and then reconnect on its own (you will need a new pairing code only if you wiped the data folder).

*Resolves:* a CEP page loaded from `file://` can open `ws://localhost:47821` and `fetch` the companion (ADR-002).

## Step 6: Figma plugin (the key unknown)

1. In Figma Desktop: **Plugins > Development > Import plugin from manifest...** and choose `dist\figma-plugin\manifest.json`.
2. Create a frame (for example 400 x 300) containing one rectangle with a solid fill, positioned at a non-integer spot such as x = 40.5, y = 25. No rounding, stroke or effects for the first run.
3. Run the plugin (**Plugins > Development > Figma to AE (dev)**). Enter the pairing code (run `pair` in the companion console for a fresh one if needed), select the rectangle, press **Send selection to After Effects**.

Record exactly what the plugin message says. **If it reports "Cannot reach the companion"**, open **Plugins > Development > Open console**, copy any red errors, and tell me. That is the answer to whether main-thread `fetch` to `localhost` works in your Figma (ADR-004), and the fallback is ready to switch on.

*Resolves:* main-thread fetch to localhost; the `Origin` it sends; Chrome Local Network Access behaviour; large-body behaviour (later).

## Step 7: Check the result in After Effects

Expected: a new composition named after the frame with a native shape layer "Rectangle ..." and a footage layer "... (Figma render)". Then:

1. Open `%LOCALAPPDATA%\FigmaToAE\transfers\<id>\report.json`. Record `ok`, `durationMs`, `nodes[0].maxAbsError` and `warnings`.
2. Zoom to 400% on the rectangle's corners. Toggle the footage layer's visibility on and off. The edges of the native shape and the Figma-rendered PNG should line up. Note any visible offset in pixels and its direction.
3. In the Timeline, set the footage layer's blend mode to **Difference** (it sits above the shape). A perfect match is black; note any lit edge pixels.
4. Check the shape layer's Position and the rectangle's Size in the Timeline against Figma's X, Y, W, H (position equals centre: X + W/2, Y + H/2).
5. The plugin should show "Built in After Effects" and the panel log should show the build line.

*Resolves:* whether the AE DOM match names and value shapes in our code are correct (the mock assumed them); whether coordinates map without a flip or offset; undo grouping (one **Edit > Undo** should remove the whole transfer).

## Step 8: Failure drills

| Drill | Expected |
|---|---|
| Stop the companion, press Send | Plugin says it cannot reach the companion within a few seconds, no crash |
| Enter a wrong pairing code 5 times | Locked message; a fresh `pair` in the console does **not** bypass the 60 s lock |
| Close the AE panel, press Send, then reopen the panel | Plugin says "committed but not picked up"; when the panel connects and pairs, the transfer builds by itself |
| Rotate the rectangle 15 degrees and send | Builds; report warns "rotation not applied" (Task 1 limit) |
| Add a stroke or drop shadow and send | Builds; report lists the unsupported properties; the PNG layer still shows them |
| Select two objects or a text layer | Plugin refuses with a clear message |

## Step 9: Report back

```
Step 0: Node ___ | CEPHtmlEngine version ___ | CC Desktop folder present ___ | port 47821 ___
Step 1: npm run check: ___ (list failures)
Step 2: selftest.json attached | fileWrite.ok ___ | jsonPerf.parseMs ___ | saveFrameToPng ___
Step 3: panel appears ___ | CEP API ___ | builder script ___ | manifest variant that worked ___
Step 4: firewall prompt ___
Step 5: websocket connected ___ | auto-reconnect ___
Step 6: plugin result ___ | console errors ___
Step 7: ok ___ | durationMs ___ | maxAbsError ___ | visible offset ___ | single undo ___
Step 8: drills passed ___ | surprises ___
```

## Acceptance for Task 1

| Criterion | Proven where |
|---|---|
| Protocol, atomicity, integrity, lifecycle | Sandbox tests (Linux). Windows via step 1. |
| Security controls (loopback, Host, Origin, token, pairing lock, limits) | Sandbox tests; built binary smoke-tested; Windows via steps 4 to 5 |
| ES3 bundle valid in the real engine | Step 2 |
| CEP panel loads in AE 2027 | Step 3 |
| Figma main-thread fetch reaches companion | Step 6 |
| Native shape matches Figma geometry in AE | Step 7 |
| Failure handling | Step 8 |

Task 1 is **not** complete until steps 2, 3, 6 and 7 pass on your machine.
