// Writes the ticked files of a reviewed restore into the project (ADR 0008, D15). Each file is made in its own
// try block: a failure of one file never stops the others. Every file is written to a temp file beside its
// target and renamed over it, so the target is either the old file or the complete new one. All file system
// calls go through `RestoreFs`, so tests can make a write or a rename fail.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { RestoreFailure } from "../../shared/api.ts";
import { resolveLinkFree } from "../backup/scan.ts";

export interface RestoreStats {
  size: number;
  mtimeMs: number;
  isFile(): boolean;
  isDirectory(): boolean;
  isSymbolicLink(): boolean;
}
export interface RestoreHandle {
  read(buffer: Uint8Array, offset: number, length: number, position: number | null): Promise<{ bytesRead: number }>;
  write(buffer: Uint8Array, offset: number, length: number): Promise<{ bytesWritten: number }>;
  sync(): Promise<void>;
  close(): Promise<void>;
}
export interface RestoreFs {
  lstat(p: string): Promise<RestoreStats>;
  /** "r" reads a backup file; "wx" creates a new temp file and fails when it exists. */
  open(p: string, flags: "r" | "wx"): Promise<RestoreHandle>;
  /** One folder, never recursive. */
  mkdir(p: string): Promise<unknown>;
  rename(from: string, to: string): Promise<void>;
  unlink(p: string): Promise<void>;
  utimes(p: string, atime: Date, mtime: Date): Promise<void>;
}
export const realRestoreFs: RestoreFs = {
  lstat: (p) => fs.promises.lstat(p),
  open: (p, flags) => fs.promises.open(p, flags),
  mkdir: (p) => fs.promises.mkdir(p),
  rename: (from, to) => fs.promises.rename(from, to),
  unlink: (p) => fs.promises.unlink(p),
  utimes: (p, a, m) => fs.promises.utimes(p, a, m),
};

export interface ApplyEntry {
  i: number;
  path: string;
  segs: string[];
  marker: "new" | "overwrite";
  size: number;
  sha256: string;
  mtime: string;
  /** What the review saw of an existing target (marker overwrite). */
  targetSize: number | null;
  targetMtimeMs: number | null;
}
export type FileOutcome = { result: "new" | "overwritten" } | { result: "failed"; reason: RestoreFailure };

export interface ApplyInput {
  realRoot: string;
  /** The real "files" folder of the backup. */
  filesDir: string;
  entries: ApplyEntry[];
  /** Files that git no longer ignores: they fail with "not-ignored" and are not touched. */
  notIgnored: ReadonlySet<string>;
  /** Paths that were behind a link at the git check: they fail with "link" whatever they look like now. */
  linked: ReadonlySet<string>;
  progress: (filesDone: number, bytesDone: number) => void;
}

class Fail extends Error {
  readonly reason: RestoreFailure;
  constructor(reason: RestoreFailure) {
    super(reason);
    this.reason = reason;
  }
}

const RENAME_RETRY = new Set(["EPERM", "EBUSY", "EACCES"]);
const RENAME_DELAYS_MS = [100, 200, 400];
const CHUNK = 64 * 1024;
const codeOf = (e: unknown): string => (e as NodeJS.ErrnoException | undefined)?.code ?? "";
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function failureOf(e: unknown): RestoreFailure {
  if (e instanceof Fail) return e.reason;
  const code = codeOf(e);
  if (code === "EACCES" || code === "EPERM") return "no-permission";
  if (code === "ENOSPC" || code === "EDQUOT" || code === "EFBIG") return "disk-full";
  if (code === "EBUSY") return "locked";
  return "write-failed";
}

/** The target must still be what the review saw (ADR 0008: the checks are repeated right before the write). */
async function checkTarget(e: ApplyEntry, target: string, io: RestoreFs): Promise<void> {
  let st: RestoreStats;
  try {
    st = await io.lstat(target);
  } catch (err) {
    const c = codeOf(err);
    if (c === "ENOENT" || c === "ENOTDIR") {
      if (e.marker === "new") return;
      throw new Fail("changed-since-review");
    }
    throw err;
  }
  if (e.marker === "new") throw new Fail("now-exists");
  if (st.isSymbolicLink()) throw new Fail("link");
  if (!st.isFile() || st.size !== e.targetSize || st.mtimeMs !== e.targetMtimeMs) {
    throw new Fail("changed-since-review");
  }
}

/** Creates the missing parent folders one by one; each new one is checked for links again. */
async function ensureParents(input: ApplyInput, e: ApplyEntry, io: RestoreFs): Promise<void> {
  for (let k = 1; k < e.segs.length; k++) {
    const dirSegs = e.segs.slice(0, k);
    const abs = path.join(input.realRoot, ...dirSegs);
    try {
      const st = await io.lstat(abs);
      if (st.isSymbolicLink()) throw new Fail("link");
      if (!st.isDirectory()) throw new Fail("write-failed");
      continue;
    } catch (err) {
      if (err instanceof Fail) throw err;
      if (codeOf(err) !== "ENOENT") throw err;
    }
    try {
      await io.mkdir(abs);
    } catch (err) {
      if (codeOf(err) !== "EEXIST") throw err;
    }
    if ((await resolveLinkFree(input.realRoot, dirSegs)) === null) throw new Fail("link");
  }
}

async function restoreFile(input: ApplyInput, e: ApplyEntry, io: RestoreFs, buffer: Buffer): Promise<void> {
  let tmp: string | null = null;
  let src: RestoreHandle | null = null;
  let out: RestoreHandle | null = null;
  try {
    const target = await resolveLinkFree(input.realRoot, e.segs);
    if (target === null) throw new Fail("link");
    await checkTarget(e, target, io);
    await ensureParents(input, e, io);

    const source = await resolveLinkFree(input.filesDir, e.segs);
    if (source === null) throw new Fail("backup-file-changed");
    const sst = await io.lstat(source);
    if (!sst.isFile() || sst.isSymbolicLink() || sst.size !== e.size) throw new Fail("backup-file-changed");

    tmp = path.join(
      path.dirname(target),
      `${path.basename(target)}.hq-restore-${crypto.randomBytes(4).toString("hex")}.tmp`,
    );
    src = await io.open(source, "r");
    out = await io.open(tmp, "wx");
    const hash = crypto.createHash("sha256");
    let total = 0;
    for (;;) {
      const { bytesRead } = await src.read(buffer, 0, CHUNK, total);
      if (bytesRead === 0) break;
      hash.update(buffer.subarray(0, bytesRead));
      let done = 0;
      while (done < bytesRead) {
        const { bytesWritten } = await out.write(buffer.subarray(done, bytesRead), 0, bytesRead - done);
        done += bytesWritten;
      }
      total += bytesRead;
    }
    if (total !== e.size || hash.digest("hex") !== e.sha256) throw new Fail("backup-file-changed");
    await out.sync();
    await out.close();
    out = null;
    await src.close();
    src = null;
    const mtime = new Date(e.mtime);
    if (!Number.isNaN(mtime.getTime())) await io.utimes(tmp, mtime, mtime);

    // Once more, right before the replace.
    await checkTarget(e, target, io);
    for (let attempt = 0; ; attempt++) {
      try {
        await io.rename(tmp, target);
        break;
      } catch (err) {
        const delay = RENAME_DELAYS_MS[attempt];
        if (!RENAME_RETRY.has(codeOf(err)) || delay === undefined) throw err;
        await sleep(delay);
      }
    }
    tmp = null;
  } finally {
    await out?.close().catch(() => {});
    await src?.close().catch(() => {});
    if (tmp !== null) await io.unlink(tmp).catch(() => {});
  }
}

export async function applyRestore(
  input: ApplyInput,
  io: RestoreFs = realRestoreFs,
): Promise<Map<number, FileOutcome>> {
  const outcomes = new Map<number, FileOutcome>();
  const buffer = Buffer.alloc(CHUNK);
  let done = 0;
  let bytes = 0;
  for (const e of input.entries) {
    if (input.linked.has(e.path)) {
      outcomes.set(e.i, { result: "failed", reason: "link" });
    } else if (input.notIgnored.has(e.path)) {
      outcomes.set(e.i, { result: "failed", reason: "not-ignored" });
    } else {
      try {
        await restoreFile(input, e, io, buffer);
        outcomes.set(e.i, { result: e.marker === "new" ? "new" : "overwritten" });
      } catch (err) {
        outcomes.set(e.i, { result: "failed", reason: failureOf(err) });
      }
    }
    done++;
    bytes += e.size;
    input.progress(done, bytes);
  }
  return outcomes;
}
