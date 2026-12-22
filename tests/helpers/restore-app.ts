// #67: fixtures for the restore tests. They reuse the #63 helpers (real git repositories and backup folders
// inside a temp folder, injected clock). Backups are forged by hand so a test controls every manifest entry.
// Names to match: src/server/restore/service.ts createRestoreService({ registry, settings, git, log, now,
// repoRoot, backupActive, fs? }); src/server/restore/restore-log.ts createRestoreLog(file) (append -> boolean);
// src/server/restore/apply.ts realRestoreFs (lstat, open, mkdir, rename, unlink, utimes);
// createApp options `backup` and `restore`; createBackupService option `otherActive`.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Context } from "hono";
import { createApp } from "../../src/server/app.ts";
import { createBackupLog } from "../../src/server/backup/backup-log.ts";
import { createBackupService } from "../../src/server/backup/service.ts";
import { createGhRunner, type GhRunner } from "../../src/server/github/gh.ts";
import { createRegistry } from "../../src/server/registry.ts";
import { realRestoreFs } from "../../src/server/restore/apply.ts";
import { createRestoreLog } from "../../src/server/restore/restore-log.ts";
import { createRestoreService } from "../../src/server/restore/service.ts";
import { type Harness, harness, type Json, json, ORIGIN, P, STAMP } from "./backup-app.ts";
import { noGh } from "./gh.ts";
import { fileCalls, waitForProgress } from "./progress.ts";

export * from "./backup-app.ts";

export type Source = "ignored" | "tracked" | "untracked";
export interface Forged {
  path: string;
  content?: string;
  source?: Source;
  /** Do not create the file in the backup's files folder. */
  noFile?: boolean;
  /** Manifest values that differ from the real file. */
  size?: number;
  sha256?: string;
}
export const sha256 = (text: string | Buffer) => crypto.createHash("sha256").update(text).digest("hex");

/** Writes a complete backup folder by hand (files + manifest) and returns its folder. */
export function forgeBackup(
  h: Harness,
  entries: Forged[],
  opts: { stamp?: string; createdAt?: string; kind?: "manual" | "auto"; project?: string } = {},
): string {
  const stamp = opts.stamp ?? STAMP;
  const project = opts.project ?? "story";
  const dir = path.join(h.backupRoot, project, stamp);
  const files = entries.map((e) => {
    const content = e.content ?? `content of ${e.path}\n`;
    if (!e.noFile) {
      const abs = path.join(dir, "files", ...e.path.split("/"));
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content);
    }
    return {
      path: e.path,
      source: e.source ?? "ignored",
      size: e.size ?? Buffer.byteLength(content),
      mtime: "2026-12-01T10:00:00.000Z",
      sha256: e.sha256 ?? sha256(content),
    };
  });
  fs.mkdirSync(path.join(dir, "files"), { recursive: true });
  const by = (s: Source) => files.filter((f) => f.source === s);
  const tot = (l: { size: number }[]) => ({ files: l.length, bytes: l.reduce((n, f) => n + f.size, 0) });
  fs.writeFileSync(
    path.join(dir, "headquarters-backup.json"),
    JSON.stringify({
      format: "headquarters-backup",
      version: 1,
      kind: opts.kind ?? "manual",
      project,
      backupId: stamp,
      createdAt: opts.createdAt ?? "2026-12-13T18:04:05.000Z",
      rules: { excluded: [], alwaysIncluded: [] },
      files,
      excluded: [],
      skipped: [],
      totals: {
        ...tot(files),
        skipped: 0,
        bySource: { ignored: tot(by("ignored")), tracked: tot(by("tracked")), untracked: tot(by("untracked")) },
      },
    }),
  );
  return dir;
}

export interface RHarness extends Harness {
  restore: ReturnType<typeof createRestoreService>;
  restoreLogFile: string;
  /** The folder of project "story". */
  project: string;
  restoreGit: string[][];
}

export function rharness(
  opts: {
    fs?: typeof realRestoreFs;
    log?: { append(e: Json): Promise<boolean> };
    git?: GhRunner;
    projectOpts?: Parameters<typeof harness>[0];
  } = {},
): RHarness {
  const h = harness(opts.projectOpts ?? {});
  const work = path.dirname(path.dirname(h.settingsFile));
  const registry = createRegistry(path.join(work, "projects.json"));
  const restoreLogFile = path.join(work, "data", "restores.jsonl");
  const restoreGit: string[][] = [];
  const real = createGhRunner({ command: "git" });
  const runner: GhRunner =
    opts.git ??
    (async (args, o) => {
      restoreGit.push([...args]);
      return real(args, o);
    });
  const clock = () => new Date(h.clock.now);
  let restore: ReturnType<typeof createRestoreService>;
  const backup = createBackupService({
    registry,
    settings: h.settings,
    git: real,
    log: createBackupLog(h.logFile),
    now: clock,
    repoRoot: path.join(work, "headquarters-root"),
    otherActive: () => restore.isActive(),
  } as never);
  restore = createRestoreService({
    registry,
    settings: h.settings,
    git: runner,
    log: opts.log ?? createRestoreLog(restoreLogFile),
    now: clock,
    repoRoot: path.join(work, "headquarters-root"),
    backupActive: () => backup.isRunActive(),
    ...(opts.fs ? { fs: opts.fs } : {}),
  } as never);
  const app = createApp({
    port: () => P,
    ui: async (c: Context) => c.html("<h1>Headquarters</h1>"),
    registry,
    gh: noGh,
    settings: h.settings,
    backup,
    restore,
  } as never);
  return {
    ...h,
    app,
    service: backup,
    restore,
    restoreLogFile,
    project: h.projects[0]?.folder as string,
    restoreGit,
  };
}

export async function startReview(
  h: Harness,
  backupId = STAMP,
  project = "story",
): Promise<{ id: string; review: Json }> {
  const res = await post(h, "/api/restore/reviews", { project, backupId, folder: "manual" });
  assert.equal(res.status, 202);
  const { reviewId } = await json(res);
  return { id: reviewId, review: await waitReview(h, reviewId, ["ready", "blocked"]) };
}

export async function waitReview(h: Harness, id: string, states: string[]): Promise<Json> {
  const calls = fileCalls();
  let r: Json;
  try {
    await waitForProgress(
      async () => {
        const res = await get(h, `/api/restore/reviews/${id}`);
        assert.equal(res.status, 200);
        r = await json(res);
        return states.includes(r.state);
      },
      // The checks right before the write have no product counter: file system calls stand in for it.
      () =>
        `${r.state}, ${r.progress?.done ?? 0} files and ${r.progress?.bytesDone ?? 0} bytes done` +
        (r.state === "writing" && !r.progress?.done ? `, ${calls.count()} file calls` : ""),
      60_000,
      () => `review stuck in ${r.state}`,
    );
  } finally {
    calls.stop();
  }
  return r;
}

export async function rows(h: Harness, id: string, group: string, offset = 0, limit = 500): Promise<Json> {
  const res = await get(h, `/api/restore/reviews/${id}/files?group=${group}&offset=${offset}&limit=${limit}`);
  assert.equal(res.status, 200);
  return json(res);
}

/** Marker of each path of a review, read through the files route. */
export async function markers(h: Harness, id: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const g of ["overwrite", "new", "refused", "unreadable", "identical", "in-git", "not-in-git"]) {
    const r = await rows(h, id, g);
    for (const row of r.rows) out[row.path] = row.marker;
  }
  return out;
}
export async function indexOf(h: Harness, id: string, group: string, p: string): Promise<number> {
  const r = await rows(h, id, group);
  const row = r.rows.find((x: Json) => x.path === p);
  assert.ok(row, `${p} not in group ${group}`);
  return row.i;
}

export const post = (h: Harness, p: string, body: unknown) =>
  h.app.request(p, {
    method: "POST",
    headers: { Host: `127.0.0.1:${P}`, Origin: ORIGIN, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
export const get = (h: Harness, p: string) => h.app.request(p, { headers: { Host: `127.0.0.1:${P}` } });

export async function applyAndWait(
  h: Harness,
  id: string,
  body: { overwrite?: number[]; skipNew?: number[]; expect: { new: number; overwrite: number } },
): Promise<Json> {
  const res = await post(h, `/api/restore/reviews/${id}/apply`, { overwrite: [], skipNew: [], ...body });
  assert.equal(res.status, 202, JSON.stringify(await res.clone().json()));
  return waitReview(h, id, ["done"]);
}

/** Wraps the real file system calls of the restore; `rename` and `write` may be made to fail. */
export function faultyFs(f: {
  rename?: (from: string, to: string) => NodeJS.ErrnoException | null;
  write?: (p: string) => NodeJS.ErrnoException | null;
}): typeof realRestoreFs {
  return {
    ...realRestoreFs,
    rename: async (from: string, to: string) => {
      const e = f.rename?.(from, to);
      if (e) throw e;
      return realRestoreFs.rename(from, to);
    },
    open: async (p: string, flags: string) => {
      const handle = await (realRestoreFs.open as (p: string, f: string) => Promise<Json>)(p, flags);
      if (flags !== "wx" || !f.write) return handle;
      return new Proxy(handle, {
        get(t, k) {
          if (k === "write") {
            return async (...a: unknown[]) => {
              const e = f.write?.(p);
              if (e) throw e;
              return t.write(...a);
            };
          }
          const v = t[k];
          return typeof v === "function" ? v.bind(t) : v;
        },
      });
    },
  } as typeof realRestoreFs;
}
export const errno = (code: string) => Object.assign(new Error(code), { code }) as NodeJS.ErrnoException;

export function tmpLeftovers(root: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === ".git") continue;
      const abs = path.join(d, e.name);
      if (e.isDirectory()) walk(abs);
      else if (e.name.includes(".hq-restore-")) out.push(abs);
    }
  };
  walk(root);
  return out;
}
