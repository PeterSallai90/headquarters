// The restore service (#67, ADR 0008): one review at a time in memory, the lock shared with the backup
// service, and the single-use apply. A review and the write go on in the background (all I/O is async, so the
// page stays responsive). Only files with source "ignored" are ever written.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  RestoreFailure,
  RestoreFileRow,
  RestoreFilesAnswer,
  RestoreMarker,
  RestoreReview,
  RestoreStatus,
} from "../../shared/api.ts";
import { checkBackupFolder, folderContext } from "../backup/folder-check.ts";
import { BACKUP_ID } from "../backup/manifest.ts";
import { listBackupEntries } from "../backup/store.ts";
import type { GhRunner } from "../github/gh.ts";
import { resolveInRoot } from "../project-path.ts";
import { isProjectId, type Registry } from "../registry.ts";
import type { SettingsStore } from "../settings.ts";
import { type ApplyEntry, applyRestore, type FileOutcome, type RestoreFs, realRestoreFs } from "./apply.ts";
import { IN_GIT_TEXT, NOT_IN_GIT_TEXT, REFUSAL_TEXT, UNREADABLE_TEXT } from "./classify.ts";
import { checkIgnored } from "./git-ignored.ts";
import type { RestoreLog } from "./restore-log.ts";
import {
  BLOCK_MESSAGES,
  type Blocked,
  prepareRestore,
  type ReviewDeps,
  type ReviewEntry,
  reviewEntries,
} from "./review.ts";

export interface RestoreServiceOptions {
  registry: Registry;
  settings: SettingsStore;
  git: GhRunner;
  log: RestoreLog;
  now: () => Date;
  repoRoot: string;
  /** True while a backup run holds the lock. */
  backupActive: () => boolean;
  /** Tests: the file system calls of the write (default: the real ones). */
  fs?: RestoreFs;
}

export const MARKERS: readonly RestoreMarker[] = [
  "overwrite",
  "new",
  "refused",
  "unreadable",
  "identical",
  "in-git",
  "not-in-git",
];
const MAX_ROWS = 500;
const MAX_INDICES = 200_000;
const EXPIRES_MS = 30 * 60 * 1000;
const FAILURES_SHOWN = 500;
const LOG_NOTICE = "The local restore log could not be written.";

interface Review {
  id: string;
  project: string;
  backupId: string;
  folder: "manual" | "auto";
  state: RestoreReview["state"];
  blocked: Blocked | null;
  progress: RestoreReview["progress"];
  entries: ReviewEntry[];
  groups: Record<RestoreMarker, number[]>;
  summary: RestoreReview["summary"];
  backupFilesFolder: string | null;
  result: RestoreReview["result"];
  manifestSha256: string | null;
  realRoot: string | null;
  backupRoot: string | null;
  filesDir: string | null;
  readyAt: Date | null;
}

export type StartReviewOutcome = { ok: true; reviewId: string } | { ok: false; status: 400 | 404 | 409; code: string };
export type ApplyOutcome = { ok: true } | { ok: false; status: 400 | 404 | 409; code: string };

const emptyGroups = (): Record<RestoreMarker, number[]> => ({
  new: [],
  overwrite: [],
  identical: [],
  refused: [],
  unreadable: [],
  "in-git": [],
  "not-in-git": [],
});
const emptySummary = (): RestoreReview["summary"] => ({
  new: 0,
  overwrite: 0,
  identical: 0,
  refused: 0,
  unreadable: 0,
  "in-git": 0,
  "not-in-git": 0,
  newBytes: 0,
  overwriteBytes: 0,
});

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const sameKeys = (o: Record<string, unknown>, keys: string[]) => {
  const have = Object.keys(o).sort();
  const want = [...keys].sort();
  return have.length === want.length && have.every((x, i) => x === want[i]);
};

function reasonOf(e: ReviewEntry): string | null {
  switch (e.marker) {
    case "refused":
      return REFUSAL_TEXT[e.code ?? "bad-path"];
    case "unreadable":
      return UNREADABLE_TEXT;
    case "in-git":
      return IN_GIT_TEXT;
    case "not-in-git":
      return NOT_IN_GIT_TEXT;
    default:
      return null;
  }
}

export function createRestoreService(opts: RestoreServiceOptions) {
  const io = opts.fs ?? realRestoreFs;
  const deps: ReviewDeps = {
    registry: opts.registry,
    settings: opts.settings,
    git: opts.git,
    repoRoot: opts.repoRoot,
  };
  let current: Review | null = null;
  /** True from the first line of startReview() until it has returned: the lock is taken before any await. */
  let starting = false;

  const busy = (r: Review | null) => r !== null && (r.state === "reviewing" || r.state === "writing");
  const isActive = () => starting || busy(current);

  const touch = (r: Review) => {
    if (r.state === "ready" && r.readyAt && opts.now().getTime() - r.readyAt.getTime() > EXPIRES_MS) {
      r.state = "expired";
    }
  };

  const snapshot = (r: Review): RestoreReview => ({
    reviewId: r.id,
    project: r.project,
    backupId: r.backupId,
    folder: r.folder,
    state: r.state,
    blocked: r.blocked ? { ...r.blocked } : null,
    progress: r.progress ? { ...r.progress } : null,
    summary: { ...r.summary },
    backupFilesFolder: r.backupFilesFolder,
    result: r.result ? { ...r.result, failures: r.result.failures.map((f) => ({ ...f })) } : null,
  });

  const block = (r: Review, b: Blocked) => {
    r.blocked = b;
    r.state = "blocked";
    r.readyAt = opts.now();
  };

  async function execute(r: Review): Promise<void> {
    try {
      const prepared = await prepareRestore(deps, r.project, r.backupId, r.folder);
      if (!prepared.ok) return block(r, prepared.blocked);
      r.realRoot = prepared.realRoot;
      r.backupRoot = prepared.backupRoot;
      r.filesDir = prepared.opened.filesDir;
      r.manifestSha256 = prepared.opened.manifestSha256;
      const out = await reviewEntries(deps, prepared, (done, total, bytesDone, bytesTotal) => {
        r.progress = { done, total, bytesDone, bytesTotal };
      });
      if (!out.ok) return block(r, out.blocked);
      r.entries = out.entries;
      for (const e of out.entries) {
        r.groups[e.marker].push(e.i);
        r.summary[e.marker]++;
        if (e.marker === "new") r.summary.newBytes += e.size;
        if (e.marker === "overwrite") r.summary.overwriteBytes += e.size;
      }
      r.backupFilesFolder = prepared.opened.filesDir;
      r.progress = null;
      r.state = "ready";
      r.readyAt = opts.now();
    } catch {
      block(r, { code: "failed", message: BLOCK_MESSAGES.failed });
    }
  }

  async function backupDirExists(root: string, projectId: string, backupId: string): Promise<boolean> {
    try {
      const dir = path.join(await resolveInRoot(root, projectId), backupId);
      return (await fs.promises.lstat(dir)).isDirectory();
    } catch {
      return false;
    }
  }

  async function startReview(body: unknown): Promise<StartReviewOutcome> {
    const bad = { ok: false, status: 400, code: "invalid" } as const;
    if (!isRecord(body) || !sameKeys(body, ["project", "backupId", "folder"])) return bad;
    const { project, backupId, folder } = body;
    if (typeof project !== "string" || !isProjectId(project)) return bad;
    if (typeof backupId !== "string" || !BACKUP_ID.test(backupId)) return bad;
    if (folder !== "manual" && folder !== "auto") return bad;
    const locked = { ok: false, status: 409, code: "run-active" } as const;
    if (isActive() || opts.backupActive()) return locked;
    starting = true;
    try {
      const state = await opts.registry.reload();
      if (!state.ok || !state.projects.some((p) => p.id === project)) {
        return { ok: false, status: 404, code: "not-found" };
      }
      const stored = await opts.settings.read();
      const chosen = folder === "auto" ? stored.autoBackup.folder : stored.backupFolder;
      if (chosen !== null) {
        const checked = await checkBackupFolder(chosen, folderContext(folder, stored, state, opts.repoRoot), {
          probeWrite: false,
        });
        if (checked.ok && !(await backupDirExists(checked.real, project, backupId))) {
          return { ok: false, status: 404, code: "not-found" };
        }
      }
      // Checked again after the awaits: a backup or a write may have started meanwhile.
      if (busy(current) || opts.backupActive()) return locked;
      const r: Review = {
        id: crypto.randomUUID(),
        project,
        backupId,
        folder,
        state: "reviewing",
        blocked: null,
        progress: null,
        entries: [],
        groups: emptyGroups(),
        summary: emptySummary(),
        backupFilesFolder: null,
        result: null,
        manifestSha256: null,
        realRoot: null,
        backupRoot: null,
        filesDir: null,
        readyAt: null,
      };
      current = r;
      void execute(r);
      return { ok: true, reviewId: r.id };
    } finally {
      starting = false;
    }
  }

  const find = (id: string): Review | null => {
    if (current === null || current.id !== id) return null;
    touch(current);
    return current;
  };

  function files(id: string, group: RestoreMarker, offset: number, limit: number): RestoreFilesAnswer | null {
    const r = find(id);
    if (!r) return null;
    const list = r.groups[group];
    const rows: RestoreFileRow[] = list.slice(offset, offset + Math.min(limit, MAX_ROWS)).map((i) => {
      const e = r.entries[i] as ReviewEntry;
      return { i: e.i, path: e.path, size: e.size, marker: e.marker, reason: reasonOf(e) };
    });
    return { rows, total: list.length };
  }

  async function status(): Promise<RestoreStatus> {
    const stored = await opts.settings.read();
    const state = await opts.registry.reload();
    const roots: Record<"manual" | "auto", string | null> = { manual: null, auto: null };
    const shown = {} as Record<"manual" | "auto", RestoreStatus["folder"]>;
    for (const kind of ["manual", "auto"] as const) {
      const chosen = kind === "auto" ? stored.autoBackup.folder : stored.backupFolder;
      shown[kind] = { set: false, problem: "not-set", path: null };
      if (chosen === null) continue;
      const checked = await checkBackupFolder(chosen, folderContext(kind, stored, state, opts.repoRoot), {
        probeWrite: false,
      });
      if (checked.ok) {
        roots[kind] = checked.real;
        shown[kind] = { set: true, problem: null, path: checked.real };
      } else shown[kind] = { set: true, problem: "missing", path: null };
    }
    const projects: RestoreStatus["projects"] = [];
    if (state.ok) {
      for (const p of state.projects) {
        const all: RestoreStatus["projects"][number]["backups"] = [];
        for (const kind of ["manual", "auto"] as const) {
          const root = roots[kind];
          if (root === null) continue;
          for (const e of await listBackupEntries(root, p.id)) all.push({ ...e, folder: kind });
        }
        // Complete backups newest first across both folders, then the damaged ones.
        const time = (b: (typeof all)[number]) =>
          b.createdAt === null ? Number.NEGATIVE_INFINITY : Date.parse(b.createdAt);
        all.sort(
          (x, y) => Number(x.damaged) - Number(y.damaged) || time(y) - time(x) || (x.backupId < y.backupId ? 1 : -1),
        );
        projects.push({ id: p.id, name: p.name, backups: all });
      }
    }
    return {
      folder: shown.manual,
      autoFolder: shown.auto,
      active: busy(current) ? (current?.id ?? null) : null,
      projects,
    };
  }

  /** Index lists of a request body; null when the shape is wrong. */
  function parseApply(body: unknown) {
    if (!isRecord(body) || !sameKeys(body, ["overwrite", "skipNew", "expect"])) return null;
    const { overwrite, skipNew, expect } = body;
    const list = (v: unknown): number[] | null =>
      Array.isArray(v) && v.length <= MAX_INDICES && v.every((n) => Number.isInteger(n) && (n as number) >= 0)
        ? (v as number[])
        : null;
    const o = list(overwrite);
    const s = list(skipNew);
    if (!o || !s) return null;
    if (!isRecord(expect) || !sameKeys(expect, ["new", "overwrite"])) return null;
    if (!Number.isInteger(expect.new) || !Number.isInteger(expect.overwrite)) return null;
    return { overwrite: o, skipNew: s, expect: { new: expect.new as number, overwrite: expect.overwrite as number } };
  }

  async function apply(id: string, body: unknown): Promise<ApplyOutcome> {
    const r = find(id);
    if (!r) return { ok: false, status: 404, code: "not-found" };
    const parsed = parseApply(body);
    if (!parsed) return { ok: false, status: 400, code: "invalid" };
    if (r.state === "expired") return { ok: false, status: 409, code: "expired" };
    if (r.state === "reviewing" || r.state === "blocked") return { ok: false, status: 409, code: "not-ready" };
    if (r.state !== "ready") return { ok: false, status: 409, code: "review-used" };
    if (starting || opts.backupActive()) return { ok: false, status: 409, code: "run-active" };
    // The indices must be entries the owner could tick: "overwrite" for overwrite, "new" for skipNew.
    const unique = (l: number[]) => new Set(l).size === l.length;
    const markerOf = (i: number) => r.entries[i]?.marker;
    if (!unique(parsed.overwrite) || !unique(parsed.skipNew)) return { ok: false, status: 400, code: "invalid" };
    if (parsed.overwrite.some((i) => markerOf(i) !== "overwrite")) return { ok: false, status: 400, code: "invalid" };
    if (parsed.skipNew.some((i) => markerOf(i) !== "new")) return { ok: false, status: 400, code: "invalid" };
    const skip = new Set(parsed.skipNew);
    const picked = new Set(parsed.overwrite);
    const selected = r.entries.filter(
      (e) => (e.marker === "new" && !skip.has(e.i)) || (e.marker === "overwrite" && picked.has(e.i)),
    );
    const counts = {
      new: selected.filter((e) => e.marker === "new").length,
      overwrite: selected.filter((e) => e.marker === "overwrite").length,
    };
    if (parsed.expect.new !== counts.new || parsed.expect.overwrite !== counts.overwrite) {
      return { ok: false, status: 400, code: "invalid" };
    }

    // The lock: taken here, before the first await. A second apply finds the state "writing".
    r.state = "writing";
    r.progress = {
      done: 0,
      total: selected.length,
      bytesDone: 0,
      bytesTotal: selected.reduce((n, e) => n + e.size, 0),
    };
    const changed = (): ApplyOutcome => {
      r.state = "expired";
      r.progress = null;
      return { ok: false, status: 409, code: "review-changed" };
    };
    const restoreId = crypto.randomUUID();
    let notIgnored: Set<string>;
    let linked: Set<string>;
    let filesDir: string;
    let realRoot: string;
    try {
      // Everything the review read is read again; a change since then ends the restore before any write.
      const prepared = await prepareRestore(deps, r.project, r.backupId, r.folder);
      if (
        !prepared.ok ||
        prepared.opened.manifestSha256 !== r.manifestSha256 ||
        prepared.realRoot !== r.realRoot ||
        prepared.backupRoot !== r.backupRoot
      ) {
        return changed();
      }
      filesDir = prepared.opened.filesDir;
      realRoot = prepared.realRoot;
      const ign = await checkIgnored(
        opts.git,
        realRoot,
        selected.map((e) => e.path),
      );
      if (!ign.ok) return changed();
      linked = ign.linked;
      notIgnored = new Set(
        selected.filter((e) => !ign.linked.has(e.path) && ign.ignored.get(e.path) !== true).map((e) => e.path),
      );
      const logged = await opts.log.append({
        time: opts.now().toISOString(),
        phase: "start",
        restoreId,
        project: r.project,
        backupId: r.backupId,
        planned: counts,
      });
      if (!logged) {
        r.result = {
          written: 0,
          overwritten: 0,
          skipped: r.entries.length,
          failed: 0,
          failures: [],
          logNotice: `${LOG_NOTICE} Nothing was written.`,
        };
        r.progress = null;
        r.state = "done";
        return { ok: true };
      }
    } catch {
      return changed();
    }
    void write(r, restoreId, selected, { notIgnored, linked, filesDir, realRoot }).catch(() => {
      r.progress = null;
      r.state = "done";
    });
    return { ok: true };
  }

  async function write(
    r: Review,
    restoreId: string,
    selected: ReviewEntry[],
    ctx: { notIgnored: Set<string>; linked: Set<string>; filesDir: string; realRoot: string },
  ): Promise<void> {
    let outcomes = new Map<number, FileOutcome>();
    try {
      const entries: ApplyEntry[] = selected.map((e) => ({
        i: e.i,
        path: e.path,
        segs: e.segs as string[],
        marker: e.marker as "new" | "overwrite",
        size: e.size,
        sha256: e.sha256,
        mtime: e.mtime,
        targetSize: e.targetSize,
        targetMtimeMs: e.targetMtimeMs,
      }));
      outcomes = await applyRestore(
        {
          realRoot: ctx.realRoot,
          filesDir: ctx.filesDir,
          entries,
          notIgnored: ctx.notIgnored,
          linked: ctx.linked,
          progress: (done, bytesDone) => {
            r.progress = { done, total: entries.length, bytesDone, bytesTotal: r.progress?.bytesTotal ?? 0 };
          },
        },
        io,
      );
    } catch {
      // applyRestore isolates each file; only a bug ends up here. Entries without an outcome count as failed.
      for (const e of selected) {
        if (!outcomes.has(e.i)) outcomes.set(e.i, { result: "failed", reason: "write-failed" });
      }
    }
    const counts = { new: 0, overwritten: 0, skipped: 0, failed: 0 };
    const failures: { path: string; reason: RestoreFailure }[] = [];
    const logFiles = r.entries.map((e) => {
      const o = outcomes.get(e.i);
      if (o?.result === "new") counts.new++;
      else if (o?.result === "overwritten") counts.overwritten++;
      else if (o?.result === "failed") {
        counts.failed++;
        failures.push({ path: e.path, reason: o.reason });
      } else counts.skipped++;
      if (o?.result === "failed") return { path: e.path, result: "failed", reason: o.reason };
      if (o) return { path: e.path, result: o.result };
      const reason =
        e.marker === "refused"
          ? `refused:${e.code ?? "bad-path"}`
          : e.marker === "new" || e.marker === "overwrite"
            ? "not-ticked"
            : e.marker;
      return { path: e.path, result: "skipped", reason };
    });
    const logged = await opts.log.append({
      time: opts.now().toISOString(),
      phase: "end",
      restoreId,
      project: r.project,
      backupId: r.backupId,
      counts,
      files: logFiles,
    });
    r.result = {
      written: counts.new,
      overwritten: counts.overwritten,
      skipped: counts.skipped,
      failed: counts.failed,
      failures: failures.slice(0, FAILURES_SHOWN),
      logNotice: logged ? null : LOG_NOTICE,
    };
    r.progress = null;
    r.state = "done";
  }

  return {
    isActive,
    status,
    startReview,
    getReview(id: string): RestoreReview | null {
      const r = find(id);
      return r ? snapshot(r) : null;
    },
    files,
    apply,
  };
}

export type RestoreService = ReturnType<typeof createRestoreService>;
