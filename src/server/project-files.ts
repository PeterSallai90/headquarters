// #45: read-only listing of one folder of a managed project (ADR 0003 addendum).
// Every path from the request goes through resolveInProject. Only readdir, lstat, readlink and stat are used,
// never file contents. No fs error leaves this module: each one becomes a code where it happens.
import fs from "node:fs";
import path from "node:path";
import type { FileNote, FileRow, FilesAnswer } from "../shared/api.ts";
import { fileType, PAGE_SIZE } from "../shared/files.ts";
import { cleanSegment, isInside, normalizeRelative, PathRefusedError } from "./project-path.ts";
import { isProjectId, type Registry, type RegistryFailure } from "./registry.ts";

export type FolderListing =
  | { kind: "ok"; answer: Extract<FilesAnswer, { ok: true }> }
  | { kind: "registry"; state: RegistryFailure }
  | { kind: "project-missing" }
  | { kind: "refused"; message: string }
  | { kind: "not-found" }
  | { kind: "unreadable" };

const MAX_REL = 1000;
const ROW_PARALLEL = 16;
const LINK_PARALLEL = 2;
const LINK_TIMEOUT_MS = 1000;
const collator = new Intl.Collator(undefined, { sensitivity: "base" });
const codeUnit = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Folders first, then everything else; each group by name without regard to case, then by code unit. */
export function sortEntries<T extends { name: string; isDirectory(): boolean }>(entries: readonly T[]): T[] {
  return [...entries].sort((a, b) => {
    const ga = a.isDirectory() ? 0 : 1;
    const gb = b.isDirectory() ? 0 : 1;
    return ga - gb || collator.compare(a.name, b.name) || codeUnit(a.name, b.name);
  });
}

/** Invalid or missing is page 1; a number that is too large (any number of digits) is the last page. */
export function clampPage(raw: string | undefined | null, pageCount: number): number {
  if (typeof raw !== "string" || !/^[1-9][0-9]*$/.test(raw)) return 1;
  if (raw.length > 9) return pageCount;
  return Math.min(Number(raw), pageCount);
}

/** Looks at the text of a link target only; nothing is touched. False for UNC, device paths and targets outside. */
export function linkTargetLooksInside(
  root: string,
  linkPath: string,
  target: string,
  pathApi: typeof path.posix = path,
): boolean {
  let t = target;
  if (t.startsWith("\\\\?\\UNC\\") || t.startsWith("\\??\\UNC\\")) return false;
  if (t.startsWith("\\\\?\\") || t.startsWith("\\??\\")) t = t.slice(4);
  else if (/^[\\/]{2}/.test(t)) return false; // UNC or device path such as \\.\C:\x
  const abs = pathApi.isAbsolute(t) ? pathApi.normalize(t) : pathApi.resolve(pathApi.dirname(linkPath), t);
  return isInside(root, abs, pathApi);
}

function code(e: unknown): string | undefined {
  return (e as NodeJS.ErrnoException | undefined)?.code;
}

function timeLimit<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("timeout")), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

function limiter(max: number) {
  let running = 0;
  const waiting: Array<() => void> = [];
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    while (running >= max) await new Promise<void>((resolve) => waiting.push(resolve));
    running++;
    try {
      return await fn();
    } finally {
      running--;
      waiting.shift()?.();
    }
  };
}

async function mapLimit<T, R>(items: readonly T[], max: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(max, items.length) }, worker));
  return out;
}

const sameFile = (a: string, b: string) =>
  process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;

function row(name: string, type: FileRow["type"], note: FileNote | null, opens = false): FileRow {
  return { name, type, note, opens, size: null, modified: null };
}

export async function listProjectFolder(
  registry: Registry,
  projectId: string,
  rel: string,
  opts: { page?: string | null; hidden: boolean },
): Promise<FolderListing> {
  const state = await registry.reload();
  if (!state.ok) return { kind: "registry", state };
  if (!isProjectId(projectId)) return { kind: "project-missing" };
  const project = state.projects.find((p) => p.id === projectId);
  if (!project?.folderState.found) return { kind: "project-missing" };
  if (rel.length > MAX_REL) return { kind: "refused", message: "The path is too long." };

  let root: string;
  let dir: string;
  let segments: string[];
  try {
    root = await registry.resolveInProject(projectId, "");
    dir = await registry.resolveInProject(projectId, rel);
    segments = normalizeRelative(rel);
  } catch (e) {
    if (e instanceof PathRefusedError) {
      if (e.reason === "unknown-project" || e.reason === "folder-not-found") return { kind: "project-missing" };
      if (e.reason === "registry-invalid") {
        const again = await registry.reload();
        return again.ok ? { kind: "project-missing" } : { kind: "registry", state: again };
      }
      return { kind: "refused", message: e.message };
    }
    throw e;
  }

  try {
    const st = await fs.promises.stat(dir);
    if (!st.isDirectory()) return { kind: "not-found" };
  } catch (e) {
    return code(e) === "ENOENT" || code(e) === "ENOTDIR" || code(e) === "ENAMETOOLONG"
      ? { kind: "not-found" }
      : { kind: "unreadable" };
  }
  let dirents: fs.Dirent[];
  try {
    dirents = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch (e) {
    return code(e) === "ENOENT" ? { kind: "not-found" } : { kind: "unreadable" };
  }

  const shown = opts.hidden ? dirents : dirents.filter((d) => !(d.name === ".git" && d.isDirectory()));
  const sorted = sortEntries(shown);
  const total = sorted.length;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = clampPage(opts.page, pageCount);
  const slice = sorted.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const linkSlot = limiter(LINK_PARALLEL);
  const rows = await mapLimit(slice, ROW_PARALLEL, (d) =>
    buildRow(registry, projectId, root, dir, segments, d, linkSlot),
  );
  return {
    kind: "ok",
    answer: {
      ok: true,
      project: { id: project.id, name: project.name },
      path: segments,
      hidden: opts.hidden,
      total,
      page,
      pageCount,
      pageSize: PAGE_SIZE,
      rows,
    },
  };
}

function direntType(d: fs.Dirent): FileRow["type"] {
  if (d.isDirectory()) return "Folder";
  if (d.isSymbolicLink()) return "Link";
  return fileType(d.name);
}

async function buildRow(
  registry: Registry,
  projectId: string,
  root: string,
  dir: string,
  segments: string[],
  d: fs.Dirent,
  linkSlot: <T>(fn: () => Promise<T>) => Promise<T>,
): Promise<FileRow> {
  const name = d.name;
  if (cleanSegment(name) === null) return row(name, direntType(d), "not-available");
  const abs = path.join(dir, name);
  let lst: fs.Stats;
  try {
    lst = await fs.promises.lstat(abs);
  } catch {
    return row(name, direntType(d), "unreadable");
  }
  if (lst.isSymbolicLink()) return linkSlot(() => linkRow(registry, projectId, root, abs, segments, name));
  if (lst.isDirectory()) return { ...row(name, "Folder", null, true), modified: lst.mtime.toISOString() };
  if (lst.isFile()) return { ...row(name, fileType(name), null), size: lst.size, modified: lst.mtime.toISOString() };
  return { ...row(name, "Other", null), modified: lst.mtime.toISOString() };
}

async function linkRow(
  registry: Registry,
  projectId: string,
  root: string,
  abs: string,
  segments: string[],
  name: string,
): Promise<FileRow> {
  const refused = row(name, "Link", "refused-link");
  try {
    return await timeLimit(
      (async (): Promise<FileRow> => {
        let target: string;
        try {
          target = await fs.promises.readlink(abs);
        } catch {
          return refused;
        }
        if (!linkTargetLooksInside(root, abs, target)) return refused;
        let real: string;
        try {
          real = await registry.resolveInProject(projectId, [...segments, name].join("/"));
        } catch (e) {
          if (e instanceof PathRefusedError) return refused;
          throw e;
        }
        let tst: fs.Stats;
        try {
          tst = await fs.promises.stat(real);
        } catch {
          return row(name, "Link", "unreadable");
        }
        const modified = tst.mtime.toISOString();
        if (sameFile(real, abs)) {
          // A reparse point that resolves to itself (for example a cloud placeholder): a normal entry.
          return tst.isDirectory()
            ? { ...row(name, "Folder", null, true), modified }
            : { ...row(name, fileType(name), null), size: tst.size, modified };
        }
        return tst.isDirectory()
          ? { ...row(name, "Link", null, true), modified }
          : { ...row(name, "Link", null), size: tst.size, modified };
      })(),
      LINK_TIMEOUT_MS,
    );
  } catch (e) {
    if (e instanceof Error && e.message === "timeout") return row(name, "Link", "unreadable");
    throw e;
  }
}
