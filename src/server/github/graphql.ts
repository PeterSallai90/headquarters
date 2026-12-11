import { classifyFailure, FAILURES, type GithubFailure } from "./failures.ts";
import type { GhLimits, GhOutcome, GhRunner } from "./gh.ts";

export type GraphqlResult =
  | { ok: true; data: unknown }
  /** pullRequestMissing: set only when every error is NOT_FOUND at ["repository","pullRequest"] and that field is null. */
  | { ok: false; failure: GithubFailure; pullRequestMissing?: true };

/** What `gh api graphql` answered, before any wording is chosen. Shared by the read and the write path. */
export type GraphqlParsed =
  | { kind: "data"; data: unknown }
  /** The answer holds a GraphQL errors array (types: the "type" of each error, "" when it has none; data: any data next to it). */
  | { kind: "errors"; types: string[]; data?: unknown; pullRequestMissing?: boolean }
  /** Non-zero exit and no errors array. */
  | { kind: "exit" }
  /** Exit 0, but no JSON or no data. */
  | { kind: "unreadable" }
  /** The command did not run to its end (missing, timeout, too large, spawn failed). */
  | { kind: "not-done" };

export function parseGraphqlOutcome(outcome: GhOutcome): GraphqlParsed {
  if (outcome.kind !== "done") return { kind: "not-done" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(outcome.stdout);
  } catch {
    parsed = undefined;
  }
  const obj = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : undefined;
  const errors = obj?.errors;
  if (Array.isArray(errors) && errors.length > 0) {
    const types = errors.map((e) =>
      typeof e === "object" && e !== null && typeof (e as { type?: unknown }).type === "string"
        ? (e as { type: string }).type
        : "",
    );
    const onlyPullPath = errors.every((e) => {
      const err = e as { type?: unknown; path?: unknown } | null;
      const path = err?.path;
      return (
        err?.type === "NOT_FOUND" &&
        Array.isArray(path) &&
        path.length === 2 &&
        path[0] === "repository" &&
        path[1] === "pullRequest"
      );
    });
    const repo = (obj?.data as { repository?: { pullRequest?: unknown } | null } | null | undefined)?.repository;
    const pullRequestMissing = onlyPullPath && !!repo && repo.pullRequest === null;
    return { kind: "errors", types, data: obj?.data, pullRequestMissing };
  }
  if (outcome.exitCode !== 0) return { kind: "exit" };
  if (!obj || !("data" in obj)) return { kind: "unreadable" };
  return { kind: "data", data: obj.data };
}

/** Every value goes in with -f (raw text, never -F, which would read @file). */
export async function ghGraphql(
  run: GhRunner,
  query: string,
  vars: Record<string, string>,
  limits?: GhLimits,
): Promise<GraphqlResult> {
  const args = ["api", "graphql", "-f", `query=${query}`];
  for (const [k, v] of Object.entries(vars)) args.push("-f", `${k}=${v}`);
  const outcome = await run(args, limits);
  const parsed = parseGraphqlOutcome(outcome);
  switch (parsed.kind) {
    case "data":
      return { ok: true, data: parsed.data };
    case "errors":
      return parsed.pullRequestMissing
        ? { ok: false, failure: classifyFailure(outcome, parsed.types), pullRequestMissing: true }
        : { ok: false, failure: classifyFailure(outcome, parsed.types) };
    case "unreadable":
      return { ok: false, failure: FAILURES["bad-output"] };
    default:
      return { ok: false, failure: classifyFailure(outcome) };
  }
}
