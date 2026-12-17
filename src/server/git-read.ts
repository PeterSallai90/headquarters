// Read-only git helpers shared by backup, restore and version (ADR 0007 rule 9).
import fs from "node:fs";
import path from "node:path";
import type { GhRunner } from "./github/gh.ts";

const win = process.platform === "win32";
const same = (a: string, b: string) => (win ? a.toLowerCase() === b.toLowerCase() : a === b);

/** Start of every read-only git call: no index refresh, no monitor program, fixed folder. */
export const gitReadArgs = (realRoot: string): string[] => [
  "--no-optional-locks",
  "-c",
  "core.fsmonitor=false",
  "-C",
  realRoot,
];

/** Is realRoot the top of a git clone? (`rev-parse --show-toplevel` must name the folder itself.) */
export async function checkClone(
  git: GhRunner,
  realRoot: string,
): Promise<"ok" | "not-a-repo" | "git-missing" | "git-failed"> {
  const top = await git([...gitReadArgs(realRoot), "rev-parse", "--show-toplevel"], { timeoutMs: 15_000 });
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
