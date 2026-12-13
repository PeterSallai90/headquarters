// The automatic backup scheduler (#68, ADR 0007 rule 18). One in-memory timer pair that runs only while the
// server runs: a first check 10 seconds after the server listens, then one every minute against the wall clock
// (so sleep and clock changes cannot stretch a timer), and one at once after the settings are saved.
// It decides which projects are due and hands them to the backup service in one run; the service owns the
// lock, the run and the deletion.
import { AUTO_FREQUENCIES, type AutoFrequency } from "../../shared/backup-rules.ts";
import type { Registry } from "../registry.ts";
import type { SettingsStore } from "../settings.ts";
import type { BackupService } from "./service.ts";

export const FIRST_CHECK_MS = 10_000;
export const CHECK_EVERY_MS = 60_000;

export interface DueInput {
  enabled: boolean;
  frequency: AutoFrequency;
  projects: { id: string; lastAuto: Date | null; lastAttempt: Date | null }[];
}

/**
 * The projects that are due now, in the given (registry) order. A project is due when
 * now >= max(min(last automatic backup, now), last attempt) + the frequency; a missing time counts as long ago,
 * and a last backup in the future counts as now. Three missed intervals still give one entry, so one catch-up run.
 */
export function dueProjects(input: DueInput, now: Date): string[] {
  if (!input.enabled) return [];
  const hours = AUTO_FREQUENCIES.find((f) => f.value === input.frequency)?.hours;
  if (hours === undefined) return [];
  const interval = hours * 3_600_000;
  return input.projects
    .filter((p) => {
      if (p.lastAuto === null && p.lastAttempt === null) return true;
      const last = p.lastAuto === null ? Number.NEGATIVE_INFINITY : Math.min(p.lastAuto.getTime(), now.getTime());
      const attempt = p.lastAttempt === null ? Number.NEGATIVE_INFINITY : p.lastAttempt.getTime();
      return now.getTime() >= Math.max(last, attempt) + interval;
    })
    .map((p) => p.id);
}

export interface SchedulerOptions {
  service: Pick<BackupService, "startAuto" | "autoTimes" | "forgetAutoLists">;
  settings: SettingsStore;
  registry: Registry;
  now: () => Date;
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (handle: unknown) => void;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (handle: unknown) => void;
}

export function createAutoBackupScheduler(opts: SchedulerOptions) {
  const setIv = opts.setInterval ?? ((fn, ms) => setInterval(fn, ms));
  const clearIv = opts.clearInterval ?? ((h) => clearInterval(h as NodeJS.Timeout));
  const setTo = opts.setTimeout ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTo = opts.clearTimeout ?? ((h) => clearTimeout(h as NodeJS.Timeout));
  let interval: unknown = null;
  let first: unknown = null;
  let stopped = false;
  let running: Promise<void> | null = null;
  let again = false;
  /** True once a "deferred" line was written for the current due cycle (one line per cycle). */
  let deferred = false;

  async function check(): Promise<void> {
    const stored = await opts.settings.read();
    if (!stored.autoBackup.enabled) {
      deferred = false;
      return;
    }
    const state = await opts.registry.reload();
    if (!state.ok) return;
    const ids = state.projects.map((p) => p.id);
    const times = await opts.service.autoTimes(ids);
    const due = dueProjects(
      {
        enabled: true,
        frequency: stored.autoBackup.frequency,
        projects: ids.map((id) => ({
          id,
          lastAuto: times.get(id)?.lastAuto ?? null,
          lastAttempt: times.get(id)?.lastAttempt ?? null,
        })),
      },
      opts.now(),
    );
    if (due.length === 0) {
      deferred = false;
      return;
    }
    const started = await opts.service.startAuto(due, { logDeferred: !deferred });
    if (started.ok) deferred = false;
    else if (started.code === "busy") deferred = true;
  }

  /** One check. A check that is still going on is not started twice; it runs once more when it ends. */
  function tick(): Promise<void> {
    if (stopped) return Promise.resolve();
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      try {
        do {
          again = false;
          if (!stopped) await check();
        } while (again);
      } catch {
        // a failed check is tried again at the next one
      } finally {
        running = null;
      }
    })();
    return running;
  }

  return {
    start(): void {
      stopped = false;
      first = setTo(() => void tick(), FIRST_CHECK_MS);
      interval = setIv(() => void tick(), CHECK_EVERY_MS);
      for (const h of [first, interval]) (h as { unref?: () => void } | null)?.unref?.();
    },
    stop(): void {
      stopped = true;
      if (first !== null) clearTo(first);
      if (interval !== null) clearIv(interval);
      first = null;
      interval = null;
    },
    /** After the automatic backup settings were saved: the lists are read again and the due rule is checked at once. */
    poke(): Promise<void> {
      opts.service.forgetAutoLists();
      return tick();
    },
    tick,
  };
}

export type AutoBackupScheduler = ReturnType<typeof createAutoBackupScheduler>;
