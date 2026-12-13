// Reads the backup folder and removes old backups. A backup is complete only when its manifest is valid
// (it is written last). removeBackup is the only delete of the feature besides the cleanup of a copy that
// this same run started (ADR 0007 addendum). Restore (#67) lists backups through this module.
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

export async function readManifest(dir: string, project: string, backupId: string): Promise<Manifest | null> {
  try {
    const file = path.join(dir, MANIFEST_NAME);
    const st = await fs.promises.lstat(file);
    if (!st.isFile() || st.size > MAX_MANIFEST_BYTES) return null;
    return parseManifest(await fs.promises.readFile(file, "utf8"), { project, backupId });
  } catch {
    return null;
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
