// Bounded reads of project files (ADR 0013 rule 3): a fixed buffer, never the whole file, never a link.
// The caller has already resolved the path with resolveInRoot; the lstat here refuses links once more.
import fs from "node:fs";

async function readUpTo(handle: fs.promises.FileHandle, max: number): Promise<Buffer> {
  const buf = Buffer.alloc(max);
  let total = 0;
  while (total < max) {
    const { bytesRead } = await handle.read(buf, total, max - total, total);
    if (bytesRead === 0) break;
    total += bytesRead;
  }
  return buf.subarray(0, total);
}

/** At most `max` bytes from the start of a regular file as text; null for anything else or on any error. */
export async function readHead(abs: string, max: number): Promise<string | null> {
  try {
    if (!(await fs.promises.lstat(abs)).isFile()) return null;
    const handle = await fs.promises.open(abs, "r");
    try {
      if (!(await handle.stat()).isFile()) return null;
      return (await readUpTo(handle, max)).toString("utf8");
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

/** The parsed JSON of a regular file smaller than `max` bytes; null for a larger file, a non-file or bad JSON. */
export async function readSmallJson(abs: string, max: number): Promise<unknown | null> {
  try {
    const before = await fs.promises.lstat(abs);
    if (!before.isFile() || before.size >= max) return null;
    const handle = await fs.promises.open(abs, "r");
    try {
      const st = await handle.stat();
      if (!st.isFile() || st.size >= max) return null;
      // A file that grew after the check fills the whole buffer and is refused, not truncated.
      const bytes = await readUpTo(handle, max);
      if (bytes.length >= max) return null;
      return JSON.parse(bytes.toString("utf8")) as unknown;
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}
