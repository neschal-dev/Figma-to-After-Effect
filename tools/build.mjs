// Build contract (ADR-003). Inputs: TypeScript sources. Output: a fixed dist/ layout:
//   dist/companion/main.mjs                       run with: node dist/companion/main.mjs
//   dist/figma-plugin/{manifest.json,code.js,ui.html}   import manifest.json in Figma Desktop
//   dist/cep/{CSXS/manifest.xml,panel.html,js/panel.js,host/index.jsx}   the CEP extension folder
//   dist/tools/run-selftest.jsx                   run via File > Scripts > Run Script File
// Any replacement pipeline (for example Bolt CEP) is acceptable if it produces the same dist/cep tree.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { bundleAeBuilder } from "./lib/bundle-ae-builder.mjs";
import { es3Gate } from "./lib/es3-gate.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");
const debug = process.argv.includes("--debug");
const r = (...p) => join(root, ...p);
const copy = (from, to) => {
  mkdirSync(dirname(to), { recursive: true });
  cpSync(from, to);
};

rmSync(dist, { recursive: true, force: true });

await build({
  entryPoints: [r("packages/companion/src/main.ts")],
  bundle: true, platform: "node", format: "esm", target: "node22", outfile: join(dist, "companion/main.mjs"),
  external: ["ws"], logLevel: "warning",
});

await build({
  entryPoints: [r("packages/figma-plugin/src/main.ts")],
  bundle: true, format: "iife", target: "es2019", outfile: join(dist, "figma-plugin/code.js"), logLevel: "warning",
});
copy(r("packages/figma-plugin/manifest.json"), join(dist, "figma-plugin/manifest.json"));
copy(r("packages/figma-plugin/src/ui.html"), join(dist, "figma-plugin/ui.html"));

await bundleAeBuilder(join(dist, "cep/host/index.jsx"));
await build({
  entryPoints: [r("hosts/ae-cep/src/panel.ts")],
  bundle: true, format: "iife", target: "es2018", outfile: join(dist, "cep/js/panel.js"), logLevel: "warning",
});
copy(r("hosts/ae-cep/src/panel.html"), join(dist, "cep/panel.html"));
copy(r("hosts/ae-cep/CSXS/manifest.xml"), join(dist, "cep/CSXS/manifest.xml"));

const selftest = r("tools/ae-run/run-selftest.jsx");
const problems = es3Gate(readFileSync(selftest, "utf8"), "run-selftest.jsx");
if (problems.length) throw new Error("run-selftest.jsx failed the ES3 gate: " + JSON.stringify(problems));
copy(selftest, join(dist, "tools/run-selftest.jsx"));

if (debug) {
  writeFileSync(
    join(dist, "cep/.debug"),
    `<?xml version="1.0" encoding="UTF-8"?>\n<ExtensionList>\n  <Extension Id="com.figmatoae.dev.panel">\n    <HostList>\n      <Host Name="AEFT" Port="8099"/>\n    </HostList>\n  </Extension>\n</ExtensionList>\n`,
  );
}

for (const f of ["companion/main.mjs", "figma-plugin/code.js", "figma-plugin/ui.html", "figma-plugin/manifest.json", "cep/host/index.jsx", "cep/js/panel.js", "cep/panel.html", "cep/CSXS/manifest.xml", "tools/run-selftest.jsx"]) {
  if (!existsSync(join(dist, f))) throw new Error(`missing build output: ${f}`);
}
console.log(`Build complete${debug ? " (with CEP .debug file)" : ""}: ${dist}`);
