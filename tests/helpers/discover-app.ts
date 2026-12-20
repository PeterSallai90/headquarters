// #96: app factory, fake git and fixture projects for the discovery tests. Everything lives in a temp folder;
// no real project, no real git process and no GitHub call is used.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Context } from "hono";
import { createApp } from "../../src/server/app.ts";
import { createDiscoverService } from "../../src/server/discover/service.ts";
import type { GhOutcome, GhRunner } from "../../src/server/github/gh.ts";
import { createRegistry } from "../../src/server/registry.ts";
import { createRegistryWriter } from "../../src/server/registry-writer.ts";
import { createSettingsStore } from "../../src/server/settings.ts";
import { noGh } from "./gh.ts";

export const P = 5196;
export const ORIGIN = `http://127.0.0.1:${P}`;
export const GET_H = { Host: `127.0.0.1:${P}`, "Sec-Fetch-Site": "same-origin" };
export const POST_H = { ...GET_H, Origin: ORIGIN, "Content-Type": "application/json" };
export const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "hq-discover-")));
let counter = 0;
export const fresh = (prefix = "w"): string => {
  const d = path.join(base, `${prefix}${++counter}`);
  fs.mkdirSync(d, { recursive: true });
  return d;
};

/** What the fake git knows about one repository, found by the folder's base name. */
export interface FakeRepo {
  /** The origin URL; null or missing: `remote get-url origin` fails with exit code 2. */
  remote?: string | null;
  /** Branch names (local or origin, they are not told apart). */
  branches?: string[];
  current?: string;
  /** Tracked files (git ls-files). */
  files?: string[];
  /** `rev-parse --show-toplevel` names this folder instead (a folder inside another clone). */
  toplevel?: string;
  /** Every call fails with exit code 128. */
  broken?: boolean;
}
export type FakeGit = GhRunner & { calls: string[][]; maxParallel: number };

const done = (stdout: string, exitCode = 0): GhOutcome => ({ kind: "done", exitCode, stdout, stderr: "" });
export const PREFIX = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-C"];

export function fakeGit(repos: Record<string, FakeRepo>, opts: { delayMs?: number } = {}): FakeGit {
  const calls: string[][] = [];
  let running = 0;
  const run = (async (args: readonly string[]) => {
    calls.push([...args]);
    running++;
    run.maxParallel = Math.max(run.maxParallel, running);
    try {
      if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
      const folder = args[PREFIX.length] ?? "";
      const repo = repos[path.basename(folder)];
      const sub = args.slice(PREFIX.length + 1);
      if (!repo || repo.broken) return done("", 128);
      switch (sub[0]) {
        case "rev-parse":
          return done(`${repo.toplevel ?? folder}\n`);
        case "remote":
          return repo.remote ? done(`${repo.remote}\n`) : done("", 2);
        case "for-each-ref": {
          const wanted = sub.filter((a) => a.startsWith("refs/"));
          const have = (repo.branches ?? []).flatMap((b) => [`refs/heads/${b}`, `refs/remotes/origin/${b}`]);
          return done(`${have.filter((r) => wanted.includes(r)).join("\n")}\n`);
        }
        case "branch":
          return done(`${repo.current ?? ""}\n`);
        case "ls-files":
          return done(`${(repo.files ?? []).map((f) => `${f}\0`).join("")}`);
        default:
          return done("", 129);
      }
    } finally {
      running--;
    }
  }) as FakeGit;
  run.calls = calls;
  run.maxParallel = 0;
  return run;
}

/** The only git calls a scan may make (ADR 0013 rule 4), each with the read-only prefix. */
export function assertReadOnlyGit(calls: string[][]): void {
  const allowed = ["rev-parse", "remote", "for-each-ref", "branch", "ls-files"];
  for (const c of calls) {
    assert.deepEqual(c.slice(0, PREFIX.length), PREFIX, `prefix of ${c.join(" ")}`);
    const sub = c.slice(PREFIX.length + 1);
    assert.ok(allowed.includes(sub[0] ?? ""), `allowed git call: ${sub[0]}`);
    for (const bad of ["fetch", "pull", "push", "clone", "checkout", "config", "gc", "reset", "add", "commit"]) {
      assert.ok(!sub.includes(bad), `no ${bad}`);
    }
  }
}

export interface ProjectSpec {
  /** true: a `.git` folder; "file": a `.git` file (worktree style); false: none. */
  git?: boolean | "file";
  claude?: string;
  agents?: boolean;
  godot?: boolean | "game";
  /** An object is written as JSON; a string is written as it is. */
  pkg?: Record<string, unknown> | string;
}
export function mkProject(root: string, name: string, spec: ProjectSpec = {}): string {
  const f = path.join(root, name);
  fs.mkdirSync(f, { recursive: true });
  if (spec.git !== false) {
    if (spec.git === "file") fs.writeFileSync(path.join(f, ".git"), "gitdir: ../elsewhere\n");
    else fs.mkdirSync(path.join(f, ".git"));
  }
  if (spec.claude !== undefined) fs.writeFileSync(path.join(f, "CLAUDE.md"), spec.claude);
  if (spec.agents) fs.mkdirSync(path.join(f, ".claude", "agents"), { recursive: true });
  if (spec.godot === true) fs.writeFileSync(path.join(f, "project.godot"), "");
  if (spec.godot === "game") {
    fs.mkdirSync(path.join(f, "game"));
    fs.writeFileSync(path.join(f, "game", "project.godot"), "");
  }
  if (spec.pkg !== undefined)
    fs.writeFileSync(path.join(f, "package.json"), typeof spec.pkg === "string" ? spec.pkg : JSON.stringify(spec.pkg));
  return f;
}

/** A registry entry as the registry file holds it. */
export function entry(id: string, folder: string, over: Record<string, unknown> = {}) {
  return {
    id,
    name: `Name ${id}`,
    folder,
    repo: `example-owner/${id}`,
    defaultBranch: "main",
    run: { url: "https://example.github.io/x/" },
    translations: "none",
    ...over,
  };
}

export interface Setup {
  app: ReturnType<typeof createApp>;
  root: string;
  registryFile: string;
  settingsFile: string;
  git: FakeGit;
  clock: { now: Date };
  scan(): Promise<Response>;
  add(body: unknown): Promise<Response>;
  get(p: string): Promise<Response>;
  post(p: string, body: unknown, headers?: Record<string, string>): Promise<Response>;
}
export const j = async (res: Response) => (await res.json()) as any;

/** `root` is the projects folder (the default one, injected). Registry: entries array, raw text, or none. */
export function setup(
  o: {
    root?: string;
    repos?: Record<string, FakeRepo>;
    registry?: unknown[] | string | null;
    settingsJson?: string;
    hidden?: (abs: string) => boolean;
    delayMs?: number;
    service?: Record<string, unknown>;
    git?: FakeGit;
    /** #97: an injected folder window (fake). */
    folderDialog?: unknown;
  } = {},
): Setup {
  const work = fresh("s");
  const root = o.root ?? fresh("root");
  const registryFile = path.join(work, "config", "local", "projects.json");
  if (o.registry !== null && o.registry !== undefined) {
    fs.mkdirSync(path.dirname(registryFile), { recursive: true });
    fs.writeFileSync(registryFile, typeof o.registry === "string" ? o.registry : JSON.stringify(o.registry));
  }
  const settingsFile = path.join(work, "cfg", "settings.json");
  if (o.settingsJson !== undefined) {
    fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
    fs.writeFileSync(settingsFile, o.settingsJson);
  }
  const git = o.git ?? fakeGit(o.repos ?? {}, { delayMs: o.delayMs });
  const registry = createRegistry(registryFile);
  const settings = createSettingsStore(settingsFile);
  const writer = createRegistryWriter(registryFile, registry);
  const clock = { now: new Date("2026-12-17T10:00:00Z") };
  const discover = createDiscoverService({
    registry,
    settings,
    git,
    hidden: o.hidden ?? (() => false),
    writer,
    now: () => clock.now,
    defaultFolder: root,
    ...(o.service ?? {}),
  } as never);
  const app = createApp({
    port: () => P,
    ui: async (c: Context) => c.html("<h1>Headquarters</h1>"),
    registry,
    gh: noGh,
    settings,
    discover,
    ...(o.folderDialog ? { folderDialog: o.folderDialog } : {}),
  } as never);
  const post = async (p: string, body: unknown, headers: Record<string, string> = POST_H) =>
    app.request(p, { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) });
  return {
    app,
    root,
    registryFile,
    settingsFile,
    git,
    clock,
    scan: () => post("/api/discover/scan", {}),
    add: (body) => post("/api/discover/add", body),
    get: async (p) => app.request(p, { headers: GET_H }),
    post,
  };
}

export const rowOf = (scan: any, folderName: string) => scan.rows.find((r: any) => r.folderName === folderName);

/** Names, sizes and mtimes of everything below a folder: the before/after picture of "nothing was written". */
export function snapshot(root: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      const s = fs.lstatSync(p);
      out.push(`${path.relative(root, p)}|${s.isDirectory() ? "d" : s.size}|${s.mtimeMs}`);
      if (e.isDirectory()) walk(p);
    }
  };
  walk(root);
  return out.sort();
}
