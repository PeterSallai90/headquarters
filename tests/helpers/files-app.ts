// #45: app factory and fixtures for the Files listing tests. Temp folders and a registry file only;
// nothing outside the temp directory is touched, GitHub is a stub.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "../../src/server/app.ts";
import { createRegistry, type Registry } from "../../src/server/registry.ts";
import { noGh } from "./gh.ts";

export const P = 5195;
export const H = { Host: `127.0.0.1:${P}` };
export const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "hq-files-")));
let counter = 0;
export const uniq = () => `${process.pid}-${counter++}`;

export interface FilesFixture {
  app: ReturnType<typeof createApp>;
  registry: Registry;
  /** The project folder (real path). */
  root: string;
  /** Sibling of the project folder, for outside targets. */
  outside: string;
  id: string;
  registryFile: string;
}

/** One registered project "alpha" (name "Alpha"); `fill` creates its content. */
export function filesFixture(
  fill: (root: string) => void = () => {},
  opts: { registry?: (r: Registry) => Registry; folderMissing?: boolean; registryText?: string } = {},
): FilesFixture {
  const dir = path.join(base, `fx-${uniq()}`);
  const root = path.join(dir, "project");
  const outside = path.join(dir, "outside");
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(outside, "secret.txt"), "outside-secret");
  fill(root);
  const registryFile = path.join(dir, "projects.json");
  const entry = {
    id: "alpha",
    name: "Alpha",
    folder: root,
    repo: "example-owner/alpha",
    defaultBranch: "main",
    run: { url: "https://example.invalid/play/" },
    translations: "none",
  };
  fs.writeFileSync(registryFile, opts.registryText ?? JSON.stringify([entry]));
  if (opts.folderMissing) fs.rmSync(root, { recursive: true, force: true });
  const real = createRegistry(registryFile);
  const registry = opts.registry ? opts.registry(real) : real;
  const app = createApp({ port: () => P, ui: async (c) => c.html("<h1>Headquarters</h1>"), registry, gh: noGh });
  return { app, registry: real, root, outside, id: "alpha", registryFile };
}

export const put = (root: string, rel: string, text = "x") => {
  const abs = path.join(root, ...rel.split("/"));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
};

export type Row = {
  name: string;
  type: string;
  note: string | null;
  opens: boolean;
  size: number | null;
  modified: string | null;
};
export type Listing = {
  ok: boolean;
  kind?: string;
  message?: string;
  project: { id: string; name: string };
  path: string[];
  hidden: boolean;
  total: number;
  page: number;
  pageCount: number;
  pageSize: number;
  rows: Row[];
};

export function files(f: FilesFixture, query = "", id = f.id, headers: Record<string, string> = {}) {
  return f.app.request(`/api/projects/${id}/files${query}`, { headers: { ...H, ...headers } });
}
export const q = (params: Record<string, string>) => `?${new URLSearchParams(params).toString()}`;
export async function listing(f: FilesFixture, query = ""): Promise<Listing> {
  const res = await files(f, query);
  assert.equal(res.status, 200, `status for ${query}`);
  return (await res.json()) as Listing;
}

/** No absolute path of the temp area in a text: the base, its real form, forward slashes, lower case, tmpdir. */
export function assertNoLocalPath(text: string, label = "text"): void {
  const forms = new Set<string>();
  for (const b of [base, os.tmpdir(), fs.realpathSync.native(os.tmpdir())]) {
    forms.add(b);
    forms.add(b.replaceAll("\\", "/"));
  }
  const hay = text.toLowerCase();
  for (const form of forms) {
    assert.ok(!hay.includes(form.toLowerCase()), `${label} must not contain the local path ${form}`);
  }
}

/** Names, sizes and mtimes of everything below a folder, to prove nothing was changed. */
export function snapshot(root: string): string[] {
  const out: string[] = [];
  const walk = (d: string, rel: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const abs = path.join(d, e.name);
      const st = fs.lstatSync(abs);
      out.push(`${rel}${e.name}|${st.isDirectory() ? "d" : st.size}|${st.mtimeMs}`);
      if (e.isDirectory()) walk(abs, `${rel}${e.name}/`);
    }
  };
  walk(root, "");
  return out;
}

export function canLink(kind: "dir" | "file"): boolean {
  const d = fs.mkdtempSync(path.join(base, "probe-"));
  try {
    const t = path.join(d, "t");
    if (kind === "dir") fs.mkdirSync(t);
    else fs.writeFileSync(t, "x");
    fs.symlinkSync(t, path.join(d, "l"), kind === "dir" ? "junction" : "file");
    return true;
  } catch {
    return false;
  }
}

/** The message PathRefusedError gives for a relative path, read from the real registry. */
export async function refusalMessage(f: FilesFixture, rel: string): Promise<string> {
  await f.registry.reload();
  try {
    await f.registry.resolveInProject(f.id, rel);
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error(`expected a refusal for ${JSON.stringify(rel)}`);
}
