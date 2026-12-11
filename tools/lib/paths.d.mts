import type path from "node:path";
export type PathApi = typeof path.posix;
export function pathApi(windows?: boolean): PathApi;
export function moduleDir(metaUrl: string, options?: { windows?: boolean }): string;
export function repoRoot(): string;
export function repoPath(...segments: string[]): string;
export function assertPlausiblePath(p: string, api?: PathApi): void;
export function resolveOutputPath(p: string, base?: string, api?: PathApi): string;
