import { IR_MAJOR } from "../../ir/src/index.ts";
import type { ManifestFile } from "./transfer.ts";
import { isArray } from "./lib/util.ts";

type Obj = { [k: string]: unknown };

function isObj(v: unknown): v is Obj {
  return v !== null && typeof v === "object" && !isArray(v);
}
function num(v: unknown): v is number {
  return typeof v === "number" && isFinite(v);
}

const MAX_NODES = 5000;

/** Returns a list of problems; empty means valid. */
export function validateIr(ir: unknown, files: ManifestFile[]): string[] {
  const errs: string[] = [];
  if (!isObj(ir)) return ["IR is not an object"];
  const v = ir["irVersion"];
  if (!isObj(v) || v["major"] !== IR_MAJOR) errs.push("Unsupported irVersion (builder speaks major " + IR_MAJOR + ")");
  const frame = ir["frame"];
  if (!isObj(frame) || !num(frame["width"]) || !num(frame["height"]) || (frame["width"] as number) <= 0 || (frame["height"] as number) <= 0) {
    errs.push("frame must have positive width and height");
  }
  const nodes = ir["nodes"];
  if (!isArray(nodes)) return errs.concat(["nodes must be an array"]);
  if (nodes.length > MAX_NODES) return errs.concat(["too many nodes"]);

  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    const where = "nodes[" + i + "]";
    if (!isObj(n)) {
      errs.push(where + " is not an object");
      continue;
    }
    if (n["type"] !== "RECTANGLE") errs.push(where + ": unsupported type " + String(n["type"]));
    if (typeof n["id"] !== "string" || typeof n["name"] !== "string") errs.push(where + ": id and name must be strings");
    if (!num(n["x"]) || !num(n["y"]) || !num(n["width"]) || !num(n["height"]) || (n["width"] as number) <= 0 || (n["height"] as number) <= 0) {
      errs.push(where + ": invalid geometry");
    }
    if (!num(n["rotation"])) errs.push(where + ": invalid rotation");
    if (!num(n["opacity"]) || (n["opacity"] as number) < 0 || (n["opacity"] as number) > 1) errs.push(where + ": opacity must be 0..1");
    const fill = n["fill"];
    if (fill !== null) {
      if (!isObj(fill) || !num(fill["r"]) || !num(fill["g"]) || !num(fill["b"]) || !num(fill["a"])) errs.push(where + ": invalid fill");
    }
    const asset = n["asset"];
    if (asset !== undefined) {
      if (!isObj(asset) || typeof asset["fileId"] !== "string" || !num(asset["x"]) || !num(asset["y"]) || !num(asset["width"]) || !num(asset["height"])) {
        errs.push(where + ": invalid asset reference");
      } else {
        let found = false;
        for (let k = 0; k < files.length; k++) if (files[k]!.id === asset["fileId"] && files[k]!.mime === "image/png") found = true;
        if (!found) errs.push(where + ": asset file not in manifest or not a PNG");
      }
    }
  }
  return errs;
}
