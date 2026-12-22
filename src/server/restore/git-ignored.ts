// One read-only git call for a restore: which of these paths does git ignore right now (ADR 0008)?
// The paths go on stdin (NUL separated), never into the argument array.
import fs from "node:fs";
import { resolveLinkFree } from "../backup/scan.ts";
import type { GhRunner } from "../github/gh.ts";

export type IgnoredResult =
  | { ok: true; ignored: Map<string, boolean>; linked: Set<string> }
  | { ok: false; code: "git-failed" | "git-missing" };

const BIG = 16 * 1024 * 1024;

export async function checkIgnored(
  git: GhRunner,
  realRoot: string,
  allPaths: readonly string[],
  /** Called after each link check of a path (before and after the git call), for progress reporting. */
  checked: (path: string) => void = () => {},
): Promise<IgnoredResult> {
  const ignored = new Map<string, boolean>();
  // A path that cannot be resolved link-free is "linked": never sent to git (git stops with a fatal error for a
  // path beyond a symbolic link on Linux), never reported ignored, and refused by the caller as a link.
  const linked = new Set<string>();
  // The root is resolved first: a root given in another form (8.3 short names, other case) must not make a
  // normal folder look like a link.
  let root = realRoot;
  try {
    root = await fs.promises.realpath(realRoot);
  } catch {
    // keep the given root; the per-path check below decides
  }
  const isLinked = async (p: string): Promise<boolean> => {
    try {
      return (await resolveLinkFree(root, p.split("/"))) === null;
    } catch {
      return true;
    }
  };
  const paths: string[] = [];
  for (const p of allPaths) {
    if (await isLinked(p)) linked.add(p);
    else paths.push(p);
    checked(p);
  }
  if (paths.length === 0) return { ok: true, ignored, linked };
  const out = await git(
    [
      "--no-optional-locks",
      "-c",
      "core.fsmonitor=false",
      "-C",
      realRoot,
      "check-ignore",
      "-z",
      "--stdin",
      "--verbose",
      "--non-matching",
    ],
    { input: `${paths.join("\0")}\0`, timeoutMs: 60_000, maxBytes: BIG },
  );
  if (out.kind === "missing") return { ok: false, code: "git-missing" };
  // Exit 0 (some ignored) and 1 (none ignored) are normal.
  if (out.kind !== "done" || (out.exitCode !== 0 && out.exitCode !== 1)) return { ok: false, code: "git-failed" };
  const fields = out.stdout.split("\0");
  if (fields[fields.length - 1] === "") fields.pop();
  if (fields.length !== paths.length * 4) return { ok: false, code: "git-failed" };
  for (let n = 0; n < paths.length; n++) {
    const pattern = fields[n * 4 + 2] ?? "";
    const path = paths[n] as string;
    if (fields[n * 4 + 3] !== path) return { ok: false, code: "git-failed" };
    ignored.set(path, pattern !== "" && !pattern.startsWith("!"));
  }
  // A link made while git ran counts as a link too.
  for (const p of paths) {
    if (await isLinked(p)) {
      linked.add(p);
      ignored.delete(p);
    }
    checked(p);
  }
  return { ok: true, ignored, linked };
}
