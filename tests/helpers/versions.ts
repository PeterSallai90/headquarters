// #99: helpers for the version read. No process is started and no network is used (except git in temp folders).
import type { GhOutcome, GhRunner } from "../../src/server/github/gh.ts";

export const MIB = 1024 * 1024;

export const blob = (text: string, over: Record<string, unknown> = {}) => ({
  text,
  byteSize: Buffer.byteLength(text),
  isBinary: false,
  isTruncated: false,
  ...over,
});
export const godotFile = (version: string, extra = "") =>
  `config_version=5\n\n[application]\n\nconfig/name="Example"\nconfig/version="${version}"\n${extra}`;
export const pkgFile = (version: unknown) => JSON.stringify({ name: "example", version });

/** The GraphQL answer of the version query: tag names plus the two files (null = file does not exist). */
export function versionJson(tags: string[], files: { godot?: unknown | null; pkg?: unknown | null } = {}): string {
  return JSON.stringify({
    data: {
      repository: {
        refs: { nodes: tags.map((name) => ({ name })) },
        godot: files.godot ?? null,
        pkg: files.pkg ?? null,
      },
    },
  });
}
export const okOutcome = (stdout: string): GhOutcome => ({ kind: "done", exitCode: 0, stdout, stderr: "" });
export const notFoundOutcome: GhOutcome = {
  kind: "done",
  exitCode: 1,
  stdout: JSON.stringify({
    data: { repository: null },
    errors: [{ type: "NOT_FOUND", path: ["repository"], message: "Could not resolve to a Repository" }],
  }),
  stderr: "",
};
export const rateLimitOutcome: GhOutcome = {
  kind: "done",
  exitCode: 1,
  stdout: "",
  stderr: "gh: API rate limit exceeded",
};
export const failureOutcomes: Record<string, GhOutcome> = {
  timeout: { kind: "timeout" },
  "rate limit": rateLimitOutcome,
  "repo missing": notFoundOutcome,
  "gh missing": { kind: "missing" },
};

export interface RecordedGh {
  run: GhRunner;
  calls: { args: string[]; input: string | undefined; timeoutMs: number | undefined }[];
}
/** Records every call with its limits; the handler picks the answer (the last list entry repeats). */
export function recordingGh(
  answer: GhOutcome | GhOutcome[] | ((n: number) => GhOutcome | Promise<GhOutcome>),
): RecordedGh {
  const calls: RecordedGh["calls"] = [];
  const run: GhRunner = async (args, opts) => {
    calls.push({ args: [...args], input: opts?.input, timeoutMs: opts?.timeoutMs });
    const n = calls.length - 1;
    if (typeof answer === "function") return answer(n);
    return Array.isArray(answer) ? (answer[Math.min(n, answer.length - 1)] as GhOutcome) : answer;
  };
  return { run, calls };
}
/** The value of a "-f name=value" pair of a gh api graphql call. */
export function variable(args: readonly string[], name: string): string | undefined {
  for (let i = 0; i < args.length - 1; i++) {
    if (args[i] === "-f" && (args[i + 1] as string).startsWith(`${name}=`))
      return (args[i + 1] as string).slice(name.length + 1);
  }
  return undefined;
}
