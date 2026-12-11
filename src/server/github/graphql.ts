import { classifyFailure, FAILURES, type GithubFailure } from "./failures.ts";
import type { GhLimits, GhRunner } from "./gh.ts";

export type GraphqlResult = { ok: true; data: unknown } | { ok: false; failure: GithubFailure };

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
  if (outcome.kind !== "done") return { ok: false, failure: classifyFailure(outcome) };
  let parsed: unknown;
  try {
    parsed = JSON.parse(outcome.stdout);
  } catch {
    parsed = undefined;
  }
  const obj = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : undefined;
  const errors = obj?.errors;
  if (Array.isArray(errors) && errors.length > 0) {
    const types = errors.flatMap((e) =>
      typeof e === "object" && e !== null && typeof (e as { type?: unknown }).type === "string"
        ? [(e as { type: string }).type]
        : [],
    );
    return { ok: false, failure: classifyFailure(outcome, types) };
  }
  if (outcome.exitCode !== 0) return { ok: false, failure: classifyFailure(outcome) };
  if (!obj || !("data" in obj)) return { ok: false, failure: FAILURES["bad-output"] };
  return { ok: true, data: obj.data };
}
