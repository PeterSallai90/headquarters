// The three read-only git calls of a backup scan (ADR 0007 addendum). Every call starts with the same
// prefix: --no-optional-locks keeps `git status` from refreshing .git/index, and core.fsmonitor=false
// keeps git from running a monitor program the project configured. No call writes and none needs GitHub.
import fs from "node:fs";
import path from "node:path";
import type { BackupErrorCode } from "../../shared/api.ts";
import type { GhRunner } from "../github/gh.ts";

export interface GitFiles {
  /** Entries git reports as ignored; a path ending in "/" is a folder an ignore pattern matches as a whole. */
  ignored: { path: string; isDir: boolean }[];
  untracked: string[];
  tracked: string[];
}
export type GitFilesResult = ({ ok: true } & GitFiles) | { ok: false; code: BackupErrorCode };

const BIG = 16 * 1024 * 1024;
const win = process.platform === "win32";
const same = (a: string, b: string) => (win ? a.toLowerCase() === b.toLowerCase() : a === b);

/** Is realRoot the top of a git clone? (`rev-parse --show-toplevel` must name the folder itself.) */
export async function checkClone(
  git: GhRunner,
  realRoot: string,
): Promise<"ok" | "not-a-repo" | "git-missing" | "git-failed"> {
  const prefix = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-C", realRoot];
  const top = await git([...prefix, "rev-parse", "--show-toplevel"], { timeoutMs: 15_000 });
  if (top.kind === "missing") return "git-missing";
  if (top.kind !== "done") return "git-failed";
  if (top.exitCode === 128) return "not-a-repo";
  if (top.exitCode !== 0) return "git-failed";
  let toplevel: string;
  try {
    toplevel = await fs.promises.realpath(path.resolve(top.stdout.trim()));
  } catch {
    return "not-a-repo";
  }
  return same(toplevel, realRoot) ? "ok" : "not-a-repo";
}

export async function readGitFiles(git: GhRunner, realRoot: string): Promise<GitFilesResult> {
  const prefix = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-C", realRoot];
  const clone = await checkClone(git, realRoot);
  if (clone !== "ok") return { ok: false, code: clone };

  const status = await git(
    [
      ...prefix,
      "status",
      "--porcelain=v1",
      "-z",
      "--ignored=matching",
      "--untracked-files=all",
      "--no-renames",
      "--ignore-submodules=all",
    ],
    { timeoutMs: 30_000, maxBytes: BIG },
  );
  if (status.kind === "too-large") return { ok: false, code: "too-many-files" };
  if (status.kind !== "done" || status.exitCode !== 0) return { ok: false, code: "git-failed" };
  const ignored: GitFiles["ignored"] = [];
  const untracked: string[] = [];
  for (const entry of status.stdout.split("\0")) {
    if (entry.length < 4 || entry[2] !== " ") continue;
    const code = entry.slice(0, 2);
    const p = entry.slice(3);
    if (code === "!!") ignored.push({ path: p, isDir: p.endsWith("/") });
    else if (code === "??" && !p.endsWith("/")) untracked.push(p);
  }

  const list = await git([...prefix, "ls-files", "-z", "--cached"], { timeoutMs: 30_000, maxBytes: BIG });
  if (list.kind === "too-large") return { ok: false, code: "too-many-files" };
  if (list.kind !== "done" || list.exitCode !== 0) return { ok: false, code: "git-failed" };
  const tracked = list.stdout.split("\0").filter((p) => p !== "");
  return { ok: true, ignored, untracked, tracked };
}
