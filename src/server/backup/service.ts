// The backup service (#63, #68): the one run lock shared by manual runs, automatic runs and restores, the run
// state machine, the large-backup confirmation and the retention question. A run lives in memory and goes on
// in the background (all I/O is async, so the page stays responsive). The scheduler (scheduler.ts) starts
// automatic runs through startAuto(). Nothing here writes to a managed project.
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
  AUTO_FREQUENCIES,
  CATEGORY_LABELS,
  EXCLUSIONS,
  KEEP_BACKUPS,
  LARGE_BACKUP_BYTES,
} from "../../shared/backup-rules.ts";
import type { GhRunner } from "../github/gh.ts";
import { isProjectId, type RegisteredProject, type Registry } from "../registry.ts";
import { AUTO_NOTICE, SETTINGS_NOTICE, type SettingsStore } from "../settings.ts";
import type { BackupLog } from "./backup-log.ts";
import { type CopyFs, copyBackup, realCopyFs } from "./copy.ts";
import { checkBackupFolder, folderContext } from "./folder-check.ts";
import type { Manifest } from "./manifest.ts";
import { type ScanResult, scanProject } from "./scan.ts";
import { listBackups, pruneAutoBackups, type RemoveOutcome, removeBackup, type StoredBackup } from "./store.ts";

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
/** The lists of automatic backups are read again when older than this (ADR 0007 rule 18, plan risks). */
const AUTO_LIST_TTL_MS = 60 * 1000;
const AUTO_UNREACHABLE = "The automatic backup folder cannot be reached.";

const pad = (n: number, width = 2) => String(n).padStart(width, "0");
/** The dated folder name: local time, YYYY-MM-DD_HHMMSS. */
export function backupIdOf(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

interface Run {
  id: string;
  kind: "manual" | "auto";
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
export type StartAutoOutcome =
  | { ok: true; runId: string }
  | { ok: false; status: 400 | 409; code: "busy" | "no-folder" | "invalid"; message: string };
/** What the scheduler needs to know about one project (ADR 0007 rule 18). */
export interface AutoTimes {
  lastAuto: Date | null;
  lastAttempt: Date | null;
}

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
  /** True from the first line of start() or startAuto() until it has returned: the lock is taken before any await. */
  let starting = false;
  let startingKind: "manual" | "auto" = "manual";
  /** Why the last automatic run of a project failed (one sentence, no path); cleared by its next success. */
  const autoFailures = new Map<string, string>();
  /** When an automatic run of a project last failed or found nothing (the next try is one interval later). */
  const lastAttempts = new Map<string, Date>();
  const autoLists = new Map<string, { at: number; list: StoredBackup[] }>();

  /** The complete automatic backups of a project in a checked real folder, newest first, read at most once a minute. */
  async function autoList(root: string, projectId: string): Promise<StoredBackup[]> {
    const key = `${root}\0${projectId}`;
    const hit = autoLists.get(key);
    if (hit && Date.now() - hit.at < AUTO_LIST_TTL_MS) return hit.list;
    const list = (await listBackups(root, projectId)).filter((b) => b.kind === "auto");
    autoLists.set(key, { at: Date.now(), list });
    return list;
  }
  const forgetAutoLists = () => autoLists.clear();

  const snapshot = (run: Run): BackupRun => ({
    runId: run.id,
    kind: run.kind,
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
    run: Run,
    p: BackupProjectProgress,
    result: string,
    extra?: Partial<Manifest["totals"]>,
    backupId?: string,
  ) {
    const ok = await opts.log.append({
      time: opts.now().toISOString(),
      kind: run.kind,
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

  /** Notes the end of an automatic project run: a failure sentence and the time, or neither after a success. */
  function noteAuto(run: Run, p: BackupProjectProgress, outcome: "done" | "nothing" | "failed") {
    if (run.kind !== "auto") return;
    if (outcome === "done") {
      autoFailures.delete(p.id);
      lastAttempts.delete(p.id);
      return;
    }
    lastAttempts.set(p.id, opts.now());
    if (outcome === "failed" && p.error) autoFailures.set(p.id, ERROR_MESSAGES[p.error.code] ?? p.error.message);
    else autoFailures.delete(p.id);
  }

  async function execute(
    run: Run,
    entries: RegisteredProject[],
    backupRoot: string,
    keep: number | null = null,
  ): Promise<void> {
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
          noteAuto(run, p, "failed");
          await logLine(run, p, `failed:${scan.code}`);
          continue;
        }
        scans.set(entry.id, scan);
        p.filesTotal = scan.files.length;
        p.bytesTotal = sum(scan.files).bytes;
        p.state = "waiting";
      }
      const total = [...scans.values()].reduce((n, s) => n + sum(s.files).bytes, 0);
      // An automatic run never asks the owner anything (rule 19).
      if (run.kind === "manual" && total > largeBytes) {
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
          for (const p of run.projects) if (p.state === "waiting") await logLine(run, p, "cancelled");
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
          noteAuto(run, p, "nothing");
          await logLine(run, p, "nothing");
          continue;
        }
        p.state = "copying";
        const created = opts.now();
        const backupId = backupIdOf(created);
        const manifest: Omit<Manifest, "files" | "skipped" | "totals"> = {
          format: "headquarters-backup",
          version: 1,
          kind: run.kind,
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
          noteAuto(run, p, "failed");
          await logLine(run, p, `failed:${out.code}`);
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
        noteAuto(run, p, "done");
        await logLine(run, p, m.skipped.length > 0 ? "done-with-skips" : "done", m.totals, backupId);
        if (run.kind === "auto") {
          forgetAutoLists();
          // Rule 21: the only automatic deletion, after a project's copy ended done.
          if (keep !== null) await pruneAfter(p, backupRoot, keep, backupId);
          forgetAutoLists();
          continue;
        }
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
          noteAuto(run, p, "failed");
          await logLine(run, p, "failed:write-failed").catch(() => {});
        }
      }
      run.state = "done";
    } finally {
      if (active === run) active = null;
      finishRuns();
    }
  }

  /** Removes the automatic backups beyond `keep` of one project and writes one log line per removal. */
  async function pruneAfter(p: BackupProjectProgress, root: string, keep: number, justMade: string) {
    const results = await pruneAutoBackups(root, p.id, keep, justMade).catch(() => []);
    for (const r of results) {
      await opts.log.append({
        time: opts.now().toISOString(),
        kind: "auto",
        action: "prune",
        project: p.id,
        backupId: r.backupId,
        result: r.removed ? "removed" : "prune-failed",
        files: null,
        bytes: null,
        skipped: null,
      });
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
    if ((starting && startingKind === "auto") || active?.kind === "auto") {
      await logRefused(body.projects);
      return {
        ok: false,
        status: 409,
        code: "auto-active",
        message: "An automatic backup is running. Try again when it has finished.",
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
    startingKind = "manual";
    try {
      return await startChecked(body);
    } finally {
      starting = false;
    }
  }

  /** A manual start that met a running automatic backup: one log line per project asked for. */
  async function logRefused(ids: string[]) {
    for (const id of ids.filter(isProjectId)) {
      await opts.log.append({
        time: opts.now().toISOString(),
        kind: "manual",
        action: "backup",
        project: id,
        backupId: null,
        result: "refused:auto-active",
        files: null,
        bytes: null,
        skipped: null,
      });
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
      folderContext("manual", stored, state, opts.repoRoot),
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
    const run = newRun("manual", entries);
    active = run;
    void execute(run, entries, checked.real);
    return { ok: true, runId: run.id };
  }

  function newRun(kind: Run["kind"], entries: RegisteredProject[]): Run {
    const run: Run = {
      id: crypto.randomUUID(),
      kind,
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
    return run;
  }

  /**
   * Starts an automatic run for the due projects (ADR 0007 rules 19 and 20). The lock is checked and taken
   * before any await; when it is taken (a manual run, one waiting for the large-backup answer, a restore or
   * another automatic run) nothing starts and the answer is "busy". The run works on the settings it reads here.
   */
  async function startAuto(projectIds: string[], o: { logDeferred?: boolean } = {}): Promise<StartAutoOutcome> {
    if (opts.otherActive?.() || starting || active) {
      // An automatic run that is still going is not a deferral: the line would be false.
      const autoHolds = active?.kind === "auto" || (starting && startingKind === "auto");
      if (o.logDeferred && !autoHolds) {
        await opts.log.append({
          time: opts.now().toISOString(),
          kind: "auto",
          action: "backup",
          project: projectIds.find(isProjectId) ?? "",
          backupId: null,
          result: "deferred",
          files: null,
          bytes: null,
          skipped: null,
        });
      }
      return { ok: false, status: 409, code: "busy", message: "Another backup or a restore is running." };
    }
    starting = true;
    startingKind = "auto";
    try {
      const stored = await opts.settings.read();
      const folder = stored.autoBackup.folder;
      if (folder === null) {
        return { ok: false, status: 400, code: "no-folder", message: "No automatic backup folder is set." };
      }
      const state = await opts.registry.reload();
      if (!state.ok) return { ok: false, status: 400, code: "invalid", message: "The project list cannot be read." };
      const entries = projectIds
        .filter((id, i) => isProjectId(id) && projectIds.indexOf(id) === i)
        .map((id) => state.projects.find((p) => p.id === id))
        .filter((e): e is RegisteredProject => e !== undefined);
      if (entries.length === 0) return { ok: false, status: 400, code: "invalid", message: "No such project." };
      const run = newRun("auto", entries);
      // The folder is checked again before every run, with the manual folder as the one to avoid.
      const checked = await checkBackupFolder(folder, folderContext("auto", stored, state, opts.repoRoot), {
        probeWrite: true,
      });
      if (!checked.ok) {
        const unreachable = checked.code === "not-found" || checked.code === "not-a-folder";
        const code =
          unreachable || checked.code === "not-writable" ? "backup-folder-unreachable" : "backup-folder-not-allowed";
        for (const p of run.projects) {
          p.state = "failed";
          p.error = { code, message: unreachable ? ERROR_MESSAGES[code] : checked.message };
          autoFailures.set(p.id, p.error.message);
          lastAttempts.set(p.id, opts.now());
          await logLine(run, p, `failed:${code}`);
        }
        run.state = "done";
        finishRuns();
        return { ok: true, runId: run.id };
      }
      active = run;
      void execute(run, entries, checked.real, stored.autoBackup.keep);
      return { ok: true, runId: run.id };
    } finally {
      starting = false;
    }
  }

  return {
    isRunActive: () => active !== null || starting,

    start,

    startAuto,

    /** The last automatic backup and last failed attempt per project; the scheduler's input (rule 18). */
    async autoTimes(projectIds: string[]): Promise<Map<string, AutoTimes>> {
      const out = new Map<string, AutoTimes>();
      const stored = await opts.settings.read();
      let root: string | null = null;
      if (stored.autoBackup.folder !== null) {
        const state = await opts.registry.reload();
        const checked = await checkBackupFolder(
          stored.autoBackup.folder,
          folderContext("auto", stored, state, opts.repoRoot),
          { probeWrite: false },
        );
        if (checked.ok) root = checked.real;
      }
      for (const id of projectIds) {
        const newest = root === null ? undefined : (await autoList(root, id))[0];
        out.set(id, {
          lastAuto: newest ? new Date(newest.createdAt) : null,
          lastAttempt: lastAttempts.get(id) ?? null,
        });
      }
      return out;
    },

    /** The lists of automatic backups are read again at the next use (after a settings save). */
    forgetAutoLists,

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
      let problem: string | null = stored.notice?.includes(SETTINGS_NOTICE) ? SETTINGS_NOTICE : null;
      if (stored.backupFolder !== null) {
        const r = await checkBackupFolder(stored.backupFolder, folderContext("manual", stored, state, opts.repoRoot), {
          probeWrite: false,
        });
        if (!r.ok) problem = r.message;
      }
      let autoProblem: string | null = stored.notice?.includes(AUTO_NOTICE) ? AUTO_NOTICE : null;
      let autoRoot: string | null = null;
      if (stored.autoBackup.folder !== null) {
        const r = await checkBackupFolder(
          stored.autoBackup.folder,
          folderContext("auto", stored, state, opts.repoRoot),
          { probeWrite: false },
        );
        if (r.ok) autoRoot = r.real;
        else autoProblem = r.code === "not-found" || r.code === "not-a-folder" ? AUTO_UNREACHABLE : r.message;
      }
      const projects: BackupStatus["projects"] = [];
      let next: Date | null = null;
      if (state.ok) {
        const hours = AUTO_FREQUENCIES.find((f) => f.value === stored.autoBackup.frequency)?.hours ?? 24;
        for (const p of state.projects) {
          const manual =
            stored.backupFolder === null
              ? []
              : (await listBackups(stored.backupFolder, p.id)).filter((b) => b.kind === "manual");
          const auto = autoRoot === null ? [] : await autoList(autoRoot, p.id);
          const lastAuto = auto[0] ? new Date(auto[0].createdAt) : null;
          const attempt = lastAttempts.get(p.id) ?? null;
          const dueAt = dueTime(lastAuto, attempt, hours, opts.now());
          if (next === null || dueAt < next) next = dueAt;
          projects.push({
            id: p.id,
            name: p.name,
            lastBackup: manual[0]?.createdAt ?? null,
            backups: manual.length,
            problem: p.folderState.found ? null : p.folderState.message,
            lastAutoBackup: auto[0]?.createdAt ?? null,
            autoBackups: auto.length,
            autoFailure: autoFailures.get(p.id) ?? null,
          });
        }
      }
      const canRun = stored.autoBackup.enabled && autoProblem === null;
      return {
        folder: { set: stored.backupFolder !== null, problem },
        activeRun: active?.id ?? null,
        activeKind: active?.kind ?? (starting ? startingKind : null),
        auto: {
          enabled: stored.autoBackup.enabled,
          problem: autoProblem,
          nextCheck: canRun && next !== null ? next.toISOString() : null,
        },
        projects,
      };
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
        folderContext("manual", stored, state, opts.repoRoot),
        { probeWrite: false },
      );
      if (!checked.ok) return { ok: false, status: 400, code: checked.code };
      const r = await removeBackup(checked.real, projectId, backupId, {
        isRunActive: () => active !== null || starting || (opts.otherActive?.() ?? false),
      });
      if (r.ok) {
        await opts.log.append({
          time: opts.now().toISOString(),
          kind: "manual",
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

/** When a project's next automatic backup is due: one interval after the later of its last backup and attempt. */
export function dueTime(lastAuto: Date | null, lastAttempt: Date | null, hours: number, now: Date): Date {
  if (lastAuto === null && lastAttempt === null) return now;
  const last = lastAuto === null ? 0 : Math.min(lastAuto.getTime(), now.getTime());
  return new Date(Math.max(last, lastAttempt?.getTime() ?? 0) + hours * 3_600_000);
}

export type BackupService = ReturnType<typeof createBackupService>;
