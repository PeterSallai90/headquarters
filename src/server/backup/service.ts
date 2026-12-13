// The backup service (#63): the one run lock, the run state machine, the large-backup confirmation and
// the retention question. A run lives in memory and goes on in the background (all I/O is async, so the
// page stays responsive). #68 adds its scheduler to this same service, so manual and automatic runs never
// overlap. Nothing here writes to a managed project.
import crypto from "node:crypto";
import type {
  BackupErrorCode,
  BackupPreview,
  BackupProjectProgress,
  BackupRun,
  BackupStatus,
  GroupTotal,
  IncludeCategory,
  SkipReason,
} from "../../shared/api.ts";
import {
  ALWAYS_INCLUDED,
  CATEGORY_LABELS,
  EXCLUSIONS,
  KEEP_BACKUPS,
  LARGE_BACKUP_BYTES,
} from "../../shared/backup-rules.ts";
import type { GhRunner } from "../github/gh.ts";
import { isProjectId, type RegisteredProject, type Registry } from "../registry.ts";
import type { SettingsStore } from "../settings.ts";
import type { BackupLog } from "./backup-log.ts";
import { type CopyFs, copyBackup, realCopyFs } from "./copy.ts";
import { checkBackupFolder } from "./folder-check.ts";
import type { Manifest } from "./manifest.ts";
import { type ScanResult, scanProject } from "./scan.ts";
import { listBackups, type RemoveOutcome, removeBackup } from "./store.ts";

export interface BackupServiceOptions {
  registry: Registry;
  settings: SettingsStore;
  git: GhRunner;
  log: BackupLog;
  /** The clock; its local time makes the dated folder name. */
  now: () => Date;
  repoRoot: string;
  /** Tests: a small limit for the large-backup confirmation. */
  largeBackupBytes?: number;
  /** Tests: how long a run waits for the owner's answer. */
  confirmTimeoutMs?: number;
  /** Tests: the file system calls of the copy (default: the real ones). */
  fs?: CopyFs;
  /** True while another feature holds the lock (a restore, #67): a run or a prune then answers 409. */
  otherActive?: () => boolean;
}

export const ERROR_MESSAGES: Record<BackupErrorCode, string> = {
  "folder-not-found": "The project folder was not found.",
  "not-a-repo": "The project folder is not a git repository.",
  "git-missing": "Git was not found. Install Git and try again.",
  "git-failed": "Git could not list the files of this project.",
  "too-many-files": "This project has too many files to back up (more than 200,000).",
  "backup-folder-unreachable": "The backup folder cannot be reached.",
  "backup-folder-not-allowed": "The backup folder cannot be used for this project.",
  "disk-full": "The backup folder is full.",
  "write-failed": "Writing to the backup folder failed.",
  exists: "A backup with this time already exists. Try again in a moment.",
};
const COPY_FAILURES = new Set<BackupErrorCode>([
  "backup-folder-unreachable",
  "backup-folder-not-allowed",
  "disk-full",
  "write-failed",
]);
const LOG_NOTICE = "The local backup log could not be written.";
const SKIPPED_SHOWN = 200;
const PATHS_SHOWN = 500;
const KEPT_RUNS = 10;
const CONFIRM_WAIT_MS = 15 * 60 * 1000;

const pad = (n: number, width = 2) => String(n).padStart(width, "0");
/** The dated folder name: local time, YYYY-MM-DD_HHMMSS. */
export function backupIdOf(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

interface Run {
  id: string;
  state: BackupRun["state"];
  large: GroupTotal | null;
  projects: BackupProjectProgress[];
  skipped: Map<string, { path: string; reason: SkipReason }[]>;
  decide: ((proceed: boolean) => void) | null;
}

export type StartOutcome =
  | { ok: true; runId: string }
  | { ok: false; status: 400 | 409; code: string; message: string };
export type ConfirmOutcome = { ok: true; run: BackupRun } | { ok: false; status: 404 | 409 };

const sum = (files: { size: number }[]): GroupTotal => ({
  files: files.length,
  bytes: files.reduce((n, f) => n + f.size, 0),
});

export function createBackupService(opts: BackupServiceOptions) {
  const io = opts.fs ?? realCopyFs;
  const largeBytes = opts.largeBackupBytes ?? LARGE_BACKUP_BYTES;
  const waitMs = opts.confirmTimeoutMs ?? CONFIRM_WAIT_MS;
  const runs = new Map<string, Run>();
  let active: Run | null = null;
  /** True from the first line of start() until it has returned: the lock is taken before any await. */
  let starting = false;

  const snapshot = (run: Run): BackupRun => ({
    runId: run.id,
    state: run.state,
    large: run.large ? { ...run.large } : null,
    projects: run.projects.map((p) => ({
      ...p,
      result: p.result
        ? {
            ...p.result,
            skipped: (run.skipped.get(p.id) ?? []).slice(0, SKIPPED_SHOWN),
            skippedCount: (run.skipped.get(p.id) ?? []).length,
          }
        : null,
      error: p.error ? { ...p.error } : null,
      prune: p.prune ? { ...p.prune } : null,
    })),
  });

  async function logLine(
    p: BackupProjectProgress,
    result: string,
    extra?: Partial<Manifest["totals"]>,
    backupId?: string,
  ) {
    const ok = await opts.log.append({
      time: opts.now().toISOString(),
      action: "backup",
      project: p.id,
      backupId: backupId ?? null,
      result,
      files: extra?.files ?? 0,
      bytes: extra?.bytes ?? 0,
      skipped: extra?.skipped ?? 0,
    });
    if (!ok) p.notice = LOG_NOTICE;
  }

  function finishRuns() {
    for (const [id, r] of runs) {
      if (runs.size <= KEPT_RUNS) break;
      if (r !== active && (r.state === "done" || r.state === "cancelled")) runs.delete(id);
    }
  }

  async function execute(run: Run, entries: RegisteredProject[], backupRoot: string): Promise<void> {
    const scans = new Map<string, ScanResult>();
    /** The dated folder this run created and has not finished yet; never a folder that already existed. */
    let unfinished: string | null = null;
    try {
      run.state = "scanning";
      for (const entry of entries) {
        const p = run.projects.find((x) => x.id === entry.id) as BackupProjectProgress;
        p.state = "scanning";
        const scan = await scanProject(entry, { git: opts.git });
        if (!scan.ok) {
          p.state = "failed";
          p.error = { code: scan.code, message: ERROR_MESSAGES[scan.code] };
          await logLine(p, `failed:${scan.code}`);
          continue;
        }
        scans.set(entry.id, scan);
        p.filesTotal = scan.files.length;
        p.bytesTotal = sum(scan.files).bytes;
        p.state = "waiting";
      }
      const total = [...scans.values()].reduce((n, s) => n + sum(s.files).bytes, 0);
      if (total > largeBytes) {
        const files = [...scans.values()].reduce((n, s) => n + s.files.length, 0);
        const proceed = await new Promise<boolean>((resolve) => {
          const timer = setTimeout(() => resolve(false), waitMs);
          timer.unref();
          run.large = { files, bytes: total };
          run.decide = (b) => {
            clearTimeout(timer);
            run.decide = null;
            resolve(b);
          };
          run.state = "confirm";
        });
        if (!proceed) {
          // Log first: the page sees "cancelled" only when the log lines are written.
          for (const p of run.projects) if (p.state === "waiting") await logLine(p, "cancelled");
          cancel(run);
          return;
        }
      }
      run.state = "copying";
      for (const entry of entries) {
        const p = run.projects.find((x) => x.id === entry.id) as BackupProjectProgress;
        const scan = scans.get(entry.id);
        if (!scan) continue;
        if (scan.files.length === 0) {
          p.state = "nothing";
          await logLine(p, "nothing");
          continue;
        }
        p.state = "copying";
        const created = opts.now();
        const backupId = backupIdOf(created);
        const manifest: Omit<Manifest, "files" | "skipped" | "totals"> = {
          format: "headquarters-backup",
          version: 1,
          kind: "manual",
          project: entry.id,
          backupId,
          createdAt: created.toISOString(),
          rules: { excluded: EXCLUSIONS.map((e) => e.rule), alwaysIncluded: ALWAYS_INCLUDED.map((e) => e.pattern) },
          excluded: scan.excluded.map((e) => ({ path: e.path, rule: e.rule })),
        };
        const out = await copyBackup(
          {
            realRoot: scan.realRoot,
            files: scan.files,
            backupRoot,
            projectId: entry.id,
            backupId,
            manifest,
            skipped: scan.skipped,
            onCreated: (folder) => {
              unfinished = folder;
            },
            progress: (filesDone, bytesDone) => {
              p.filesDone = filesDone;
              p.bytesDone = bytesDone;
            },
          },
          io,
        );
        unfinished = null;
        if (!out.ok) {
          p.state = "failed";
          const tail = !COPY_FAILURES.has(out.code)
            ? ""
            : out.cleaned
              ? " The unfinished copy was removed."
              : " The unfinished copy could not be removed; delete the newest folder of this project in the backup folder by hand.";
          p.error = { code: out.code, message: `${ERROR_MESSAGES[out.code]}${tail}` };
          await logLine(p, `failed:${out.code}`);
          continue;
        }
        const m = out.manifest;
        const ignored = m.totals.bySource.ignored;
        run.skipped.set(entry.id, m.skipped);
        p.state = "done";
        p.result = {
          backupId,
          folder: out.folder,
          files: m.totals.files,
          bytes: m.totals.bytes,
          groups: {
            ignored: { ...ignored },
            alwaysIncluded: {
              files: m.totals.bySource.tracked.files + m.totals.bySource.untracked.files,
              bytes: m.totals.bySource.tracked.bytes + m.totals.bySource.untracked.bytes,
            },
          },
          skipped: [],
          skippedCount: 0,
        };
        await logLine(p, m.skipped.length > 0 ? "done-with-skips" : "done", m.totals, backupId);
        const kept = (await listBackups(backupRoot, entry.id)).filter((b) => b.kind === "manual");
        const oldest = kept[kept.length - 1];
        if (kept.length > KEEP_BACKUPS && oldest) p.prune = { backupId: oldest.backupId, createdAt: oldest.createdAt };
      }
      run.state = "done";
    } catch {
      if (unfinished !== null) {
        await io.rm(unfinished, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
      }
      for (const p of run.projects) {
        if (p.state === "waiting" || p.state === "scanning" || p.state === "copying") {
          p.state = "failed";
          p.error = { code: "write-failed", message: "The backup stopped unexpectedly." };
          await logLine(p, "failed:write-failed").catch(() => {});
        }
      }
      run.state = "done";
    } finally {
      if (active === run) active = null;
      finishRuns();
    }
  }

  /** Marks a run that waits for an answer as cancelled and frees the lock at once. */
  function cancel(run: Run) {
    run.state = "cancelled";
    run.large = null;
    for (const p of run.projects) {
      if (p.state === "waiting" || p.state === "scanning" || p.state === "copying") p.state = "cancelled";
    }
    if (active === run) active = null;
  }

  async function start(body: { projects: string[] }): Promise<StartOutcome> {
    // Checked before any await, like `starting`, so a restore that begins at the same moment cannot slip in.
    if (opts.otherActive?.()) {
      return {
        ok: false,
        status: 409,
        code: "restore-active",
        message: "A restore is running. Try again when it has finished.",
      };
    }
    if (starting || (active && active.state !== "confirm")) {
      return {
        ok: false,
        status: 409,
        code: "run-active",
        message: "A backup is already running. Try again when it has finished.",
      };
    }
    starting = true;
    try {
      return await startChecked(body);
    } finally {
      starting = false;
    }
  }

  async function startChecked(body: { projects: string[] }): Promise<StartOutcome> {
    const bad = (code: string, message: string, status: 400 | 409 = 400): StartOutcome => ({
      ok: false,
      status,
      code,
      message,
    });
    const stored = await opts.settings.read();
    if (stored.backupFolder === null) {
      return bad("no-folder", "No backup folder is set. Choose one in Settings first.");
    }
    const state = await opts.registry.reload();
    const checked = await checkBackupFolder(
      stored.backupFolder,
      { registry: state, repoRoot: opts.repoRoot, otherFolders: [] },
      { probeWrite: true },
    );
    if (!checked.ok) return { ok: false, status: 400, code: checked.code, message: checked.message };
    if (!state.ok) return bad("invalid", "The project list cannot be read.");
    const entries: RegisteredProject[] = [];
    for (const id of body.projects) {
      const found = state.projects.find((p) => p.id === id);
      if (!found || !isProjectId(id)) return bad("invalid", "The request is not valid.");
      entries.push(found);
    }
    // The pause for a large backup does not block the next run: a new run replaces the waiting one.
    // A run that went on while we checked (it was answered meanwhile) keeps the lock.
    if (active && active.state !== "confirm")
      return bad("run-active", "A backup is already running. Try again when it has finished.", 409);
    if (active) {
      active.decide?.(false);
      active = null;
    }
    const run: Run = {
      id: crypto.randomUUID(),
      state: "scanning",
      large: null,
      skipped: new Map(),
      decide: null,
      projects: entries.map((e) => ({
        id: e.id,
        name: e.name,
        state: "waiting",
        filesTotal: 0,
        filesDone: 0,
        bytesTotal: 0,
        bytesDone: 0,
        result: null,
        error: null,
        prune: null,
        notice: null,
      })),
    };
    runs.set(run.id, run);
    active = run;
    void execute(run, entries, checked.real);
    return { ok: true, runId: run.id };
  }

  return {
    isRunActive: () => active !== null || starting,

    start,

    getRun(runId: string): BackupRun | null {
      const run = runs.get(runId);
      return run ? snapshot(run) : null;
    },

    confirm(runId: string, proceed: boolean): ConfirmOutcome {
      const run = runs.get(runId);
      if (!run) return { ok: false, status: 404 };
      if (run.state !== "confirm" || !run.decide) return { ok: false, status: 409 };
      run.decide(proceed);
      return { ok: true, run: snapshot(run) };
    },

    async status(): Promise<BackupStatus> {
      const stored = await opts.settings.read();
      const state = await opts.registry.reload();
      let problem: string | null = stored.notice;
      if (stored.backupFolder !== null) {
        const r = await checkBackupFolder(
          stored.backupFolder,
          { registry: state, repoRoot: opts.repoRoot, otherFolders: [] },
          { probeWrite: false },
        );
        if (!r.ok) problem = r.message;
      }
      const projects: BackupStatus["projects"] = [];
      if (state.ok) {
        for (const p of state.projects) {
          const manual =
            stored.backupFolder === null
              ? []
              : (await listBackups(stored.backupFolder, p.id)).filter((b) => b.kind === "manual");
          projects.push({
            id: p.id,
            name: p.name,
            lastBackup: manual[0]?.createdAt ?? null,
            backups: manual.length,
            problem: p.folderState.found ? null : p.folderState.message,
          });
        }
      }
      return { folder: { set: stored.backupFolder !== null, problem }, activeRun: active?.id ?? null, projects };
    },

    /** What a backup of one project would contain, without copying anything. null: no such project. */
    async preview(id: string): Promise<BackupPreview | null> {
      const state = await opts.registry.reload();
      if (!state.ok) return { ok: false, code: "folder-not-found", message: "The project list cannot be read." };
      const project = state.projects.find((p) => p.id === id);
      if (!project) return null;
      const scan = await scanProject(project, { git: opts.git });
      if (!scan.ok) return { ok: false, code: scan.code, message: ERROR_MESSAGES[scan.code] };
      const ignoredFiles = scan.files.filter((f) => f.source === "ignored");
      const others = scan.files.filter((f) => f.source !== "ignored");
      const entries = new Map<string, GroupTotal>();
      for (const f of ignoredFiles) {
        const e = entries.get(f.entry ?? f.rel) ?? { files: 0, bytes: 0 };
        e.files++;
        e.bytes += f.size;
        entries.set(f.entry ?? f.rel, e);
      }
      const categories = (Object.keys(CATEGORY_LABELS) as IncludeCategory[]).map((category) => {
        const mine = others.filter((f) => f.category === category);
        return {
          category,
          label: CATEGORY_LABELS[category],
          ...sum(mine),
          tracked: mine.filter((f) => f.source === "tracked").length,
          untracked: mine.filter((f) => f.source === "untracked").length,
        };
      });
      return {
        ok: true,
        ignored: { ...sum(ignoredFiles), entries: [...entries].map(([p, t]) => ({ path: p, ...t })) },
        alwaysIncluded: { ...sum(others), categories, paths: others.slice(0, PATHS_SHOWN).map((f) => f.rel) },
        excluded: scan.excluded.slice(0, SKIPPED_SHOWN),
        excludedCount: scan.excluded.length,
        skipped: scan.skipped.slice(0, SKIPPED_SHOWN),
        skippedCount: scan.skipped.length,
        totals: sum(scan.files),
      };
    },

    /** The owner said yes to "Remove the backup of <date>?". */
    async prune(projectId: string, backupId: unknown): Promise<RemoveOutcome> {
      if (opts.otherActive?.()) return { ok: false, status: 409, code: "restore-active" };
      const stored = await opts.settings.read();
      if (stored.backupFolder === null) return { ok: false, status: 400, code: "no-folder" };
      const state = await opts.registry.reload();
      if (!state.ok || !state.projects.some((p) => p.id === projectId))
        return { ok: false, status: 404, code: "not-found" };
      const checked = await checkBackupFolder(
        stored.backupFolder,
        { registry: state, repoRoot: opts.repoRoot, otherFolders: [] },
        { probeWrite: false },
      );
      if (!checked.ok) return { ok: false, status: 400, code: checked.code };
      const r = await removeBackup(checked.real, projectId, backupId, {
        isRunActive: () => active !== null || starting || (opts.otherActive?.() ?? false),
      });
      if (r.ok) {
        await opts.log.append({
          time: opts.now().toISOString(),
          action: "prune",
          project: projectId,
          backupId: backupId as string,
          result: "removed",
          files: null,
          bytes: null,
          skipped: null,
        });
      }
      return r;
    },
  };
}

export type BackupService = ReturnType<typeof createBackupService>;
