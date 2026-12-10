// Thin wrappers over the ExtendScript File object. Paths use forward slashes.
import { codedError } from "./util.ts";

export function fileExists(path: string): boolean {
  return new File(path).exists === true;
}

export function folderExists(path: string): boolean {
  return new Folder(path).exists === true;
}

/** Size in bytes, or -1 if the file does not exist. */
export function fileSize(path: string): number {
  const f = new File(path);
  return f.exists ? f.length : -1;
}

export function readText(path: string): string {
  const f = new File(path);
  f.encoding = "UTF-8";
  if (!f.open("r")) throw codedError("E_IO", "Cannot open for reading: " + path);
  try {
    return f.read() as string;
  } finally {
    f.close();
  }
}

/** Write to "<name>.part" then rename, so readers never see a half-written file. */
export function writeTextAtomic(path: string, text: string): void {
  const part = new File(path + ".part");
  part.encoding = "UTF-8";
  if (!part.open("w")) throw codedError("E_IO", "Cannot open for writing (is 'Allow Scripts to Write Files' enabled?): " + path);
  try {
    part.write(text);
  } finally {
    part.close();
  }
  const target = new File(path);
  if (target.exists) target.remove();
  const name = path.substring(path.lastIndexOf("/") + 1);
  if (!part.rename(name)) throw codedError("E_IO", "Cannot rename into place: " + path);
}

export function removeFile(path: string): boolean {
  const f = new File(path);
  return f.exists ? f.remove() : true;
}
