// Copies the scanned files into a new dated folder of the backup folder (ADR 0007 addendum).
// Reads a project file only after the no-link rule and an lstat; writes only below the dated folder it
// created itself. Every file system call goes through `CopyFs`, so tests can make a write fail or a file
// change in the middle of the copy.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { BackupErrorCode, SkipReason } from "../../shared/api.ts";
import { PathRefusedError, resolveInRoot } from "../project-path.ts";
import { MANIFEST_NAME, type Manifest, type ManifestFile } from "./manifest.ts";
import { resolveLinkFree, type ScanFile } from "./scan.ts";

export interface CopyStats {
  size: number;
  mtimeMs: number;
  isFile(): boolean;
  isSymbolicLink(): boolean;
}
export interface CopyHandle {
  read(buffer: Uint8Array, offset: number, length: number, position: number | null): Promise<{ bytesRead: number }>;
  write(buffer: Uint8Array, offset: number, length: number): Promise<{ bytesWritten: number }>;
  sync(): Promise<void>;
  close(): Promise<void>;
}
export interface CopyFs {
  lstat(p: string): Promise<CopyStats>;
  /** "r" reads a project file; "wx" creates a new file and fails when it exists. */
  open(p: string, flags: "r" | "wx"): Promise<CopyHandle>;
  mkdir(p: string, opts?: { recursive?: boolean }): Promise<unknown>;
  utimes(p: string, atime: Date, mtime: Date): Promise<void>;
  unlink(p: string): Promise<void>;
  rm(p: string, opts: { recursive: boolean; force: boolean; maxRetries: number }): Promise<void>;
}
export const realCopyFs: CopyFs = {
  lstat: (p) => fs.promises.lstat(p),
  open: (p, flags) => fs.promises.open(p, flags),
  mkdir: (p, opts) => fs.promises.mkdir(p, opts),
  utimes: (p, a, m) => fs.promises.utimes(p, a, m),
  unlink: (p) => fs.promises.unlink(p),
  rm: (p, opts) => fs.promises.rm(p, opts),
};

export interface CopyInput {
  realRoot: string;
  files: ScanFile[];
  /** The project folder inside the (real) backup folder, and the new dated folder's name. */
  backupRoot: string;
  projectId: string;
  backupId: string;
  /** Everything of the manifest except the file list and totals, which this function fills in. */
  manifest: Omit<Manifest, "files" | "skipped" | "totals">;
  /** Entries the scan already skipped; they are part of the manifest's skipped list. */
  skipped: { path: string; reason: SkipReason }[];
  progress: (filesDone: number, bytesDone: number) => void;
  /** Called once the dated folder exists (created by this call), so a caller can clean up after a crash. */
  onCreated?: (folder: string) => void;
}
export type CopyOutcome =
  | { ok: true; folder: string; manifest: Manifest }
  | { ok: false; code: BackupErrorCode; cleaned: boolean };

/** A failure on the backup side; it ends the project and the dated folder is removed. */
class DestinationError extends Error {
  readonly code: BackupErrorCode;
  constructor(code: BackupErrorCode) {
    super(code);
    this.code = code;
  }
}

const UNREACHABLE = new Set(["ENOENT", "ENOTDIR", "ENXIO", "EIO", "ENODEV", "ENETUNREACH", "ENETDOWN", "EHOSTDOWN"]);
const UNREACHABLE_MORE = new Set(["ETIMEDOUT", "EREMOTEIO", "UNKNOWN", "EHOSTUNREACH"]);
export function destinationCode(e: unknown): BackupErrorCode {
  if (e instanceof DestinationError) return e.code;
  const code = (e as NodeJS.ErrnoException | undefined)?.code ?? "";
  if (code === "ENOSPC" || code === "EDQUOT" || code === "EFBIG") return "disk-full";
  if (code === "EEXIST") return "exists";
  if (UNREACHABLE.has(code) || UNREACHABLE_MORE.has(code)) return "backup-folder-unreachable";
  return "write-failed";
}
function sourceReason(e: unknown): SkipReason {
  const code = (e as NodeJS.ErrnoException | undefined)?.code ?? "";
  if (code === "ENOENT" || code === "ENOTDIR") return "gone";
  if (code === "EACCES" || code === "EPERM") return "no-permission";
  return "locked";
}

const CHUNK = 64 * 1024;
const dest = async <T>(run: () => Promise<T>): Promise<T> => {
  try {
    return await run();
  } catch (e) {
    throw new DestinationError(destinationCode(e));
  }
};

type FileResult = { kind: "copied"; entry: ManifestFile } | { kind: "skipped"; reason: SkipReason };

async function copyFile(
  input: CopyInput,
  filesDir: string,
  f: ScanFile,
  io: CopyFs,
  buffer: Buffer,
  madeDirs: Set<string>,
): Promise<FileResult> {
  // The no-link rule once more, right before the read (ADR 0003): resolved through the project's real root.
  let src: string | null;
  try {
    src = await resolveLinkFree(input.realRoot, f.segments);
  } catch {
    return { kind: "skipped", reason: "gone" };
  }
  if (src === null) return { kind: "skipped", reason: "link" };
  const target = path.join(filesDir, ...f.segments);

  for (let attempt = 0; attempt < 2; attempt++) {
    let before: CopyStats;
    try {
      before = await io.lstat(src);
    } catch (e) {
      return { kind: "skipped", reason: sourceReason(e) };
    }
    if (before.isSymbolicLink()) return { kind: "skipped", reason: "link" };
    if (!before.isFile()) return { kind: "skipped", reason: "special-file" };

    let reader: CopyHandle;
    try {
      reader = await io.open(src, "r");
    } catch (e) {
      return { kind: "skipped", reason: sourceReason(e) };
    }
    let writer: CopyHandle | null = null;
    let created = false;
    let readError: unknown = null;
    const hash = crypto.createHash("sha256");
    let total = 0;
    try {
      const parent = path.dirname(target);
      if (!madeDirs.has(parent)) {
        await dest(() => io.mkdir(parent, { recursive: true }));
        madeDirs.add(parent);
      }
      writer = await dest(() => io.open(target, "wx"));
      created = true;
      for (;;) {
        let n: number;
        try {
          n = (await reader.read(buffer, 0, buffer.length, null)).bytesRead;
        } catch (e) {
          readError = e;
          break;
        }
        if (n === 0) break;
        hash.update(buffer.subarray(0, n));
        const w = writer;
        const length = n;
        await dest(async () => {
          let off = 0;
          while (off < length) off += (await w.write(buffer, off, length - off)).bytesWritten;
        });
        total += n;
      }
    } finally {
      await reader.close().catch(() => {});
      await writer?.close().catch(() => {});
    }
    if (readError !== null) {
      if (created) await io.unlink(target).catch(() => {});
      return { kind: "skipped", reason: sourceReason(readError) };
    }
    let after: CopyStats;
    try {
      after = await io.lstat(src);
    } catch (e) {
      await io.unlink(target).catch(() => {});
      return { kind: "skipped", reason: sourceReason(e) };
    }
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.size !== total) {
      // Changed while it was copied: the copy may be half old, half new. Remove it; try once more.
      await io.unlink(target).catch(() => {});
      continue;
    }
    const mtime = new Date(after.mtimeMs);
    await io.utimes(target, mtime, mtime).catch(() => {});
    return {
      kind: "copied",
      entry: { path: f.rel, source: f.source, size: total, mtime: mtime.toISOString(), sha256: hash.digest("hex") },
    };
  }
  return { kind: "skipped", reason: "changed" };
}

/** Never throws. On a failure of the backup side the dated folder is removed again (when this call made it). */
export async function copyBackup(input: CopyInput, io: CopyFs = realCopyFs): Promise<CopyOutcome> {
  let projectDir: string;
  try {
    projectDir = await resolveInRoot(input.backupRoot, input.projectId);
    await dest(() => io.mkdir(projectDir, { recursive: true }));
  } catch (e) {
    return {
      ok: false,
      code: e instanceof PathRefusedError ? "backup-folder-not-allowed" : destinationCode(e),
      cleaned: true,
    };
  }
  const folder = path.join(projectDir, input.backupId);
  try {
    // Not recursive: a folder that already exists is never written into or removed (it is not ours).
    await dest(() => io.mkdir(folder));
  } catch (e) {
    return { ok: false, code: destinationCode(e), cleaned: true };
  }
  input.onCreated?.(folder);
  const filesDir = path.join(folder, "files");
  try {
    await dest(() => io.mkdir(filesDir));
    const entries: ManifestFile[] = [];
    const skipped = [...input.skipped];
    const buffer = Buffer.allocUnsafe(CHUNK);
    const madeDirs = new Set<string>();
    let bytes = 0;
    let done = 0;
    for (const f of input.files) {
      const r = await copyFile(input, filesDir, f, io, buffer, madeDirs);
      if (r.kind === "copied") {
        entries.push(r.entry);
        bytes += r.entry.size;
      } else skipped.push({ path: f.rel, reason: r.reason });
      done++;
      input.progress(done, bytes);
    }
    const bySource = {
      ignored: { files: 0, bytes: 0 },
      tracked: { files: 0, bytes: 0 },
      untracked: { files: 0, bytes: 0 },
    };
    for (const e of entries) {
      bySource[e.source].files++;
      bySource[e.source].bytes += e.size;
    }
    const manifest: Manifest = {
      ...input.manifest,
      files: entries,
      skipped,
      totals: { files: entries.length, bytes, skipped: skipped.length, bySource },
    };
    // The manifest comes last: only a backup with a valid manifest counts as complete.
    await dest(async () => {
      const h = await io.open(path.join(folder, MANIFEST_NAME), "wx");
      try {
        const data = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8");
        let off = 0;
        while (off < data.length) off += (await h.write(data, off, data.length - off)).bytesWritten;
        await h.sync();
      } finally {
        await h.close();
      }
    });
    return { ok: true, folder, manifest };
  } catch (e) {
    const code = destinationCode(e);
    let cleaned = true;
    try {
      await io.rm(folder, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      cleaned = false;
    }
    return { ok: false, code, cleaned };
  }
}
