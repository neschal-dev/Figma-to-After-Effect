/**
 * Intermediate representation (IR), Task-1 subset.
 *
 * Environment-neutral types only. Shared by the Figma plugin (producer) and the After Effects builder
 * (consumer). Coordinates are in the frame's local space: origin at the frame's top-left, +x right,
 * +y down, in Figma pixels. After Effects composition space has the same orientation, so no flip is needed.
 */
export const IR_MAJOR = 1;
export const IR_MINOR = 0;

/** Linear 0..1 RGBA, as Figma reports colors. */
export interface IrColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

/** A pre-rendered PNG of the node, placed by its top-left corner. */
export interface IrAssetRef {
  fileId: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface IrRectangle {
  id: string;
  name: string;
  type: "RECTANGLE";
  x: number;
  y: number;
  width: number;
  height: number;
  /** Degrees, Figma convention. Task 1 does NOT apply rotation; non-zero values produce a warning. */
  rotation: number;
  /** 0..1 */
  opacity: number;
  /** First visible solid fill, or null when the node has none (or only unsupported fills). */
  fill: IrColor | null;
  asset?: IrAssetRef;
  /** Properties present in Figma that this IR version cannot represent. Always explicit, never silent. */
  unsupported?: string[];
}

export interface IrDocument {
  irVersion: { major: number; minor: number };
  frame: { nodeId: string; name: string; width: number; height: number };
  /** Back-to-front order: index 0 is the bottom-most layer (Figma's children order). */
  nodes: IrRectangle[];
}
