// #68: fixtures for the automatic backup tests. They reuse the #63/#67 helpers (real git repositories and
// backup folders inside a temp folder, injected clock). Names to match:
//   src/server/backup/scheduler.ts  createAutoBackupScheduler({ service, settings, registry, now, setInterval,
//     clearInterval, clearTimeout, setTimeout }) -> { start(), stop(), poke(), tick() }; dueProjects(input, now)
//   src/server/backup/service.ts    createBackupService({ ..., fs?, otherActive? }) gains startAuto(projectIds)
//   src/server/settings.ts          setAutoBackup({ enabled, frequency, folder, keep })
//   createApp option `scheduler` ({ poke() })
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { Context } from "hono";
import { createApp } from "../../src/server/app.ts";
import { createBackupLog } from "../../src/server/backup/backup-log.ts";
import { type CopyFs, realCopyFs } from "../../src/server/backup/copy.ts";
import { createAutoBackupScheduler } from "../../src/server/backup/scheduler.ts";
import { createBackupService } from "../../src/server/backup/service.ts";
import { createGhRunner } from "../../src/server/github/gh.ts";
import { createRegistry } from "../../src/server/registry.ts";
import { realRestoreFs } from "../../src/server/restore/apply.ts";
import { createRestoreLog } from "../../src/server/restore/restore-log.ts";
import { createRestoreService } from "../../src/server/restore/service.ts";
import { base, type Harness, harness, type Json, json, P, post, STAMP, uniq } from "./backup-app.ts";
import { noGh } from "./gh.ts";
import { type Forged, forgeBackup } from "./restore-app.ts";

export * from "./backup-app.ts";
export { forgeBackup } from "./restore-app.ts";

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;

/** Waits until `cond` holds (default 30 s). */
export async function until(cond: () => boolean | Promise<boolean>, what: string, ms = 30_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await cond())) {
    assert.ok(Date.now() < end, `timed out waiting for: ${what}`);
    await sleep(15);
  }
}

/** Holds the first "wx" open below `root` until released; `reached` resolves when it is held. */
export function createGate() {
  let held: { root: string } | null = null;
  let release!: () => void;
  let reachedResolve!: () => void;
  let open: Promise<void> = Promise.resolve();
  let reached: Promise<void> = Promise.resolve();
  const fsGate: CopyFs = {
    ...realCopyFs,
    async open(p, flags) {
      if (flags === "wx" && held && p.startsWith(held.root)) {
        reachedResolve();
        held = null;
        await open;
      }
      return realCopyFs.open(p, flags);
    },
  };
  return {
    fs: fsGate,
    hold(root: string) {
      held = { root };
      open = new Promise<void>((r) => {
        release = r;
      });
      reached = new Promise<void>((r) => {
        reachedResolve = r;
      });
    },
    get reached() {
      return reached;
    },
    release: () => release(),
  };
}

/** A CopyFs whose file writes below `root` fail with the given code. */
export function failingFs(root: string, code: string): CopyFs {
  return {
    ...realCopyFs,
    async open(p, flags) {
      if (flags === "wx" && p.startsWith(root)) {
        throw Object.assign(new Error(code), { code });
      }
      return realCopyFs.open(p, flags);
    },
  };
}

export function fakeTimers() {
  const t = {
    timeouts: [] as { fn: () => void; ms: number; handle: object }[],
    intervals: [] as { fn: () => void; ms: number; handle: object }[],
    cleared: [] as object[],
    setTimeout: (fn: () => void, ms: number) => {
      const handle = { kind: "timeout" };
      t.timeouts.push({ fn, ms, handle });
      return handle;
    },
    setInterval: (fn: () => void, ms: number) => {
      const handle = { kind: "interval" };
      t.intervals.push({ fn, ms, handle });
      return handle;
    },
    clearTimeout: (h: object) => void t.cleared.push(h),
    clearInterval: (h: object) => void t.cleared.push(h),
  };
  return t;
}

export interface AHarness extends Harness {
  autoRoot: string;
  scheduler: ReturnType<typeof createAutoBackupScheduler>;
  timers: ReturnType<typeof fakeTimers>;
  restoreActive: { on: boolean };
  work: string;
  pokes: { n: number };
  /** The folder of project "story". */
  project: string;
}

export type AutoOpts = Parameters<typeof harness>[0] & { fs?: CopyFs; autoRootExists?: boolean };

export function aharness(opts: AutoOpts = {}): AHarness {
  const h = harness(opts);
  const work = path.dirname(path.dirname(h.settingsFile));
  const autoRoot = path.join(base, `auto-${uniq()}`);
  if (opts.autoRootExists !== false) fs.mkdirSync(autoRoot, { recursive: true });
  const registry = createRegistry(path.join(work, "projects.json"));
  const clock = () => new Date(h.clock.now);
  const restoreActive = { on: false };
  const real = createGhRunner({ command: "git" });
  const service = createBackupService({
    registry,
    settings: h.settings,
    git: real,
    log: createBackupLog(h.logFile),
    now: clock,
    repoRoot: path.join(work, "headquarters-root"),
    otherActive: () => restoreActive.on,
    ...(opts.large !== undefined ? { largeBackupBytes: opts.large } : {}),
    ...(opts.fs ? { fs: opts.fs } : {}),
  } as never);
  const restore = createRestoreService({
    registry,
    settings: h.settings,
    git: real,
    log: createRestoreLog(path.join(work, "data", "restores.jsonl")),
    now: clock,
    repoRoot: path.join(work, "headquarters-root"),
    backupActive: () => service.isRunActive(),
    fs: realRestoreFs,
  } as never);
  const timers = fakeTimers();
  const scheduler = createAutoBackupScheduler({
    service,
    settings: h.settings,
    registry,
    now: clock,
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
  } as never);
  const pokes = { n: 0 };
  const app = createApp({
    port: () => P,
    ui: async (c: Context) => c.html("<h1>Headquarters</h1>"),
    registry,
    gh: noGh,
    settings: h.settings,
    backup: service,
    restore,
    scheduler: {
      poke: () => {
        pokes.n++;
        return scheduler.poke();
      },
    },
  } as never);
  return {
    ...h,
    app,
    service,
    autoRoot,
    scheduler,
    timers,
    restoreActive,
    work,
    pokes,
    project: h.projects[0]?.folder as string,
  };
}

export const AUTO_DEFAULTS = { enabled: true, frequency: "daily" as const, keep: 5 };
export async function enableAuto(
  h: AHarness,
  over: Partial<{ enabled: boolean; frequency: string; folder: string | null; keep: number }> = {},
): Promise<void> {
  await h.settings.setAutoBackup({ ...AUTO_DEFAULTS, folder: h.autoRoot, ...over } as never);
}

/** Stamp and ISO time of a backup `ms` before the harness clock. */
export function agoStamp(h: Harness, ms: number): { stamp: string; createdAt: string } {
  const d = new Date(h.clock.now.getTime() - ms);
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  const stamp = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  return { stamp, createdAt: d.toISOString() };
}

/** Writes a complete backup into the automatic folder by hand. */
export function forgeAuto(
  h: AHarness,
  opts: { stamp?: string; createdAt?: string; kind?: "manual" | "auto"; project?: string; entries?: Forged[] } = {},
): string {
  return forgeBackup({ ...h, backupRoot: h.autoRoot }, opts.entries ?? [{ path: "previews/old.png" }], {
    stamp: opts.stamp ?? STAMP,
    kind: opts.kind ?? "auto",
    ...(opts.createdAt ? { createdAt: opts.createdAt } : {}),
    ...(opts.project ? { project: opts.project } : {}),
  });
}
/** A valid automatic backup made `ms` before the clock. */
export function forgeAutoAgo(h: AHarness, ms: number, project = "story"): { stamp: string; dir: string } {
  const { stamp, createdAt } = agoStamp(h, ms);
  return { stamp, dir: forgeAuto(h, { stamp, createdAt, project }) };
}

export const autoIds = (h: AHarness, project = "story"): string[] => {
  const d = path.join(h.autoRoot, project);
  return fs.existsSync(d) ? fs.readdirSync(d).sort() : [];
};
export const logLines = (h: Harness): Json[] =>
  fs.existsSync(h.logFile)
    ? fs
        .readFileSync(h.logFile, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];

/** Waits until no run holds the lock. */
export async function settle(h: AHarness): Promise<void> {
  await sleep(40);
  await until(() => !h.service.isRunActive(), "the run to end");
}
/** One scheduler tick, then wait for the run it may have started. */
export async function tickAndSettle(h: AHarness): Promise<void> {
  await h.scheduler.tick();
  await settle(h);
}
export async function startAutoAndSettle(h: AHarness, ids = ["story"]): Promise<Json> {
  const r = await h.service.startAuto(ids);
  await settle(h);
  return r;
}
export const backupStatus = async (h: Harness): Promise<Json> =>
  json(await h.app.request("/api/backup", { headers: { Host: `127.0.0.1:${P}` } }));
export { post };
