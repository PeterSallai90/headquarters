// Builds the list of files to back up for one project. It only reads: file names, sizes and times,
// never file content, and it never follows a link (ADR 0003, ADR 0007 addendum).
import fs from "node:fs";
import path from "node:path";
import type { BackupErrorCode, BackupSource, IncludeCategory, SkipReason } from "../../shared/api.ts";
import { MAX_DEPTH, MAX_FILES } from "../../shared/backup-rules.ts";
import type { GhRunner } from "../github/gh.ts";
import { normalizeRelative, PathRefusedError, resolveInRoot } from "../project-path.ts";
import { readGitFiles } from "./git-files.ts";
import { excludedBy, includedBy } from "./rules.ts";

export interface ScanFile {
  /** "/" separated, relative to the project. */
  rel: string;
  segments: string[];
  size: number;
  mtimeMs: number;
  source: BackupSource;
  category: IncludeCategory | null;
  /** For ignored files: the entry git reported (a folder such as "previews/", or the file). */
  entry: string | null;
}
export interface ScanResult {
  realRoot: string;
  files: ScanFile[];
  excluded: { path: string; rule: string; reason: string }[];
  skipped: { path: string; reason: SkipReason }[];
}
export type ScanOutcome = ({ ok: true } & ScanResult) | { ok: false; code: BackupErrorCode };

const win = process.platform === "win32";
const same = (a: string, b: string) => (win ? a.toLowerCase() === b.toLowerCase() : a === b);

class ScanLimit extends Error {}

/**
 * The no-link rule: the real location of the path must be the path itself, so no segment is a link.
 * Returns the absolute path to use, or null when a segment is a link (or the path cannot be resolved).
 */
export async function resolveLinkFree(realRoot: string, segments: readonly string[]): Promise<string | null> {
  try {
    const resolved = await resolveInRoot(realRoot, segments.join("/"));
    return same(resolved, path.join(realRoot, ...segments)) ? resolved : null;
  } catch (e) {
    if (e instanceof PathRefusedError) return null;
    throw e;
  }
}

/** One clean segment, or null when the name is not allowed (Windows device names, odd characters...). */
function cleanName(name: string): string | null {
  try {
    const s = normalizeRelative(name);
    return s.length === 1 && s[0] === name ? name : null;
  } catch {
    return null;
  }
}

function skipReasonOf(e: unknown): SkipReason {
  const code = (e as NodeJS.ErrnoException | undefined)?.code;
  if (code === "ENOENT" || code === "ENOTDIR") return "gone";
  if (code === "EACCES" || code === "EPERM") return "no-permission";
  return "locked";
}

export async function scanProject(project: { folder: string }, deps: { git: GhRunner }): Promise<ScanOutcome> {
  let realRoot: string;
  try {
    realRoot = await fs.promises.realpath(project.folder);
    if (!(await fs.promises.stat(realRoot)).isDirectory()) return { ok: false, code: "folder-not-found" };
  } catch {
    return { ok: false, code: "folder-not-found" };
  }
  const git = await readGitFiles(deps.git, realRoot);
  if (!git.ok) return { ok: false, code: git.code };

  const files = new Map<string, ScanFile>();
  const excluded = new Map<string, { path: string; rule: string; reason: string }>();
  const skipped: ScanResult["skipped"] = [];
  const keyOf = (segments: readonly string[]) => (win ? segments.join("/").toLowerCase() : segments.join("/"));
  const add = (file: ScanFile) => {
    const key = keyOf(file.segments);
    if (files.has(key)) return;
    if (files.size >= MAX_FILES) throw new ScanLimit();
    files.set(key, file);
  };
  const skip = (p: string, reason: SkipReason) => skipped.push({ path: p, reason });

  async function walk(dirAbs: string, segments: string[], entry: string, depth: number): Promise<void> {
    if (depth > MAX_DEPTH) throw new ScanLimit();
    let dirents: fs.Dirent[];
    try {
      dirents = await fs.promises.readdir(dirAbs, { withFileTypes: true });
    } catch (e) {
      skip(`${segments.join("/")}/`, skipReasonOf(e));
      return;
    }
    dirents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const d of dirents) {
      const name = cleanName(d.name);
      const shown = [...segments, d.name].join("/");
      if (name === null) {
        skip(shown, "name-not-allowed");
        continue;
      }
      const childSegments = [...segments, name];
      const isDir = d.isDirectory();
      const rule = excludedBy(childSegments, isDir);
      if (rule) {
        excluded.set(shown, { path: isDir ? `${shown}/` : shown, rule: rule.rule, reason: rule.reason });
        continue;
      }
      if (d.isSymbolicLink()) skip(shown, "link");
      else if (isDir) await walk(path.join(dirAbs, name), childSegments, entry, depth + 1);
      else if (d.isFile()) {
        try {
          const st = await fs.promises.lstat(path.join(dirAbs, name));
          if (!st.isFile()) skip(shown, st.isSymbolicLink() ? "link" : "special-file");
          else {
            add({
              rel: childSegments.join("/"),
              segments: childSegments,
              size: st.size,
              mtimeMs: st.mtimeMs,
              source: "ignored",
              category: null,
              entry,
            });
          }
        } catch (e) {
          skip(shown, skipReasonOf(e));
        }
      } else skip(shown, "special-file");
    }
  }

  try {
    // Source "ignored": every ignored file that is not on the exclusion list.
    for (const item of git.ignored) {
      const raw = item.path.replace(/\/$/, "");
      let segments: string[];
      try {
        segments = normalizeRelative(raw);
      } catch {
        skip(item.path, "name-not-allowed");
        continue;
      }
      const rule = excludedBy(segments, item.isDir);
      if (rule) {
        excluded.set(item.path, { path: item.path, rule: rule.rule, reason: rule.reason });
        continue;
      }
      if ((await resolveLinkFree(realRoot, segments)) === null) {
        skip(item.path, "link");
        continue;
      }
      const abs = path.join(realRoot, ...segments);
      try {
        const st = await fs.promises.lstat(abs);
        if (st.isSymbolicLink()) skip(item.path, "link");
        else if (st.isDirectory()) await walk(abs, segments, item.path, 1);
        else if (st.isFile()) {
          add({
            rel: segments.join("/"),
            segments,
            size: st.size,
            mtimeMs: st.mtimeMs,
            source: "ignored",
            category: null,
            entry: item.path,
          });
        } else skip(item.path, "special-file");
      } catch (e) {
        skip(item.path, skipReasonOf(e));
      }
    }
    // Sources "untracked" and "tracked": only files that match an always-included pattern.
    for (const [list, source] of [
      [git.untracked, "untracked"],
      [git.tracked, "tracked"],
    ] as const) {
      for (const p of list) {
        const category = includedBy(p.split("/"));
        if (category === null) continue;
        let segments: string[];
        try {
          segments = normalizeRelative(p);
        } catch {
          skip(p, "name-not-allowed");
          continue;
        }
        if (excludedBy(segments, false)) continue;
        if (files.has(keyOf(segments))) continue;
        if ((await resolveLinkFree(realRoot, segments)) === null) {
          skip(p, "link");
          continue;
        }
        try {
          const st = await fs.promises.lstat(path.join(realRoot, ...segments));
          if (st.isSymbolicLink()) skip(p, "link");
          else if (st.isFile()) {
            add({
              rel: segments.join("/"),
              segments,
              size: st.size,
              mtimeMs: st.mtimeMs,
              source,
              category,
              entry: null,
            });
          }
          // A folder here is a submodule: git holds it, it is not a file.
        } catch (e) {
          // Deleted in the working copy: git holds a tracked file; nothing to back up.
          if (skipReasonOf(e) !== "gone" || source === "untracked") skip(p, skipReasonOf(e));
        }
      }
    }
  } catch (e) {
    if (e instanceof ScanLimit) return { ok: false, code: "too-many-files" };
    throw e;
  }
  const list = [...files.values()].sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  return { ok: true, realRoot, files: list, excluded: [...excluded.values()], skipped };
}
