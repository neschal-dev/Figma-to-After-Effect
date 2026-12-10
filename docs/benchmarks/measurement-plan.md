# Measurement plan: accuracy, fidelity and performance

Three different questions, measured separately, with different tools. **No target in this repository has been validated.** Every threshold below is a *hypothesis* to be replaced by a measured baseline; none may be quoted as a capability.

## 1. Numerical accuracy ("are the numbers right?")

Compares **values**, not pixels.

| What | Source of truth | Compared with | Available |
|---|---|---|---|
| Position, size of a node | Figma node properties as written to the IR | Values **read back from After Effects** properties after the build | Task 1: `report.json` field `maxAbsError` per node |
| Path vertices, tangents | Figma geometry | AE `Shape` object read-back | Experiment 2 |
| Colours, gradient stops | Figma paints | AE property read-back (gradient stops are not readable; compare by sampling) | Experiments 2 and 4 |
| Text run boundaries and styles | Figma styled segments | AE `CharacterRange` read-back | Experiment 3 |

**Important limit:** Task 1's read-back proves AE *stored* the numbers we set. It does not prove the pixels land correctly. That is what section 2 is for.

Hypothesis (unvalidated): position/size error at or below 0.01 px for axis-aligned shapes. Task 1 uses 0.01 px as a warning tolerance only.

## 2. Visual fidelity ("does it look the same?")

Compares **rendered pixels** from Figma and from After Effects.

* Reference: `reference.png` (Figma export of the frame at 1x, shipped in every transfer) and per-node PNGs.
* Candidate: the AE composition rendered at 100%. The method is itself an open question: `CompItem.saveFrameToPng` (the self-test reports whether AE 2027 has it) versus `aerender`. `AfterFX.exe -r script.jsx` is known to work; `-noui` is reported as unreliable, so the harness runs AE with its UI.
* Metrics to evaluate (not yet chosen): fraction of pixels whose any channel differs by more than a tolerance, excluding a 1 px anti-aliasing band at edges; optionally a perceptual metric.
* Tooling decision deferred (a pixel-diff library is a dependency; add one only when Experiment 2 needs it).
* Task 1 has **no automated visual measurement**. Its visual check is manual: the Figma-rendered PNG layer sits on top of the native shape, so misplacement is visible when toggling the layer.

Hypothesis (unvalidated): fewer than 0.1% of pixels differ by more than 8/255 for flat shapes.

## 3. Performance ("how long, how much?")

Measured per stage so a regression can be located.

| Stage | Where measured | Task 1 |
|---|---|---|
| Export of assets in Figma | plugin | not instrumented |
| Upload (per file, MB/s) | plugin and companion | companion logs events; no timing yet |
| Verify and commit | companion | not instrumented |
| Notify to build start | panel | not instrumented |
| Build in After Effects | builder | `report.json` field `durationMs` |
| End to end (click to built) | plugin polling | not instrumented |
| JSON parse in ExtendScript | self-test | `selfTest().jsonPerf` (about 4 MB synthetic document) |

Method when we measure: record machine spec, AE version and whether the run is cold or warm; at least 10 runs; report median and worst case; keep raw numbers in `test-corpus/results/`. Targets are set **after** a baseline exists, from data.

## 4. Hypotheses carried over from the proposal (all unproven)

| Hypothesis | Where it came from | Resolved by |
|---|---|---|
| About 100 MB transfers are practical | design guess | Experiment 1 |
| Click to comp in 3 s or less for a trivial frame | design guess | Task 1 checklist (record actual) |
| 500 nodes build in 10 s or less | design guess | Experiment 2 |
| JSON parse in ExtendScript is acceptable at several MB | unknown | Task 1 self-test |
| Text baseline within 0.5 px | design guess | Experiment 3 |
| Gradient colour within 2/255 | design guess | Experiment 4 |

## 5. Corpus

`test-corpus/` (created in Experiment 2) will hold a Figma file link, the expected behaviour, reference PNGs and recorded results, so later changes can be compared against earlier measurements.
