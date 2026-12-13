// #71: app factory for the settings and folder routes. Fixture folders only, inside a temp directory.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Context } from "hono";
import { createApp } from "../../src/server/app.ts";
import { createRegistry } from "../../src/server/registry.ts";
import { createSettingsStore } from "../../src/server/settings.ts";
import { noGh } from "./gh.ts";

export const P = 5193;
export const H = { Host: `127.0.0.1:${P}` };
export const ORIGIN = `http://127.0.0.1:${P}`;
export const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "hq-settings-")));
const rnd = () => Math.random().toString(36).slice(2);

export function dir(...parts: string[]): string {
  const d = path.join(base, ...parts.map((p) => p.replaceAll("*", rnd())));
  fs.mkdirSync(d, { recursive: true });
  return d;
}

export interface Fixture {
  app: ReturnType<typeof createApp>;
  settingsFile: string;
  projectFolder: string;
  projectFolders: string[];
  registryFile: string;
}

export function fixture(
  opts: {
    projects?: number;
    isRunActive?: () => boolean;
    settingsJson?: string;
    registryText?: string;
    folders?: unknown;
    folderDialog?: unknown;
    /** #68: the scheduler the route pokes after a save. */
    scheduler?: unknown;
  } = {},
): Fixture {
  const work = dir("w-*");
  const projectFolders: string[] = [];
  const list = Array.from({ length: opts.projects ?? 1 }, (_, i) => {
    const folder = path.join(work, `proj${i}`);
    fs.mkdirSync(folder);
    projectFolders.push(folder);
    return {
      id: i === 0 ? "story" : `story-${i}`,
      name: i === 0 ? "Story" : `Story ${i}`,
      folder,
      repo: "example-owner/example-repo",
      defaultBranch: "main",
      run: { url: "https://x.example/" },
      translations: "none",
    };
  });
  const registryFile = path.join(work, "projects.json");
  fs.writeFileSync(registryFile, opts.registryText ?? JSON.stringify(list));
  const settingsFile = path.join(work, "cfg", "settings.json");
  if (opts.settingsJson !== undefined) {
    fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
    fs.writeFileSync(settingsFile, opts.settingsJson);
  }
  const app = createApp({
    port: () => P,
    ui: async (c: Context) => c.html("<h1>Headquarters</h1>"),
    registry: createRegistry(registryFile),
    gh: noGh,
    settings: createSettingsStore(settingsFile),
    ...(opts.folders ? { folders: opts.folders } : {}),
    ...(opts.folderDialog ? { folderDialog: opts.folderDialog } : {}),
    ...(opts.isRunActive ? { isRunActive: opts.isRunActive } : {}),
    ...(opts.scheduler ? { scheduler: opts.scheduler } : {}),
  } as never);
  return { app, settingsFile, projectFolder: projectFolders[0] ?? "", projectFolders, registryFile };
}

export const get = (f: Fixture, p: string, headers: Record<string, string> = {}) =>
  f.app.request(p, { headers: { ...H, ...headers } });
export const save = (f: Fixture, body: unknown, headers: Record<string, string> = {}) =>
  f.app.request("/api/settings/backup-folder", {
    method: "POST",
    headers: { ...H, Origin: ORIGIN, "Content-Type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
export const saveFolder = (f: Fixture, folder: unknown) => save(f, { folder });
export const json = async (res: Response) => (await res.json()) as Record<string, unknown>;

/** #68: POST /api/settings/auto-backup. */
export const saveAuto = (f: Fixture, body: unknown, headers: Record<string, string> = {}) =>
  f.app.request("/api/settings/auto-backup", {
    method: "POST",
    headers: { ...H, Origin: ORIGIN, "Content-Type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
export const autoBody = (folder: string | null, over: Record<string, unknown> = {}) => ({
  enabled: true,
  frequency: "6-hours",
  folder,
  keep: 5,
  ...over,
});
