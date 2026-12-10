// Environment probe. Answers "what does THIS After Effects actually provide?" with facts instead of
// assumptions. Run from the CEP panel or via tools/ae-run/run-selftest.jsx.
import { fileExists, readText, removeFile, writeTextAtomic } from "./lib/fs.ts";
import { parseJson, stringifyJson } from "./lib/json.ts";
import { errorMessage, now } from "./lib/util.ts";
import { BUILDER_VERSION } from "./build.ts";

function probe(fn: () => unknown): unknown {
  try {
    return fn();
  } catch (e) {
    return "error: " + errorMessage(e);
  }
}

export function selfTest(): string {
  const out: { [k: string]: unknown } = { builderVersion: BUILDER_VERSION };

  out["ae"] = probe(() => ({ version: app.version, buildName: app.buildName, buildNumber: app.buildNumber, project: app.project ? "present" : "missing" }));
  out["extendScript"] = probe(() => ({ version: $.version, os: $.os, engine: $.engineName }));

  // Which ES5 built-ins does this ExtendScript engine have? (The bundle must work without any of them.)
  out["builtins"] = probe(() => ({
    JSON: typeof JSON,
    "Object.keys": typeof Object.keys,
    "Array.isArray": typeof Array.isArray,
    "Array.prototype.map": typeof Array.prototype.map,
    "Array.prototype.forEach": typeof Array.prototype.forEach,
    "Array.prototype.indexOf": typeof Array.prototype.indexOf,
    "Array.prototype.filter": typeof Array.prototype.filter,
    "String.prototype.trim": typeof String.prototype.trim,
    "Date.now": typeof Date.now,
    "Function.prototype.bind": typeof Function.prototype.bind,
  }));

  // Authoritative check for "Allow Scripts to Write Files and Access Network": try it.
  out["fileWrite"] = probe(() => {
    const p = Folder.temp.fsName.split("\\").join("/") + "/figma-to-ae-selftest.tmp";
    writeTextAtomic(p, "x\u00e9\u4e2d");
    const back = readText(p);
    const ok = back === "x\u00e9\u4e2d";
    removeFile(p);
    return { ok, utf8RoundTrip: ok, tempFolder: p, leftover: fileExists(p) };
  });
  out["scriptingPref"] = probe(() => app.preferences.getPrefAsLong("Main Pref Section", "Pref_SCRIPTING_FILE_NETWORK_SECURITY"));

  // API surface the roadmap depends on (presence only; behaviour is tested in the experiments).
  out["apiSurface"] = probe(() => ({
    saveFrameToPng: typeof CompItem.prototype.saveFrameToPng,
    applyPreset: typeof Layer.prototype.applyPreset,
    textDocument: typeof TextDocument,
    appFonts: typeof app.fonts,
  }));

  // JSON speed on a synthetic document (~4 MB). Informs the IR chunking decision (Experiment 2).
  out["jsonPerf"] = probe(() => {
    const arr: unknown[] = [];
    for (let i = 0; i < 20000; i++) arr.push({ id: "node-" + i, name: "Layer " + i, x: i * 1.25, y: i * 0.5, w: 100.5, h: 40, path: [[0, 0], [10.5, 20.25], [30, 40]], visible: true });
    const t0 = now();
    const text = stringifyJson({ nodes: arr });
    const t1 = now();
    const parsed = parseJson(text) as { nodes: unknown[] };
    const t2 = now();
    return { bytes: text.length, stringifyMs: t1 - t0, parseMs: t2 - t1, roundTripOk: parsed.nodes.length === 20000 };
  });

  return stringifyJson(out, "  ");
}
