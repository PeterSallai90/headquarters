// Atomic file write shared by the settings file (ADR 0007 rule 1) and the registry writer (ADR 0003 addendum for #96):
// temp file in the same folder (`wx`), `sync`, `rename` with retries, the temp file removed on any failure.
// The old file stays intact when anything fails.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const RETRY_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface AtomicOptions {
  /** Tests only: replaces fs.promises.rename. */
  rename?: (from: string, to: string) => Promise<void>;
}

/** Writes `text` (UTF-8, as it is) to `file`, creating its folder when needed. Rejects when the write failed. */
export async function writeFileAtomic(file: string, text: string, opts: AtomicOptions = {}): Promise<void> {
  const rename = opts.rename ?? ((from: string, to: string) => fs.promises.rename(from, to));
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${crypto.randomUUID()}`;
  try {
    const handle = await fs.promises.open(tmp, "wx");
    try {
      await handle.writeFile(text, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(tmp, file);
        return;
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code ?? "";
        if (attempt >= 3 || !RETRY_CODES.has(code)) throw e;
        await sleep(100);
      }
    }
  } catch (e) {
    await fs.promises.unlink(tmp).catch(() => {});
    throw e;
  }
}
