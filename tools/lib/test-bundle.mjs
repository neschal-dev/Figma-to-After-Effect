// Shared by the test suites that run the ES3 bundle. One place decides where test bundles go:
//   <repo>/.build/test-bundle/run-XXXXXX/index.jsx   (unique per call, so parallel test processes never collide)
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { bundleAeBuilder } from "./bundle-ae-builder.mjs";
import { repoPath } from "./paths.mjs";

export const TEST_BUNDLE_DIR = repoPath(".build", "test-bundle");

export async function buildTestBundle() {
  mkdirSync(TEST_BUNDLE_DIR, { recursive: true });
  const dir = mkdtempSync(join(TEST_BUNDLE_DIR, "run-"));
  const file = join(dir, "index.jsx");
  await bundleAeBuilder(file);
  return {
    dir,
    file,
    source: readFileSync(file, "utf8"),
    dispose() {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    },
  };
}
