// Typecheck every package with its own environment (lib/types differ per runtime).
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tsc = join(root, "node_modules", "typescript", "bin", "tsc");
const projects = [
  "packages/transfer-protocol/tsconfig.json",
  "packages/transfer-protocol/tsconfig.test.json",
  "packages/companion/tsconfig.json",
  "packages/figma-plugin/tsconfig.json",
  "packages/figma-plugin/tsconfig.test.json",
  "packages/ae-builder/tsconfig.json", // ES5 emit config; emits to .build/ (also validates ES5 typing)
  "packages/ae-builder/tsconfig.test.json",
  "hosts/ae-cep/tsconfig.json",
  "hosts/ae-cep/tsconfig.test.json",
  "tools/tsconfig.json",
];
let failed = 0;
for (const p of projects) {
  try {
    execFileSync(process.execPath, [tsc, "-p", join(root, p), ...(p.includes("ae-builder/tsconfig.json") ? [] : ["--noEmit"])], { stdio: "pipe", encoding: "utf8" });
    console.log(`ok    ${p}`);
  } catch (e) {
    failed++;
    console.log(`FAIL  ${p}\n${e.stdout ?? ""}${e.stderr ?? ""}`);
  }
}
process.exit(failed ? 1 : 0);
