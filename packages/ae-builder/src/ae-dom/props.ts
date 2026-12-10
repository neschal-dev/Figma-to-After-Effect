// The only helpers that dereference After Effects property trees. Match names (not UI names) are used
// so results do not depend on the UI language.
import { codedError } from "../lib/util.ts";

export function prop(group: any, matchName: string): any {
  const p = group.property(matchName);
  if (!p) throw codedError("E_AE_API", "Missing After Effects property: " + matchName);
  return p;
}

export function setValue(group: any, matchName: string, value: unknown): void {
  prop(group, matchName).setValue(value);
}

export function getValue(group: any, matchName: string): any {
  return prop(group, matchName).value;
}
