// One read-only git call for a restore: which of these paths does git ignore right now (ADR 0008)?
// The paths go on stdin (NUL separated), never into the argument array.
import type { GhRunner } from "../github/gh.ts";

export type IgnoredResult =
  | { ok: true; ignored: Map<string, boolean> }
  | { ok: false; code: "git-failed" | "git-missing" };

const BIG = 16 * 1024 * 1024;

export async function checkIgnored(git: GhRunner, realRoot: string, paths: readonly string[]): Promise<IgnoredResult> {
  const ignored = new Map<string, boolean>();
  if (paths.length === 0) return { ok: true, ignored };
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
  return { ok: true, ignored };
}
