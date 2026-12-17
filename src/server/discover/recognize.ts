// Recognises one folder (ADR 0013 rules 3 to 5): read only. Fixed file names only, each resolved with resolveInRoot
// and checked with lstat; read-only git with the ADR 0007 rule 9 prefix. Nothing is written, no project script runs.
import fs from "node:fs";
import path from "node:path";
import type { ProjectStack } from "../../shared/api.ts";
import type { GhOutcome, GhRunner } from "../github/gh.ts";
import { gitReadArgs } from "../git-read.ts";
import { resolveInRoot } from "../project-path.ts";
import { isBranch } from "../registry.ts";
import type { Recognition } from "./classify.ts";
import { readHead, readSmallJson } from "./read-limits.ts";
import { idFromFolderName, nameFromClaudeMd, repoFromRemote, runSuggestion, translationsFrom } from "./text-rules.ts";

export const HEAD_BYTES = 64 * 1024;
export const PACKAGE_JSON_BYTES = 1024 * 1024;
const GIT_MS = 5_000;
const GIT_BYTES = 64 * 1024;
const LS_FILES_BYTES = 1024 * 1024;
const win = process.platform === "win32";
const same = (a: string, b: string) => (win ? a.toLowerCase() === b.toLowerCase() : a === b);

export interface RecognizeDeps {
  git: GhRunner;
}

/** What `lstat` says about a fixed name inside the folder; "none" also for a name that leaves the folder. */
async function kindOf(realFolder: string, rel: string): Promise<"file" | "dir" | "none" | "error"> {
  let abs: string;
  try {
    abs = await resolveInRoot(realFolder, rel);
  } catch (e) {
    // A link that leaves the folder is refused; a failed check is an error.
    return (e as { reason?: string }).reason === "check-failed" ? "error" : "none";
  }
  try {
    const st = await fs.promises.lstat(abs);
    if (st.isFile()) return "file";
    if (st.isDirectory()) return "dir";
    return "none";
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR" ? "none" : "error";
  }
}

const absOf = (realFolder: string, rel: string) => path.join(realFolder, ...rel.split("/"));

type Failed = Extract<Recognition, { ok: false }>;
type Called = { ok: true; stdout: string; exitCode: number } | { ok: false; timedOut: boolean };
const call = async (deps: RecognizeDeps, realFolder: string, args: string[], maxBytes = GIT_BYTES): Promise<Called> => {
  const out: GhOutcome = await deps.git([...gitReadArgs(realFolder), ...args], { timeoutMs: GIT_MS, maxBytes });
  if (out.kind === "done") return { ok: true, stdout: out.stdout, exitCode: out.exitCode };
  return { ok: false, timedOut: out.kind === "timeout" };
};

export async function recognizeFolder(
  deps: RecognizeDeps,
  realFolder: string,
  folderName: string,
): Promise<Recognition> {
  const refuse = (reason: Failed["reason"], timedOut = false): Failed => ({
    ok: false,
    folderName,
    realFolder,
    reason,
    ...(timedOut ? { timedOut: true } : {}),
  });

  // 1. Is there a .git folder or file?
  const dotGit = await kindOf(realFolder, ".git");
  if (dotGit === "error") return refuse("unreadable");
  if (dotGit === "none") return refuse("not-git");

  // 2. Git must say this folder is the top of a clone itself (not a folder inside another clone).
  const top = await call(deps, realFolder, ["rev-parse", "--show-toplevel"]);
  if (!top.ok) return refuse("unreadable", top.timedOut);
  if (top.exitCode !== 0) return refuse("unreadable");
  let toplevel: string;
  try {
    toplevel = await fs.promises.realpath(path.resolve(top.stdout.trim()));
  } catch {
    return refuse("not-git");
  }
  if (!same(toplevel, realFolder)) return refuse("not-git");

  // 3. The GitHub remote. The URL is parsed to owner/name and dropped at once.
  const remote = await call(deps, realFolder, ["remote", "get-url", "origin"]);
  if (!remote.ok) return refuse("unreadable", remote.timedOut);
  const repo = remote.exitCode === 0 ? repoFromRemote(remote.stdout.trim()) : null;
  if (repo === null) return refuse("no-github-remote");

  const id = idFromFolderName(folderName);
  if (id === null) return refuse("bad-id");

  // 4. The default branch: develop, else main (local or origin), else the current branch.
  const refs = await call(deps, realFolder, [
    "for-each-ref",
    "--format=%(refname)",
    "refs/heads/develop",
    "refs/heads/main",
    "refs/remotes/origin/develop",
    "refs/remotes/origin/main",
  ]);
  if (!refs.ok) return refuse("unreadable", refs.timedOut);
  if (refs.exitCode !== 0) return refuse("unreadable");
  const have = new Set(refs.stdout.split(/\r?\n/).map((l) => l.trim()));
  let defaultBranch = "main";
  if (have.has("refs/heads/develop") || have.has("refs/remotes/origin/develop")) defaultBranch = "develop";
  else if (!have.has("refs/heads/main") && !have.has("refs/remotes/origin/main")) {
    const current = await call(deps, realFolder, ["branch", "--show-current"]);
    if (!current.ok) return refuse("unreadable", current.timedOut);
    const name = current.exitCode === 0 ? current.stdout.trim() : "";
    if (name !== "" && isBranch(name)) defaultBranch = name;
  }

  // 5. Fixed files of the folder.
  const [claude, agents, godotRoot, godotGame, pkg] = await Promise.all([
    kindOf(realFolder, "CLAUDE.md"),
    kindOf(realFolder, ".claude/agents"),
    kindOf(realFolder, "project.godot"),
    kindOf(realFolder, "game/project.godot"),
    kindOf(realFolder, "package.json"),
  ]);
  const head = claude === "file" ? await readHead(absOf(realFolder, "CLAUDE.md"), HEAD_BYTES) : null;
  const name = nameFromClaudeMd(head ?? "", folderName);
  const aiTeam = claude === "file" && agents === "dir";

  let stack: ProjectStack = "unknown";
  let godotDir: "." | "game" = ".";
  if (godotRoot === "file" || godotGame === "file") {
    stack = "godot";
    godotDir = godotRoot === "file" ? "." : "game";
  } else if (pkg === "file") stack = "node";

  const scripts: { dev?: boolean; start?: boolean } = {};
  if (stack === "node") {
    const json = await readSmallJson(absOf(realFolder, "package.json"), PACKAGE_JSON_BYTES);
    const s = typeof json === "object" && json !== null ? (json as { scripts?: unknown }).scripts : undefined;
    if (typeof s === "object" && s !== null) {
      scripts.dev = typeof (s as { dev?: unknown }).dev === "string";
      scripts.start = typeof (s as { start?: unknown }).start === "string";
    }
  }

  // 6. Translations from the tracked files (a suggestion only: a failure here is not fatal).
  const files = await call(
    deps,
    realFolder,
    ["ls-files", "-z", "--cached", "--", "*.po", "*.ink", "*.ink.json"],
    LS_FILES_BYTES,
  );
  const translations = files.ok && files.exitCode === 0 ? translationsFrom(files.stdout) : "none";

  return {
    ok: true,
    folderName,
    realFolder,
    name,
    id,
    repo,
    defaultBranch,
    stack,
    aiTeam,
    run: runSuggestion(stack, scripts, godotDir),
    translations,
  };
}
