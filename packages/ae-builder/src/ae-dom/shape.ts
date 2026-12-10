import type { IrRectangle } from "../../../ir/src/index.ts";
import { getValue, prop, setValue } from "./props.ts";
import { sanitizeName } from "./comp.ts";

/**
 * Coordinate mapping (Task 1, axis-aligned rectangles):
 *   Figma frame space and AE composition space are both origin-top-left, +y down, in pixels.
 *   The rectangle path is centred on the layer origin (rect position [0,0]) and the layer is positioned at
 *   the rectangle's centre: (x + width/2, y + height/2). Rotation is not applied in Task 1.
 */
export function addRectangleLayer(comp: any, node: IrRectangle): any {
  const layer = comp.layers.addShape();
  layer.name = sanitizeName(node.name);
  const group = prop(layer, "ADBE Root Vectors Group").addProperty("ADBE Vector Group");
  const contents = prop(group, "ADBE Vectors Group");
  const rect = contents.addProperty("ADBE Vector Shape - Rect");
  setValue(rect, "ADBE Vector Rect Size", [node.width, node.height]);
  setValue(rect, "ADBE Vector Rect Position", [0, 0]);
  setValue(rect, "ADBE Vector Rect Roundness", 0);
  if (node.fill) {
    const fill = contents.addProperty("ADBE Vector Graphic - Fill");
    setValue(fill, "ADBE Vector Fill Color", [node.fill.r, node.fill.g, node.fill.b, 1]);
    setValue(fill, "ADBE Vector Fill Opacity", node.fill.a * 100);
  }
  const tr = prop(layer, "ADBE Transform Group");
  setValue(tr, "ADBE Anchor Point", [0, 0]);
  setValue(tr, "ADBE Position", [node.x + node.width / 2, node.y + node.height / 2]);
  setValue(tr, "ADBE Opacity", node.opacity * 100);
  return layer;
}

/** Read the geometry back from After Effects so the report compares real values, not what we meant to set. */
export function readRectangle(layer: any): { x: number; y: number; width: number; height: number } {
  const group = prop(layer, "ADBE Root Vectors Group").property(1);
  const rect = prop(prop(group, "ADBE Vectors Group"), "ADBE Vector Shape - Rect");
  const size = getValue(rect, "ADBE Vector Rect Size");
  const pos = getValue(prop(layer, "ADBE Transform Group"), "ADBE Position");
  return { x: pos[0] - size[0] / 2, y: pos[1] - size[1] / 2, width: size[0], height: size[1] };
}
