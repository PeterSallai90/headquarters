// The only file that sends a GitHub write (ADR 0006 rules 1 and 2). Every write is one of the constant
// strings below, sent as JSON on stdin; no text from the owner is ever part of the command line.
import { classifyWriteFailure, WRITE_FAILED, WRITE_FAILURES, type WriteFailure } from "./failures.ts";
import type { GhRunner } from "./gh.ts";
import { parseGraphqlOutcome } from "./graphql.ts";

/** The allowlist. Adding an entry needs a new decision row (D10), not just code. */
export const MUTATIONS = {
  CREATE_ISSUE:
    "mutation($repositoryId: ID!, $title: String!, $body: String!, $labelIds: [ID!], $milestoneId: ID) { createIssue(input: {repositoryId: $repositoryId, title: $title, body: $body, labelIds: $labelIds, milestoneId: $milestoneId}) { issue { number } } }",
} as const;
export type MutationText = (typeof MUTATIONS)[keyof typeof MUTATIONS];

export type WriteResult =
  /** Done; data was checked against the shape the allowlisted write promises. */
  | { kind: "ok"; data: unknown }
  /** Nothing was written. */
  | { kind: "failed"; failure: WriteFailure }
  /** It may have been written (timeout, lost connection, unreadable answer). */
  | { kind: "unknown"; failure: WriteFailure };

const rec = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;

/** The issue number of a createIssue answer, or undefined when the answer is not what GitHub promises. */
export function createdIssueNumber(data: unknown): number | undefined {
  const n = rec(rec(rec(data)?.createIssue)?.issue)?.number;
  return typeof n === "number" && Number.isInteger(n) && n > 0 ? n : undefined;
}

const SHAPE_OK: Record<MutationText, (data: unknown) => boolean> = {
  [MUTATIONS.CREATE_ISSUE]: (data) => createdIssueNumber(data) !== undefined,
};

export async function ghMutate(
  run: GhRunner,
  mutation: MutationText,
  variables: Record<string, unknown>,
): Promise<WriteResult> {
  // Checked at run time as well: a cast cannot smuggle another string through.
  if (!(Object.values(MUTATIONS) as string[]).includes(mutation)) return { kind: "failed", failure: WRITE_FAILED };
  const outcome = await run(["api", "graphql", "--input", "-"], {
    input: JSON.stringify({ query: mutation, variables }),
  });
  const parsed = parseGraphqlOutcome(outcome);
  // An answer that carries the promised result counts as written, even with errors next to it.
  if (parsed.kind === "errors" && SHAPE_OK[mutation](parsed.data)) return { kind: "ok", data: parsed.data };
  if (parsed.kind === "data") {
    // The write happened; an answer without the promised shape still means "probably created".
    if (SHAPE_OK[mutation](parsed.data)) return { kind: "ok", data: parsed.data };
    return { kind: "unknown", failure: WRITE_FAILURES["unknown-outcome"] };
  }
  if (parsed.kind === "unreadable") return { kind: "unknown", failure: WRITE_FAILURES["unknown-outcome"] };
  return classifyWriteFailure(outcome, parsed.kind === "errors" ? parsed.types : null);
}
