// #92: app factory for "Open in editor" and the editor setting. Fake editor launcher, fake default-app launcher,
// fixture folders in a temp directory only. No real program is started.
import fs from "node:fs";
import path from "node:path";
import { createApp } from "../../src/server/app.ts";
import { createRegistry } from "../../src/server/registry.ts";
import { createSettingsStore } from "../../src/server/settings.ts";
import { base, H, uniq } from "./files-app.ts";
import { noGh } from "./gh.ts";
import { fakeLauncher } from "./open-app.ts";

export { assertNoLocalPath, canLink, put, snapshot } from "./files-app.ts";
export { fakeLauncher } from "./open-app.ts";

export const P = 5195;
export const ORIGIN = `http://127.0.0.1:${P}`;
export const win = process.platform === "win32";

export interface FakeEditorLauncher {
  supported: boolean;
  calls: { editor: string; file: string }[];
  start(editor: string, file: string): Promise<{ kind: string }>;
}
export function fakeEditorLauncher(
  outcome: { kind: string } | (() => Promise<{ kind: string }>) = { kind: "started" },
  supported = true,
): FakeEditorLauncher {
  const calls: { editor: string; file: string }[] = [];
  return {
    supported,
    calls,
    start: async (editor, file) => {
      calls.push({ editor, file });
      return typeof outcome === "function" ? outcome() : outcome;
    },
  };
}

export function editorFixture(
  fill: (root: string) => void = () => {},
  opts: {
    editorLauncher?: FakeEditorLauncher;
    folderMissing?: boolean;
    registryText?: string;
    settingsJson?: string;
  } = {},
) {
  const dir = path.join(base, `efx-${uniq()}`);
  const root = path.join(dir, "project");
  const tools = path.join(dir, "tools");
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(tools, { recursive: true });
  fill(root);
  const registryFile = path.join(dir, "projects.json");
  fs.writeFileSync(
    registryFile,
    opts.registryText ??
      JSON.stringify([
        {
          id: "alpha",
          name: "Alpha",
          folder: root,
          repo: "example-owner/alpha",
          defaultBranch: "main",
          run: { url: "https://example.invalid/play/" },
          translations: "none",
        },
      ]),
  );
  if (opts.folderMissing) fs.rmSync(root, { recursive: true, force: true });
  const settingsFile = path.join(dir, "cfg", "settings.json");
  if (opts.settingsJson !== undefined) {
    fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
    fs.writeFileSync(settingsFile, opts.settingsJson);
  }
  const launcher = fakeLauncher();
  const editorLauncher = opts.editorLauncher ?? fakeEditorLauncher();
  const app = createApp({
    port: () => P,
    ui: async (c: { html(s: string): Response }) => c.html("<h1>Headquarters</h1>"),
    registry: createRegistry(registryFile),
    gh: noGh,
    settings: createSettingsStore(settingsFile),
    launcher,
    editorLauncher,
  } as never);
  /** A fixture program file outside every managed folder. */
  const program = (name = "myedit.exe") => {
    const p = path.join(tools, name);
    fs.writeFileSync(p, "MZ");
    return p;
  };
  return { app, root, dir, tools, settingsFile, registryFile, launcher, editorLauncher, program, id: "alpha" };
}
export type EditorFixture = ReturnType<typeof editorFixture>;

const headers = (extra: Record<string, string> = {}) => {
  const h: Record<string, string> = { ...H, Origin: ORIGIN, "Content-Type": "application/json", ...extra };
  for (const k of Object.keys(h)) if (h[k] === "") delete h[k];
  return h;
};
export function postTo(f: { app: ReturnType<typeof createApp> }, url: string, body: unknown, extra = {}) {
  return f.app.request(url, {
    method: "POST",
    headers: headers(extra),
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}
export const openEditor = (f: EditorFixture, p: unknown, extra = {}, id = "alpha") =>
  postTo(f, `/api/projects/${id}/open-editor`, { path: p }, extra);
export const openDefault = (f: EditorFixture, p: unknown) => postTo(f, "/api/projects/alpha/open", { path: p });
export const saveEditor = (f: EditorFixture, p: unknown, extra = {}) =>
  postTo(f, "/api/settings/editor", { path: p }, extra);
export type Answer = { ok: boolean; name?: string; code?: string; message?: string; editor?: string | null };
export async function read(res: Response): Promise<Answer> {
  const text = await res.text();
  try {
    return JSON.parse(text) as Answer;
  } catch {
    return { ok: false, message: text };
  }
}
/** Saves a fixture editor so open-editor has one. */
export async function withEditor(f: EditorFixture, name = "myedit.exe"): Promise<string> {
  const p = f.program(name);
  const res = await saveEditor(f, p);
  if (res.status !== 200) throw new Error(`setup: editor not saved (${res.status})`);
  return ((await read(res)).editor as string) ?? p;
}
