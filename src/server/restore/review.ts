// The read-only part of a restore (ADR 0008): finds the clone, opens the backup and puts a marker on every
// manifest entry. Nothing here writes to the project. `prepareRestore` is also used right before the write.
import crypto from "node:crypto";
import fs from "node:fs";
import type { BackupSource, RestoreBlockCode, RestoreMarker, RestoreRefusal } from "../../shared/api.ts";
import { checkBackupFolder, folderContext } from "../backup/folder-check.ts";
import { checkClone } from "../backup/git-files.ts";
import { resolveLinkFree } from "../backup/scan.ts";
import { type OpenedBackup, openBackup } from "../backup/store.ts";
import type { GhRunner } from "../github/gh.ts";
import type { Registry } from "../registry.ts";
import type { SettingsStore } from "../settings.ts";
import { canonicalPath, classifyTarget, duplicateKey, findDuplicates, type TargetFacts } from "./classify.ts";
import { checkIgnored } from "./git-ignored.ts";

export interface ReviewDeps {
  registry: Registry;
  settings: SettingsStore;
  git: GhRunner;
  repoRoot: string;
}

export interface ReviewEntry {
  /** Index in the manifest; fixed for the whole review. */
  i: number;
  path: string;
  source: BackupSource;
  size: number;
  sha256: string;
  mtime: string;
  marker: RestoreMarker;
  /** The refusal code of a refused entry ("unreadable" for an unreadable one); null otherwise. */
  code: RestoreRefusal | null;
  /** The clean segments of an ignored entry whose path is accepted. */
  segs: string[] | null;
  /** What the review saw of an existing target. */
  targetSize: number | null;
  targetMtimeMs: number | null;
}

export type Blocked = { code: RestoreBlockCode; message: string };
export const BLOCK_MESSAGES: Record<RestoreBlockCode, string> = {
  "clone-first":
    "This project is not on this PC as a git clone. Clone the project first (git clone), then restore the backup.",
  damaged: "This backup is damaged (its list of files is missing or not valid) and cannot be restored.",
  "folder-not-set": "No backup folder chosen. Choose one in Settings.",
  "folder-missing": "The backup folder cannot be found.",
  "git-missing": "Git was not found. Install Git and try again.",
  "git-failed": "Git could not check the files of this project.",
  failed: "The restore could not be prepared. Try again.",
};
const blocked = (code: RestoreBlockCode): { ok: false; blocked: Blocked } => ({
  ok: false,
  blocked: { code, message: BLOCK_MESSAGES[code] },
});

export type Prepared =
  | { ok: true; realRoot: string; backupRoot: string; opened: OpenedBackup }
  | { ok: false; blocked: Blocked };

/**
 * Steps 1 to 3 of the review: the real project folder, the clone check, the backup folder (the manual or the
 * automatic one, as the request named it) and the backup.
 */
export async function prepareRestore(
  deps: ReviewDeps,
  projectId: string,
  backupId: string,
  folder: "manual" | "auto",
): Promise<Prepared> {
  const state = await deps.registry.reload();
  if (!state.ok) return blocked("failed");
  const project = state.projects.find((p) => p.id === projectId);
  if (!project) return blocked("failed");
  let realRoot: string;
  try {
    realRoot = await fs.promises.realpath(project.folder);
    if (!(await fs.promises.stat(realRoot)).isDirectory()) return blocked("clone-first");
  } catch {
    return blocked("clone-first");
  }
  const clone = await checkClone(deps.git, realRoot);
  if (clone === "not-a-repo") return blocked("clone-first");
  if (clone !== "ok") return blocked(clone);

  const stored = await deps.settings.read();
  const chosen = folder === "auto" ? stored.autoBackup.folder : stored.backupFolder;
  if (chosen === null) return blocked("folder-not-set");
  const checked = await checkBackupFolder(chosen, folderContext(folder, stored, state, deps.repoRoot), {
    probeWrite: false,
  });
  if (!checked.ok) return blocked("folder-missing");
  const opened = await openBackup(checked.real, projectId, backupId);
  if (!opened.ok) return blocked("damaged");
  return { ok: true, realRoot, backupRoot: checked.real, opened };
}

async function hashFile(file: string): Promise<string> {
  const handle = await fs.promises.open(file, "r");
  try {
    const hash = crypto.createHash("sha256");
    const buffer = Buffer.alloc(64 * 1024);
    let position = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
      if (bytesRead === 0) break;
      hash.update(buffer.subarray(0, bytesRead));
      position += bytesRead;
    }
    return hash.digest("hex");
  } finally {
    await handle.close();
  }
}

/**
 * An ignored file is looked at up to four times: in the backup, in the project before and after the git call,
 * and in the comparison; a refused or unreadable one gets fewer looks and then counts as done. The progress
 * counts these looks, so it moves during the whole review and reaches the total only with the last one.
 */
const LOOKS = 4;

const codeOf = (e: unknown): string => (e as NodeJS.ErrnoException | undefined)?.code ?? "";

/** What lstat (and, for a file of the same size, the content) says about one project file. */
async function targetFacts(
  realRoot: string,
  segs: string[],
  e: ReviewEntry,
): Promise<{ facts: TargetFacts; stat: { size: number; mtimeMs: number } | null }> {
  const none = (target: TargetFacts["target"]) => ({
    facts: { target, sizeEqual: false, contentEqual: false },
    stat: null,
  });
  let target: string | null;
  try {
    target = await resolveLinkFree(realRoot, segs);
  } catch {
    return none("unreadable");
  }
  if (target === null) return none("link");
  let st: fs.Stats;
  try {
    st = await fs.promises.lstat(target);
  } catch (err) {
    const c = codeOf(err);
    if (c === "ENOENT") return none("missing");
    return none(c === "ENOTDIR" ? "folder-or-other" : "unreadable");
  }
  if (st.isSymbolicLink()) return none("link");
  if (!st.isFile()) return none("folder-or-other");
  const stat = { size: st.size, mtimeMs: st.mtimeMs };
  if (st.size !== e.size) return { facts: { target: "file", sizeEqual: false, contentEqual: false }, stat };
  try {
    const equal = (await hashFile(target)) === e.sha256;
    return { facts: { target: "file", sizeEqual: true, contentEqual: equal }, stat };
  } catch {
    return { facts: { target: "unreadable", sizeEqual: true, contentEqual: false }, stat };
  }
}

export type EntriesProgress = (done: number, total: number, bytesDone: number, bytesTotal: number) => void;
export type EntriesOutcome = { ok: true; entries: ReviewEntry[] } | { ok: false; blocked: Blocked };

/** Steps 4 to 6 of the review: one marker per manifest entry. */
export async function reviewEntries(
  deps: Pick<ReviewDeps, "git">,
  prepared: Extract<Prepared, { ok: true }>,
  progress: EntriesProgress,
): Promise<EntriesOutcome> {
  const { realRoot, opened } = prepared;
  const files = opened.manifest.files;
  const entries: ReviewEntry[] = files.map((f, i) => ({
    i,
    path: f.path,
    source: f.source,
    size: f.size,
    sha256: f.sha256,
    mtime: f.mtime,
    marker: f.source === "tracked" ? "in-git" : f.source === "untracked" ? "not-in-git" : "refused",
    code: null,
    segs: null,
    targetSize: null,
    targetMtimeMs: null,
  }));
  const refuse = (e: ReviewEntry, code: RestoreRefusal) => {
    e.marker = "refused";
    e.code = code;
  };
  const dups = new Set(findDuplicates(files.map((f) => f.path)).map(duplicateKey));
  const ignored = entries.filter((e) => e.source === "ignored");
  const total = ignored.length;
  const bytesTotal = ignored.reduce((n, e) => n + e.size, 0);
  let looks = 0;
  let byteLooks = 0;
  const report = () => progress(Math.floor(looks / LOOKS), total, Math.floor(byteLooks / LOOKS), bytesTotal);
  const looked = (size: number) => {
    looks++;
    byteLooks += size;
    report();
  };
  report();

  // Path rules and the backup side. Only entries that pass go on.
  let pending: ReviewEntry[] = [];
  for (const e of ignored) {
    const segs = canonicalPath(e.path);
    if (!Array.isArray(segs)) refuse(e, "bad-path");
    else if (dups.has(duplicateKey(e.path))) refuse(e, "duplicate");
    else {
      e.segs = segs;
      pending.push(e);
    }
  }
  const readable: ReviewEntry[] = [];
  for (const e of pending) {
    let good = false;
    try {
      const src = await resolveLinkFree(opened.filesDir, e.segs as string[]);
      if (src !== null) {
        const st = await fs.promises.lstat(src);
        good = st.isFile() && !st.isSymbolicLink() && st.size === e.size;
      }
    } catch {
      good = false;
    }
    if (good) readable.push(e);
    else e.marker = "unreadable";
    looked(e.size);
  }
  pending = readable;

  // Does git ignore each path right now? One call for all of them.
  const sizes = new Map(pending.map((e) => [e.path, e.size]));
  const ign = await checkIgnored(
    deps.git,
    realRoot,
    pending.map((e) => e.path),
    (p) => looked(sizes.get(p) ?? 0),
  );
  if (!ign.ok) return blocked(ign.code);
  const toCheck: ReviewEntry[] = [];
  for (const e of pending) {
    if (ign.linked.has(e.path)) refuse(e, "link");
    else if (ign.ignored.get(e.path) === true) toCheck.push(e);
    else refuse(e, "not-ignored");
  }

  // The project side. A file that dropped out needs no further look; the others have had all but the last one.
  const bytesToCheck = toCheck.reduce((n, e) => n + e.size, 0);
  looks = LOOKS * total - toCheck.length;
  byteLooks = LOOKS * bytesTotal - bytesToCheck;
  report();
  for (const e of toCheck) {
    const { facts, stat } = await targetFacts(realRoot, e.segs as string[], e);
    const c = classifyTarget(facts);
    e.marker = c.marker;
    e.code = c.reason;
    if (stat && (c.marker === "overwrite" || c.marker === "identical")) {
      e.targetSize = stat.size;
      e.targetMtimeMs = stat.mtimeMs;
    }
    looked(e.size);
  }
  return { ok: true, entries };
}
