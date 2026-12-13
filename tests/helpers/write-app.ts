// #42: app factory and request helpers for the write-route tests. Only the scripted fake gh is ever used.

import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Context } from "hono";
import { createApp } from "../../src/server/app.ts";
import { createRegistry } from "../../src/server/registry.ts";
import {
  createdJson,
  done,
  type GhCall,
  type GhOutcome,
  isLookup,
  isMutation,
  lookupJson,
  optionsJson,
  type ScriptedGh,
  scriptedGh,
} from "./gh.ts";

export const P = 5193;
export const H = { Host: `127.0.0.1:${P}` };
export const ORIGIN = `http://127.0.0.1:${P}`;
export const REPO = "example-owner/example-repo";
export const SENTINEL = [
  "SENTINEL-secret ghp_abcdef C:",
  "Users",
  "someone",
  "secret at Object.run (file.js:1:1)",
].join("\\");
const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "hq-create-")));
export const tmpBase = base;

export function registry(folderExists = true) {
  const folder = path.join(base, `folder-${Math.random().toString(36).slice(2)}`);
  if (folderExists) fs.mkdirSync(folder);
  const file = path.join(base, `reg-${Math.random().toString(36).slice(2)}.json`);
  fs.writeFileSync(
    file,
    JSON.stringify([
      {
        id: "story",
        name: "Story",
        folder,
        repo: REPO,
        defaultBranch: "main",
        run: { url: "https://x.example/" },
        translations: "none",
      },
    ]),
  );
  return createRegistry(file);
}

export type Entry = Record<string, unknown>;
export function memoryLog(failOn?: "start" | "end" | "all") {
  const entries: Entry[] = [];
  return {
    entries,
    append: async (e: Entry) => {
      if (failOn === "all" || (failOn && e.phase === failOn)) return false;
      entries.push(e);
      return true;
    },
  };
}

export function make(
  gh: ScriptedGh,
  opts: { log?: { append: (e: Entry) => Promise<boolean> }; reg?: ReturnType<typeof registry> } = {},
) {
  const log = (opts.log ?? memoryLog()) as ReturnType<typeof memoryLog>;
  const app = createApp({
    port: () => P,
    ui: async (c: Context) => c.html("<h1>Headquarters</h1>"),
    registry: opts.reg ?? registry(),
    gh,
    writeLog: log,
    sleep: async () => {},
  } as never);
  return { app, log };
}

type Hook = (c: GhCall) => GhOutcome | Promise<GhOutcome>;
/** Standard script: options read, look-up and mutation each answer from the given hooks. */
export function script(hooks: { options?: Hook; mutation?: Hook; lookup?: Hook } = {}) {
  return scriptedGh((c) => {
    // #64: the boards read answers "no linked board" unless a test uses the board helpers
    if (!isMutation(c) && c.args.join(" ").includes("projectsV2")) {
      return done(JSON.stringify({ data: { repository: { projectsV2: { totalCount: 0, nodes: [] } } } }));
    }
    // #66: the epics read answers "no epics" unless a test uses the epics helpers
    if (!isMutation(c) && c.args.join(" ").includes("labels: [$label]")) {
      return done(JSON.stringify({ data: { repository: { label: null, issues: { totalCount: 0, nodes: [] } } } }));
    }
    if (isMutation(c)) return (hooks.mutation ?? (() => done(createdJson(57))))(c);
    if (isLookup(c)) return (hooks.lookup ?? (() => done(lookupJson([]))))(c);
    return (hooks.options ?? (() => done(optionsJson())))(c);
  });
}

export const valid = (over: Record<string, unknown> = {}) => ({
  confirmationId: randomUUID(),
  title: "Fix the save dialog",
  body: "Steps...\n- [ ] item",
  type: "type:bug",
  lane: "lane:fast",
  milestone: 2,
  labels: [] as string[],
  // #64: three more keys; null = no board step, no priority, a first send (not a retry of a known issue)
  board: null as number | null,
  priority: null as string | null,
  issue: null as number | null,
  // #66: the parent epic number; null = no parent step
  parent: null as number | null,
  ...over,
});
type App = ReturnType<typeof make>["app"];
export const post = (app: App, body: unknown, headers: Record<string, string> = {}, p = "/api/projects/story/issues") =>
  app.request(p, {
    method: "POST",
    headers: { ...H, Origin: ORIGIN, "Content-Type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
export const bodyOf = async (res: Response) => (await res.json()) as Record<string, unknown>;
export const stdinOf = (c: GhCall | undefined) =>
  JSON.parse(String(c?.input)) as { query: string; variables: Record<string, unknown> };
export const gqlErr = (type: string) => done(JSON.stringify({ errors: [{ type, message: SENTINEL }] }), SENTINEL, 1);

export function deferred() {
  let release!: (o: GhOutcome) => void;
  const promise = new Promise<GhOutcome>((r) => {
    release = r;
  });
  return { promise, release };
}
export const tick = () => new Promise((r) => setTimeout(r, 20));
