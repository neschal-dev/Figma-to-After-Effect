// ES3-safe helpers. ExtendScript is ES3-based, so ES5 built-ins (Object.keys, Array.prototype.map,
// indexOf, forEach, JSON, ...) must not be relied upon; tools/es3-gate.mjs enforces this on the bundle.

export function now(): number {
  return new Date().getTime();
}

export function hasOwn(o: object, k: string): boolean {
  return Object.prototype.hasOwnProperty.call(o, k);
}

export function isArray(v: unknown): v is unknown[] {
  return Object.prototype.toString.call(v) === "[object Array]";
}

export function keysOf(o: object): string[] {
  const out: string[] = [];
  for (const k in o) if (hasOwn(o, k)) out.push(k);
  return out;
}

export function startsWith(s: string, prefix: string): boolean {
  return s.substring(0, prefix.length) === prefix;
}

export function round(n: number, decimals: number): number {
  const f = Math.pow(10, decimals);
  return Math.round(n * f) / f;
}

export function errorMessage(e: unknown): string {
  if (e && typeof e === "object" && "message" in e) return String((e as { message: unknown }).message);
  return String(e);
}

export interface CodedError extends Error {
  code: string;
}

export function codedError(code: string, message: string): CodedError {
  const e = new Error(message) as CodedError;
  e.code = code;
  return e;
}

export function errorCode(e: unknown): string {
  if (e && typeof e === "object" && "code" in e) return String((e as { code: unknown }).code);
  return "E_BUILD";
}
