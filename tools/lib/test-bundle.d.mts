export const TEST_BUNDLE_DIR: string;
export function buildTestBundle(): Promise<{ dir: string; file: string; source: string; dispose(): void }>;
