# ADR-001: CEP for version 1

**Status:** accepted (user decision, reconfirmed against research).

**Context.** Target: Windows, After Effects 2027 (27.0) from a standalone installer, no Creative Cloud Desktop.

**Evidence.**
* AE 2027 is 27.0; Adobe's UXP support for AE is a public **beta** in build 27.1.
* The UXP workflow requires the beta build and UXP Developer Tool through Creative Cloud Desktop, which this machine does not have.
* One developer reports AE 27.0 does not load UXP panels at all.
* Adobe's timeline: CEP is disabled by default in December 2028 and removed from new AE versions from December 2029.
* The AE UXP API lists text, shape and layer objects (including `applyPreset`), but its docs are still being expanded during the beta.

**Decision.** CEP panel (CSXS runtime requested at the minimum 11.0) plus an ExtendScript bundle.

**Consequences.** A migration will be needed. Keep it cheap by (a) keeping IR, geometry and strategy in host-agnostic packages, (b) isolating all AE DOM calls in `ae-builder/src/ae-dom`, (c) keeping the panel thin, with no Node.js (ADR-002). No UXP code exists or is planned yet.

**Open questions.** Exact CEP version in AE 2027; whether ExtendScript keeps receiving API additions; AE's UXP manifest network permissions. All in the verification checklist or deferred.
