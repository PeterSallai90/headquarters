// Reads the backup folder and removes old backups. A backup is complete only when its manifest is valid
// (it is written last). removeBackup is the only delete of the feature besides the cleanup of a copy that
// this same run started (ADR 0007 addendum). Restore (#67) lists backups through this module.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { KEEP_BACKUPS } from "../../shared/backup-rules.ts";
import { resolveInRoot } from "../project-path.ts";
import { BACKUP_ID, MANIFEST_NAME, type Manifest, parseManifest } from "./manifest.ts";

const MAX_MANIFEST_BYTES = 128 * 1024 * 1024;

export interface StoredBackup {
  backupId: string;
  createdAt: string;
  kind: "manual" | "auto";
  files: number;
  bytes: number;
}

async function readManifestRaw(
  dir: string,
  project: string,
  backupId: string,
): Promise<{ manifest: Manifest; sha256: string } | null> {
  try {
    const file = path.join(dir, MANIFEST_NAME);
    const st = await fs.promises.lstat(file);
    if (!st.isFile() || st.size > MAX_MANIFEST_BYTES) return null;
    const bytes = await fs.promises.readFile(file);
    const manifest = parseManifest(bytes.toString("utf8"), { project, backupId });
    return manifest ? { manifest, sha256: crypto.createHash("sha256").update(bytes).digest("hex") } : null;
  } catch {
    return null;
  }
}

export async function readManifest(dir: string, project: string, backupId: string): Promise<Manifest | null> {
  return (await readManifestRaw(dir, project, backupId))?.manifest ?? null;
}

export interface BackupEntry {
  backupId: string;
  /** Null for a damaged backup: its manifest is missing or not valid. */
  createdAt: string | null;
  kind: "manual" | "auto" | null;
  files: number;
  bytes: number;
  restorable: number;
  damaged: boolean;
}

/** All dated folders of a project: complete backups newest first, then the damaged ones (restore, AC 1 and 8). */
export async function listBackupEntries(root: string, projectId: string): Promise<BackupEntry[]> {
  let projectDir: string;
  let names: fs.Dirent[];
  try {
    projectDir = await resolveInRoot(root, projectId);
    names = await fs.promises.readdir(projectDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const good: BackupEntry[] = [];
  const bad: BackupEntry[] = [];
  for (const d of names) {
    if (!d.isDirectory() || !BACKUP_ID.test(d.name)) continue;
    const m = await readManifest(path.join(projectDir, d.name), projectId, d.name);
    if (m) {
      good.push({
        backupId: m.backupId,
        createdAt: m.createdAt,
        kind: m.kind,
        files: m.totals.files,
        bytes: m.totals.bytes,
        restorable: m.totals.bySource.ignored?.files ?? 0,
        damaged: false,
      });
    } else {
      bad.push({ backupId: d.name, createdAt: null, kind: null, files: 0, bytes: 0, restorable: 0, damaged: true });
    }
  }
  good.sort((a, b) => Date.parse(b.createdAt ?? "") - Date.parse(a.createdAt ?? ""));
  bad.sort((a, b) => (a.backupId < b.backupId ? 1 : -1));
  return [...good, ...bad];
}

export interface OpenedBackup {
  dir: string;
  /** The real path of the "files" folder: a real folder, not a link. */
  filesDir: string;
  manifest: Manifest;
  manifestSha256: string;
}
export type OpenOutcome = ({ ok: true } & OpenedBackup) | { ok: false; reason: "not-found" | "damaged" };

/**
 * One backup for reading: the id has the right shape, the dated folder is a direct child of the project's
 * folder and not a link, "files" is a real folder, and the manifest is valid (the same checks as removeBackup).
 */
export async function openBackup(root: string, projectId: string, backupId: unknown): Promise<OpenOutcome> {
  if (typeof backupId !== "string" || !BACKUP_ID.test(backupId)) return { ok: false, reason: "not-found" };
  let dir: string;
  try {
    const projectDir = await resolveInRoot(root, projectId);
    dir = path.join(projectDir, backupId);
    if (path.dirname(dir) !== projectDir) return { ok: false, reason: "not-found" };
    if (!(await fs.promises.lstat(dir)).isDirectory()) return { ok: false, reason: "not-found" };
  } catch {
    return { ok: false, reason: "not-found" };
  }
  const read = await readManifestRaw(dir, projectId, backupId);
  if (!read) return { ok: false, reason: "damaged" };
  try {
    const filesDir = path.join(dir, "files");
    if (!(await fs.promises.lstat(filesDir)).isDirectory()) return { ok: false, reason: "damaged" };
    return { ok: true, dir, filesDir, manifest: read.manifest, manifestSha256: read.sha256 };
  } catch {
    return { ok: false, reason: "damaged" };
  }
}

/** The complete backups of a project, newest first (by the time in the manifest, not the folder name). */
export async function listBackups(root: string, projectId: string): Promise<StoredBackup[]> {
  let projectDir: string;
  let names: fs.Dirent[];
  try {
    projectDir = await resolveInRoot(root, projectId);
    names = await fs.promises.readdir(projectDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: StoredBackup[] = [];
  for (const d of names) {
    if (!d.isDirectory() || !BACKUP_ID.test(d.name)) continue;
    const m = await readManifest(path.join(projectDir, d.name), projectId, d.name);
    if (m)
      out.push({
        backupId: m.backupId,
        createdAt: m.createdAt,
        kind: m.kind,
        files: m.totals.files,
        bytes: m.totals.bytes,
      });
  }
  out.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  return out;
}

export type RemoveOutcome = { ok: true } | { ok: false; status: 400 | 404 | 409 | 500; code: string };

export interface RemoveDeps {
  isRunActive: () => boolean;
  rm?: (p: string, opts: { recursive: true; force: false; maxRetries: number }) => Promise<void>;
}

/** Removes the oldest of more than 5 complete manual backups, and nothing else. */
export async function removeBackup(
  root: string,
  projectId: string,
  backupId: unknown,
  deps: RemoveDeps,
): Promise<RemoveOutcome> {
  if (typeof backupId !== "string" || !BACKUP_ID.test(backupId)) return { ok: false, status: 400, code: "invalid" };
  if (deps.isRunActive()) return { ok: false, status: 409, code: "run-active" };
  const all = await listBackups(root, projectId);
  const target = all.find((b) => b.backupId === backupId);
  if (!target) return { ok: false, status: 404, code: "not-found" };
  if (target.kind !== "manual") return { ok: false, status: 409, code: "not-manual" };
  const manual = all.filter((b) => b.kind === "manual");
  if (manual.length <= KEEP_BACKUPS) return { ok: false, status: 409, code: "not-over-limit" };
  const oldest = manual[manual.length - 1];
  if (oldest?.backupId !== backupId) return { ok: false, status: 409, code: "not-oldest" };
  try {
    const projectDir = await resolveInRoot(root, projectId);
    const dir = path.join(projectDir, backupId);
    // A direct child of the project's folder, a real folder and not a link.
    if (path.dirname(dir) !== projectDir) return { ok: false, status: 400, code: "invalid" };
    if (!(await fs.promises.lstat(dir)).isDirectory()) return { ok: false, status: 404, code: "not-found" };
    // Still complete, and still this project's, right before the delete.
    if (!(await readManifest(dir, projectId, backupId))) return { ok: false, status: 404, code: "not-found" };
    await (deps.rm ?? fs.promises.rm)(dir, { recursive: true, force: false, maxRetries: 3 });
    return { ok: true };
  } catch {
    return { ok: false, status: 500, code: "remove-failed" };
  }
}

export interface PruneDeps {
  rm?: (p: string, opts: { recursive: true; force: false; maxRetries: number }) => Promise<void>;
}
export interface PruneResult {
  backupId: string;
  removed: boolean;
}

/**
 * The only automatic deletion (ADR 0007 rule 21). Called by an automatic run that holds the lock, for a project
 * whose copy in this run ended done. Keeps the just-made backup and the newest `keep - 1` other automatic
 * backups of the project and removes the rest, oldest first. A folder is removed only when it has the id shape,
 * is a direct child of the project's folder and not a link, and its manifest is valid for this project and id
 * with kind "auto"; it is checked again right before its removal. Anything else stays. Nothing is removed unless
 * the just-made backup is itself listed as a complete automatic backup.
 */
export async function pruneAutoBackups(
  root: string,
  projectId: string,
  keep: number,
  justMade: string,
  deps: PruneDeps = {},
): Promise<PruneResult[]> {
  if (!Number.isInteger(keep) || keep < 1 || !BACKUP_ID.test(justMade)) return [];
  const all = await listBackups(root, projectId);
  if (!all.some((b) => b.backupId === justMade && b.kind === "auto")) return [];
  // Newest first; the oldest of the others are the ones beyond the newest keep - 1.
  const others = all.filter((b) => b.kind === "auto" && b.backupId !== justMade);
  const doomed = others.slice(keep - 1).reverse();
  const out: PruneResult[] = [];
  for (const target of doomed) {
    out.push({
      backupId: target.backupId,
      removed: await removeAutoBackup(root, projectId, target.backupId, justMade, deps),
    });
  }
  return out;
}

async function removeAutoBackup(
  root: string,
  projectId: string,
  backupId: string,
  justMade: string,
  deps: PruneDeps,
): Promise<boolean> {
  if (!BACKUP_ID.test(backupId) || backupId === justMade) return false;
  try {
    const projectDir = await resolveInRoot(root, projectId);
    const dir = path.join(projectDir, backupId);
    if (path.dirname(dir) !== projectDir) return false;
    const st = await fs.promises.lstat(dir);
    if (st.isSymbolicLink() || !st.isDirectory()) return false;
    const manifest = await readManifest(dir, projectId, backupId);
    if (manifest?.kind !== "auto") return false;
    await (deps.rm ?? fs.promises.rm)(dir, { recursive: true, force: false, maxRetries: 3 });
    return true;
  } catch {
    return false;
  }
}
