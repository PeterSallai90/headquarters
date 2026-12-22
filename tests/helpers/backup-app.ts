// #63: fixtures for the backup tests. Real git repositories inside a temp folder; no network, no gh,
// nothing outside the temp folder. The clock is injected.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Context } from "hono";
import { createApp } from "../../src/server/app.ts";
import { createBackupLog } from "../../src/server/backup/backup-log.ts";
import { createBackupService } from "../../src/server/backup/service.ts";
import type { GhRunner } from "../../src/server/github/gh.ts";
import { createGhRunner } from "../../src/server/github/gh.ts";
import { createRegistry } from "../../src/server/registry.ts";
import { createSettingsStore } from "../../src/server/settings.ts";
import { noGh } from "./gh.ts";
import { fileCalls, waitForProgress } from "./progress.ts";

export const P = 5194;
export const H = { Host: `127.0.0.1:${P}` };
export const ORIGIN = `http://127.0.0.1:${P}`;
export const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "hq-backup-")));
let counter = 0;
export const uniq = () => `${process.pid}-${counter++}`;

export const SECRET = "SECRET-TOKEN-4711";

export function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "core.autocrlf=false", ...args], { cwd, encoding: "utf8", stdio: "pipe" });
}

export type Spec = Record<string, string>;
/** A real git repo: `tracked` files are added to the index (never committed), `untracked` are plain files. */
export function makeRepo(
  folder: string,
  opts: { gitignore?: string; tracked?: Spec; untracked?: Spec; ignored?: Spec },
): void {
  fs.mkdirSync(folder, { recursive: true });
  git(folder, "init", "-q", "-b", "main");
  const put = (spec: Spec) => {
    for (const [rel, text] of Object.entries(spec)) {
      const abs = path.join(folder, ...rel.split("/"));
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, text);
    }
  };
  if (opts.gitignore !== undefined) fs.writeFileSync(path.join(folder, ".gitignore"), opts.gitignore);
  put(opts.tracked ?? {});
  const names = Object.keys(opts.tracked ?? {});
  if (opts.gitignore !== undefined) names.push(".gitignore");
  if (names.length > 0) git(folder, "add", "-f", "--", ...names);
  put(opts.untracked ?? {});
  put(opts.ignored ?? {});
}

export const FIXTURE_GITIGNORE = [".claude/state/", "previews/", "node_modules/", "src/generated/", "*.log", ""].join(
  "\n",
);

export const FIXTURE = {
  gitignore: FIXTURE_GITIGNORE,
  tracked: {
    "CLAUDE.md": "# rules\n",
    "sub/CLAUDE.md": "# sub rules\n",
    ".claude/agents/a.md": "agent\n",
    "docs/x.md": "doc\n",
    ".github/workflows/ci.yml": "on: push\n",
    "package.json": "{}\n",
    "src/app.ts": "export {};\n",
    "README.md": "readme\n",
    "game/.godot/CLAUDE.md": "excluded by rule\n",
  } as Spec,
  untracked: {
    "docs/draft.md": "draft\n",
    ".claude/settings.local.json": "{}\n",
    "src/new.ts": "export {};\n",
  } as Spec,
  ignored: {
    ".claude/state/s.json": `{"t":"${SECRET}"}\n`,
    "previews/p.png": "png-bytes",
    "node_modules/pkg/CLAUDE.md": "dep\n",
    "debug.log": "log\n",
    "src/generated/g.ts": "gen\n",
  } as Spec,
};

export const EXPECTED_SOURCES: Record<string, "ignored" | "tracked" | "untracked"> = {
  ".claude/state/s.json": "ignored",
  "previews/p.png": "ignored",
  "CLAUDE.md": "tracked",
  "sub/CLAUDE.md": "tracked",
  ".claude/agents/a.md": "tracked",
  "docs/x.md": "tracked",
  ".github/workflows/ci.yml": "tracked",
  "package.json": "tracked",
  ".gitignore": "tracked",
  "docs/draft.md": "untracked",
  ".claude/settings.local.json": "untracked",
};
export const ABSENT = [
  "src/app.ts",
  "README.md",
  "src/new.ts",
  "node_modules/pkg/CLAUDE.md",
  "game/.godot/CLAUDE.md",
  "debug.log",
  "src/generated/g.ts",
];

export interface Entry {
  id: string;
  name: string;
  folder: string;
}

export interface Harness {
  app: ReturnType<typeof createApp>;
  service: ReturnType<typeof createBackupService>;
  backupRoot: string;
  logFile: string;
  settingsFile: string;
  projects: Entry[];
  clock: { now: Date };
  gitCalls: string[][];
  settings: ReturnType<typeof createSettingsStore>;
}

export function harness(
  opts: {
    projects?: number;
    setFolder?: boolean;
    large?: number;
    git?: GhRunner;
    makeProject?: (folder: string, i: number) => unknown;
  } = {},
): Harness {
  const work = path.join(base, `w-${uniq()}`);
  fs.mkdirSync(work, { recursive: true });
  const backupRoot = path.join(base, `bk-${uniq()}`);
  fs.mkdirSync(backupRoot, { recursive: true });
  const projects: Entry[] = [];
  const list = Array.from({ length: opts.projects ?? 1 }, (_, i) => {
    const id = i === 0 ? "story" : `story-${i}`;
    const folder = path.join(work, `proj${i}`);
    const made = (opts.makeProject ?? ((f) => makeRepo(f, FIXTURE)))(folder, i);
    const registered = typeof made === "string" ? made : folder;
    projects.push({ id, name: i === 0 ? "Story" : `Story ${i}`, folder: registered });
    return {
      id,
      name: i === 0 ? "Story" : `Story ${i}`,
      folder: registered,
      repo: "example-owner/example-repo",
      defaultBranch: "main",
      run: { url: "https://x.example/" },
      translations: "none",
    };
  });
  const registryFile = path.join(work, "projects.json");
  fs.writeFileSync(registryFile, JSON.stringify(list));
  const settingsFile = path.join(work, "cfg", "settings.json");
  const settings = createSettingsStore(settingsFile);
  if (opts.setFolder !== false) fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
  const logFile = path.join(work, "data", "backups.jsonl");
  const registry = createRegistry(registryFile);
  const gitCalls: string[][] = [];
  const real = createGhRunner({ command: "git" });
  const runner: GhRunner =
    opts.git ??
    (async (args, o) => {
      gitCalls.push([...args]);
      return real(args, o);
    });
  const clock = { now: new Date(2026, 11, 13, 19, 4, 5) };
  const service = createBackupService({
    registry,
    settings,
    git: runner,
    log: createBackupLog(logFile),
    now: () => new Date(clock.now),
    repoRoot: path.join(work, "headquarters-root"),
    ...(opts.large !== undefined ? { largeBackupBytes: opts.large } : {}),
  } as never);
  const app = createApp({
    port: () => P,
    ui: async (c: Context) => c.html("<h1>Headquarters</h1>"),
    registry,
    gh: noGh,
    settings,
    backup: service,
  } as never);
  const h: Harness = { app, service, backupRoot, logFile, settingsFile, projects, clock, gitCalls, settings };
  return h;
}

export async function setFolder(h: Harness): Promise<void> {
  await h.settings.setBackupFolder(h.backupRoot);
}

export const get = (h: Harness, p: string) => h.app.request(p, { headers: H });
export const post = (h: Harness, p: string, body: unknown, headers: Record<string, string> = {}) =>
  h.app.request(p, {
    method: "POST",
    headers: { ...H, Origin: ORIGIN, "Content-Type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
// biome-ignore lint/suspicious/noExplicitAny: test helper reading answers of unknown shape
export type Json = any;
export const json = async (res: Response): Promise<Json> => res.json();

export async function waitRun(h: Harness, runId: string, states = ["done", "cancelled"]): Promise<Json> {
  const calls = fileCalls();
  let run: Json;
  const sum = (key: string) => (run.projects as Json[]).reduce((n, p) => n + (p[key] ?? 0), 0);
  try {
    await waitForProgress(
      async () => {
        const res = await get(h, `/api/backup/runs/${runId}`);
        assert.equal(res.status, 200);
        run = await json(res);
        return states.includes(run.state);
      },
      // The scan has no product counter before the first copied file: file system calls stand in for it.
      () =>
        `${run.state}, ${sum("filesDone")} files and ${sum("bytesDone")} bytes copied` +
        (run.state === "scanning" ? `, ${calls.count()} file calls` : ""),
      60_000,
      () => `run stuck in ${run.state}`,
    );
  } finally {
    calls.stop();
  }
  return run;
}

/** Starts a run and waits for the end (confirms a large backup when `proceed` is set). */
export async function runBackup(h: Harness, ids: string[], proceed?: boolean): Promise<Json> {
  const res = await post(h, "/api/backup/runs", { projects: ids });
  assert.equal(res.status, 202);
  const { runId } = await json(res);
  if (proceed !== undefined) {
    await waitRun(h, runId, ["confirm"]);
    const c = await post(h, `/api/backup/runs/${runId}/confirm`, { proceed });
    assert.equal(c.status, 200);
  }
  return waitRun(h, runId);
}

export function backupDir(h: Harness, id: string, stamp: string): string {
  return path.join(h.backupRoot, id, stamp);
}
export const readManifest = (dir: string): Json =>
  JSON.parse(fs.readFileSync(path.join(dir, "headquarters-backup.json"), "utf8"));
export const sha = (file: string) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
export const STAMP = "2026-12-13_190405";

export function snapshot(root: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const abs = path.join(d, e.name);
      const rel = path.relative(root, abs);
      if (e.isDirectory()) {
        out.push(`d ${rel}`);
        walk(abs);
      } else {
        const st = fs.lstatSync(abs);
        out.push(`f ${rel} ${st.size} ${st.mtimeMs} ${e.isFile() ? sha(abs) : ""}`);
      }
    }
  };
  walk(root);
  return out.sort();
}
