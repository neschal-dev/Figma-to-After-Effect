import type { IrAssetRef } from "../../../ir/src/index.ts";
import { codedError } from "../lib/util.ts";
import { prop, setValue } from "./props.ts";
import { sanitizeName } from "./comp.ts";

export function importFootage(path: string): any {
  const file = new File(path);
  if (!file.exists) throw codedError("E_IO", "Asset not found: " + path);
  return app.project.importFile(new ImportOptions(file));
}

/** Place a footage layer by its top-left corner (the layer anchor defaults to the footage centre). */
export function addFootageLayer(comp: any, item: any, asset: IrAssetRef, name: string): any {
  const layer = comp.layers.add(item);
  layer.name = sanitizeName(name);
  setValue(prop(layer, "ADBE Transform Group"), "ADBE Position", [asset.x + item.width / 2, asset.y + item.height / 2]);
  return layer;
}
