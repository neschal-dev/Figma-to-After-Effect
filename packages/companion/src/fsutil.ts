import { promises as fsp } from "node:fs";
import { dirname } from "node:path";

const RETRYABLE = new Set(["EPERM", "EACCES", "EBUSY"]);

/**
 * rename() with bounded retry on Windows. Antivirus scanners and the search indexer can briefly hold
 * newly written files, making rename fail with EPERM/EACCES/EBUSY. We retry only on win32 and only for
 * those codes (about 3 s in total), then surface the original error.
 */
export async function renameWithRetry(from: string, to: string, platform: string = process.platform): Promise<void> {
  const maxRetries = platform === "win32" ? 10 : 0;
  let delay = 25;
  for (let attempt = 0; ; attempt++) {
    try {
      await fsp.rename(from, to);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? "";
      if (attempt >= maxRetries || !RETRYABLE.has(code)) throw err;
      await new Promise((r) => setTimeout(r, delay));
      delay = Math.min(delay * 2, 500);
    }
  }
}

/** Write a file so that readers see either the old content or the new content, never a partial file. */
export async function writeFileAtomic(path: string, data: string | Uint8Array): Promise<void> {
  const tmp = `${path}.${process.pid}.${Date.now().toString(36)}.tmp`;
  await fsp.mkdir(dirname(path), { recursive: true });
  const handle = await fsp.open(tmp, "wx");
  try {
    await handle.writeFile(data);
    await handle.sync();
  } catch (err) {
    await handle.close().catch(() => {});
    await fsp.rm(tmp, { force: true });
    throw err;
  }
  await handle.close();
  try {
    await renameWithRetry(tmp, path);
  } catch (err) {
    await fsp.rm(tmp, { force: true });
    throw err;
  }
}

export async function exists(path: string): Promise<boolean> {
  try {
    await fsp.access(path);
    return true;
  } catch {
    return false;
  }
}
