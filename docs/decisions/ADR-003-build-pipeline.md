# ADR-003: Replaceable build pipeline; Bolt CEP evaluated, not adopted for Task 1

**Status:** accepted.

## The build contract (what must stay stable)

`tools/build.mjs` turns sources into a fixed layout:

```
dist/cep/{CSXS/manifest.xml, panel.html, js/panel.js, host/index.jsx}
dist/companion/main.mjs
dist/figma-plugin/{manifest.json, code.js, ui.html}
```

Anything that produces the same `dist/cep` tree is a valid pipeline. Source packages do not import build-tool APIs.

## TypeScript to ExtendScript: what was measured

ExtendScript is ES3-based. Tested in this repository:

| Attempt | Result |
|---|---|
| esbuild with `target: es5` | **Rejects** `const`, `let`, classes, destructuring and `for-of` ("not supported yet"). It cannot lower modern syntax. |
| TypeScript 7.0.2 `target: ES5` | **Removed** (error TS5108). |
| TypeScript 5.9 `target: ES5` | Works. Lowers `const`/`let`, arrows, template literals (to `String.concat`) and destructuring. |

Pipeline: `tsc` (pinned to **5.9**, which still has the ES5 target) lowers to ES5, `esbuild` bundles and re-validates ES5, then `tools/lib/es3-gate.mjs` parses the bundle as **ES3** (acorn, reserved words rejected as property names) and rejects calls to ES5+ built-ins and use of `JSON`, `Promise`, `Map` and so on (`typeof` probes allowed).

Further checks: the builder tests run the real bundle in a `node:vm` context from which ES5 built-ins have been **deleted**, with a canary test proving that deletion works; `FigmaToAE.selfTest()` reports which built-ins the real engine has.

**Fragility, stated plainly:** pinning TypeScript 5.9 blocks upgrading past it for the builder. Exit options if that becomes painful: write the builder in an ES5 dialect (`var`, no classes) which esbuild alone validates, or add a downlevel compiler (Babel or SWC).

## Bolt CEP: evaluation

Evaluated from its GitHub README and npm listing only; **not installed or run**.

| Criterion | Finding |
|---|---|
| License | MIT (no attribution burden for a personal tool) |
| Maintenance | Active: about 276 commits, 510 stars, 12 open issues at the time read; recent npm releases |
| What it gives | Vite + TypeScript + Sass CEP scaffolding; ExtendScript compiled from ES6 to a single ES3 file with JSON2; symlink install; Windows and macOS; Node 18+ |
| Fit problems | A React, Vue or Svelte frontend is required; its templates are organised around enabling Node in the panel (conflicts with ADR-002); heavy dependency tree (Vite, framework, Sass, signing and jsxbin tooling) for a panel with four labels and two buttons; updating a project means manually merging template changes |
| Our needs it does not cover | Our ES3 gate, the stripped-built-ins test sandbox, a no-Node panel |

**Decision.** Do not adopt Bolt for Task 1. A 100-line `tools/build.mjs` plus the gate meets the need with zero extra dependencies, and the contract above keeps Bolt available as a drop-in later (for example for ZXP signing, hot reload, or if our pipeline becomes a maintenance burden). This reverses the earlier proposal's lean toward Bolt; the reasons are the framework requirement and the Node default.

## Dependencies introduced

Runtime: `ws`. Development: `typescript@~5.9`, `esbuild`, `acorn`, `@types/node`, `@types/ws`, `@figma/plugin-typings`. Tests use Node's built-in runner (Node 22.18+ strips TypeScript types itself).
