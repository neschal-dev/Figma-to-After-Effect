import { round } from "../lib/util.ts";

export const COMP_DURATION_SECONDS = 5;
export const COMP_FRAME_RATE = 30;

export function sanitizeName(name: string): string {
  const clean = name.replace(/[\u0000-\u001f]/g, " ");
  return clean.length > 200 ? clean.substring(0, 200) : clean;
}

/** AE composition sizes are whole pixels. Returns the comp and whether the size had to be rounded. */
export function createComp(name: string, width: number, height: number): { comp: any; rounded: boolean } {
  const w = Math.round(width);
  const h = Math.round(height);
  const comp = app.project.items.addComp(sanitizeName(name), w, h, 1, COMP_DURATION_SECONDS, COMP_FRAME_RATE);
  return { comp, rounded: round(width, 6) !== w || round(height, 6) !== h };
}
