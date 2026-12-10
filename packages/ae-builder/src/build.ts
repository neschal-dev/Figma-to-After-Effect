import { REPORT_FILE } from "../../transfer-protocol/src/constants.ts";
import type { IrRectangle } from "../../ir/src/index.ts";
import { createComp } from "./ae-dom/comp.ts";
import { addFootageLayer, importFootage } from "./ae-dom/footage.ts";
import { addRectangleLayer, readRectangle } from "./ae-dom/shape.ts";
import { writeTextAtomic } from "./lib/fs.ts";
import { stringifyJson } from "./lib/json.ts";
import { codedError, errorCode, errorMessage, now, round } from "./lib/util.ts";
import { loadTransfer, type LoadedTransfer } from "./transfer.ts";

export const BUILDER_VERSION = "0.1.0";
/** Max acceptable difference between requested and read-back geometry, in pixels. A tolerance, not a measured result. */
const GEOMETRY_TOLERANCE_PX = 0.01;

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface NodeReport {
  id: string;
  name: string;
  strategy: string;
  layers: string[];
  expected: Box;
  actual: Box | null;
  maxAbsError: number | null;
  warnings: string[];
}

interface BuildReport {
  reportVersion: number;
  transferId: string;
  ok: boolean;
  builderVersion: string;
  ae: { version: string; build: string };
  durationMs: number;
  comp: { name: string; width: number; height: number } | null;
  nodes: NodeReport[];
  warnings: string[];
  errors: Array<{ code: string; message: string }>;
}

function maxAbsDiff(a: Box, b: Box): number {
  return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y), Math.abs(a.width - b.width), Math.abs(a.height - b.height));
}

function buildNode(comp: any, t: LoadedTransfer, node: IrRectangle, report: BuildReport): void {
  const nr: NodeReport = {
    id: node.id,
    name: node.name,
    strategy: "native",
    layers: [],
    expected: { x: node.x, y: node.y, width: node.width, height: node.height },
    actual: null,
    maxAbsError: null,
    warnings: [],
  };
  report.nodes.push(nr);

  if (node.rotation !== 0) nr.warnings.push("rotation " + node.rotation + " not applied (not supported in Task 1)");
  if (node.unsupported) for (let i = 0; i < node.unsupported.length; i++) nr.warnings.push("unsupported in Figma source: " + node.unsupported[i]);
  if (node.fill === null) nr.warnings.push("no supported solid fill; shape created without a fill");

  const shape = addRectangleLayer(comp, node);
  nr.layers.push(shape.name);
  nr.actual = readRectangle(shape);
  nr.maxAbsError = round(maxAbsDiff(nr.expected, nr.actual), 6);
  if (nr.maxAbsError > GEOMETRY_TOLERANCE_PX) nr.warnings.push("read-back geometry differs from requested by " + nr.maxAbsError + " px");

  if (node.asset) {
    let fileEntry: { path: string } | null = null;
    for (let i = 0; i < t.files.length; i++) if (t.files[i]!.id === node.asset.fileId) fileEntry = t.files[i]!;
    const item = importFootage(t.dir + "/" + fileEntry!.path);
    const layer = addFootageLayer(comp, item, node.asset, node.name + " (Figma render)");
    nr.layers.push(layer.name);
    nr.strategy = "native+raster-asset";
    if (Math.abs(item.width - node.asset.width) > 1 || Math.abs(item.height - node.asset.height) > 1) {
      nr.warnings.push("asset is " + item.width + "x" + item.height + " px but IR expected " + node.asset.width + "x" + node.asset.height);
    }
  }
  for (let i = 0; i < nr.warnings.length; i++) report.warnings.push(node.name + ": " + nr.warnings[i]);
}

/**
 * Entry point called from the CEP panel. Never throws: always returns a JSON summary string, and writes
 * report.json next to the transfer when possible.
 */
export function buildTransfer(dir: string): string {
  const started = now();
  const report: BuildReport = {
    reportVersion: 1,
    transferId: "",
    ok: false,
    builderVersion: BUILDER_VERSION,
    ae: { version: String(app.version), build: String(app.buildName) },
    durationMs: 0,
    comp: null,
    nodes: [],
    warnings: [],
    errors: [],
  };
  let undoOpen = false;
  try {
    const t = loadTransfer(dir);
    report.transferId = t.transferId;
    app.beginUndoGroup("Figma to AE: " + t.frame.name);
    undoOpen = true;
    const { comp, rounded } = createComp(t.frame.name, t.ir.frame.width, t.ir.frame.height);
    report.comp = { name: comp.name, width: comp.width, height: comp.height };
    if (rounded) report.warnings.push("frame size is fractional; composition size was rounded to whole pixels");
    for (let i = 0; i < t.ir.nodes.length; i++) buildNode(comp, t, t.ir.nodes[i]!, report);
    report.ok = true;
  } catch (e) {
    report.ok = false;
    report.errors.push({ code: errorCode(e), message: errorMessage(e) });
  } finally {
    if (undoOpen) app.endUndoGroup();
  }
  report.durationMs = now() - started;

  try {
    if (report.transferId !== "") writeTextAtomic(dir + "/" + REPORT_FILE, stringifyJson(report, "  "));
  } catch (e) {
    report.warnings.push("could not write report.json: " + errorMessage(e));
  }
  const summary: { [k: string]: unknown } = {
    ok: report.ok,
    transferId: report.transferId,
    warnings: report.warnings.length,
    errors: report.errors.length,
    durationMs: report.durationMs,
  };
  if (report.errors.length > 0) {
    summary["code"] = report.errors[0]!.code;
    summary["message"] = report.errors[0]!.message;
  }
  return stringifyJson(summary);
}

export { codedError };
