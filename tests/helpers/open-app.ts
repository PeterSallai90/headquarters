// #46: app factory with a fake launcher for the "open in the default app" tests. Temp folders and a registry
// file only; no real program is ever started, GitHub is a stub that fails when called.
import fs from "node:fs";
import path from "node:path";
import type { createApp as CreateApp } from "../../src/server/app.ts";
import { createApp } from "../../src/server/app.ts";
import { createRegistry } from "../../src/server/registry.ts";
import { base, type FilesFixture, H, uniq } from "./files-app.ts";
import { noGh } from "./gh.ts";

export { assertNoLocalPath, base, canLink, put, refusalMessage, snapshot } from "./files-app.ts";
export type { FilesFixture };

export const P = 5195;
export const ORIGIN = `http://127.0.0.1:${P}`;

export type FakeOutcome = { kind: string };
export interface FakeLauncher {
  supported: boolean;
  calls: string[];
  open(absolutePath: string): Promise<FakeOutcome>;
}
export function fakeLauncher(
  outcome: FakeOutcome | (() => Promise<FakeOutcome>) = { kind: "opened" },
  supported = true,
): FakeLauncher {
  const calls: string[] = [];
  return {
    supported,
    calls,
    open: async (p: string) => {
      calls.push(p);
      return typeof outcome === "function" ? outcome() : outcome;
    },
  };
}

export interface OpenFixture extends FilesFixture {
  launcher: FakeLauncher;
}

export function openFixture(
  fill: (root: string) => void = () => {},
  opts: { launcher?: FakeLauncher; folderMissing?: boolean; registryText?: string } = {},
): OpenFixture {
  const dir = path.join(base, `ofx-${uniq()}`);
  const root = path.join(dir, "project");
  const outside = path.join(dir, "outside");
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(outside, "secret.png"), "outside-secret");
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
  const registry = createRegistry(registryFile);
  const launcher = opts.launcher ?? fakeLauncher();
  // "launcher" is the new createApp option of #46; the cast keeps this file compiling before it exists.
  const options = {
    port: () => P,
    ui: async (c: { html(s: string): Response }) => c.html("<h1>Headquarters</h1>"),
    registry,
    gh: noGh,
    launcher,
  } as unknown as Parameters<typeof CreateApp>[0];
  const app = createApp(options);
  return { app, registry, root, outside, id: "alpha", registryFile, launcher };
}

export type OpenBody = { ok: boolean; name?: string; code?: string; message?: string };

export function post(
  f: { app: ReturnType<typeof createApp> },
  body: unknown,
  headers: Record<string, string> = {},
  id = "alpha",
) {
  const h: Record<string, string> = { ...H, Origin: ORIGIN, "Content-Type": "application/json", ...headers };
  for (const k of Object.keys(h)) if (h[k] === "") delete h[k];
  return f.app.request(`/api/projects/${id}/open`, {
    method: "POST",
    headers: h,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}
export const openPath = (f: OpenFixture, p: string) => post(f, { path: p });
export async function bodyOf(res: Response): Promise<OpenBody> {
  return (await res.json()) as OpenBody;
}
