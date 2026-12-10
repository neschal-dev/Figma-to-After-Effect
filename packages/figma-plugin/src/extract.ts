import { IR_MAJOR, IR_MINOR, type IrColor, type IrDocument, type IrRectangle } from "../../ir/src/index.ts";

/** Plain-data view of the Figma properties we read, so extraction is a pure, testable function. */
export interface PaintLike {
  type: string;
  visible?: boolean;
  opacity?: number;
  color?: { r: number; g: number; b: number };
}

export interface RectLike {
  id: string;
  name: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  opacity: number;
  visible: boolean;
  blendMode: string;
  fills: readonly PaintLike[] | "mixed";
  strokes: readonly PaintLike[];
  effects: readonly { visible?: boolean; type: string }[];
  /** 0 when square; "mixed" when corners differ. */
  cornerRadius: number | "mixed";
}

export interface FrameLike {
  id: string;
  name: string;
  type: string;
  width: number;
  height: number;
}

export type Selection = { ok: true; rect: RectLike; frame: FrameLike } | { ok: false; message: string };

/** Task 1 supports exactly one RECTANGLE that is a direct child of a FRAME. */
export function checkSelection(selection: readonly { type: string }[], parentOf: (n: unknown) => FrameLike | null, toRect: (n: unknown) => RectLike): Selection {
  if (selection.length === 0) return { ok: false, message: "Select one rectangle inside a frame." };
  if (selection.length > 1) return { ok: false, message: "Task 1 sends one rectangle at a time. Select a single rectangle." };
  const node = selection[0]!;
  if (node.type !== "RECTANGLE") return { ok: false, message: `Selected a ${node.type}; Task 1 supports RECTANGLE only.` };
  const frame = parentOf(node);
  if (!frame || frame.type !== "FRAME") return { ok: false, message: "The rectangle must be a direct child of a frame." };
  return { ok: true, rect: toRect(node), frame };
}

function firstSolid(fills: RectLike["fills"]): IrColor | null {
  if (fills === "mixed") return null;
  for (let i = fills.length - 1; i >= 0; i--) {
    // Figma lists paints bottom-to-top; the visible top paint is last. Task 1 uses the top visible solid paint.
    const p = fills[i]!;
    if (p.visible !== false && p.type === "SOLID" && p.color) return { r: p.color.r, g: p.color.g, b: p.color.b, a: p.opacity ?? 1 };
    if (p.visible !== false) return null; // a visible non-solid paint is on top: do not pretend a lower solid is what shows
  }
  return null;
}

/** Everything Figma has on this node that the Task 1 IR cannot represent. Explicit, never silent. */
export function listUnsupported(rect: RectLike): string[] {
  const out: string[] = [];
  if (rect.fills === "mixed") out.push("fills:mixed");
  else {
    for (const p of rect.fills) if (p.visible !== false && p.type !== "SOLID") out.push(`fill:${p.type}`);
    const visibleSolids = rect.fills.filter((p) => p.visible !== false && p.type === "SOLID").length;
    if (visibleSolids > 1) out.push("fills:multiple");
  }
  if (rect.strokes.some((s) => s.visible !== false)) out.push("strokes");
  if (rect.effects.some((e) => e.visible !== false)) out.push("effects");
  if (rect.cornerRadius !== 0) out.push(rect.cornerRadius === "mixed" ? "cornerRadius:mixed" : "cornerRadius");
  if (rect.blendMode !== "NORMAL" && rect.blendMode !== "PASS_THROUGH") out.push(`blendMode:${rect.blendMode}`);
  if (!rect.visible) out.push("hidden");
  return out;
}

export function buildIr(frame: FrameLike, rect: RectLike, asset: { fileId: string; width: number; height: number } | null): IrDocument {
  const node: IrRectangle = {
    id: rect.id,
    name: rect.name,
    type: "RECTANGLE",
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height,
    rotation: rect.rotation,
    opacity: rect.opacity,
    fill: firstSolid(rect.fills),
  };
  const unsupported = listUnsupported(rect);
  if (unsupported.length > 0) node.unsupported = unsupported;
  if (asset) node.asset = { fileId: asset.fileId, x: rect.x, y: rect.y, width: asset.width, height: asset.height };
  return {
    irVersion: { major: IR_MAJOR, minor: IR_MINOR },
    frame: { nodeId: frame.id, name: frame.name, width: frame.width, height: frame.height },
    nodes: [node],
  };
}
