// The only file that sends a GitHub write (ADR 0006 rules 1 and 2). Every write is one of the constant
// strings below, sent as JSON on stdin; no text from the owner is ever part of the command line.
import { classifyWriteFailure, WRITE_FAILED, WRITE_FAILURES, type WriteFailure } from "./failures.ts";
import type { GhRunner } from "./gh.ts";
import { parseGraphqlOutcome } from "./graphql.ts";

/**
 * The allowlist. Adding an entry needs a new decision row (D10, D14 and the decision row of #64), not just code.
 * ADD_PROJECT_ITEM and SET_FIELD_OPTION are called only by issue-steps.ts, the latter through one typed wrapper
 * that limits it to the board's Priority field and to Status = Backlog.
 * ADD_SUB_ISSUE is called only by linkParent() in issue-steps.ts (never replaceParent, never a removal).
 */
export const MUTATIONS = {
  CREATE_ISSUE:
    "mutation($repositoryId: ID!, $title: String!, $body: String!, $labelIds: [ID!], $milestoneId: ID) { createIssue(input: {repositoryId: $repositoryId, title: $title, body: $body, labelIds: $labelIds, milestoneId: $milestoneId}) { issue { number } } }",
  ADD_COMMENT:
    "mutation($subjectId: ID!, $body: String!) { addComment(input: {subjectId: $subjectId, body: $body}) { commentEdge { node { url } } } }",
  REMOVE_LABELS:
    "mutation($labelableId: ID!, $labelIds: [ID!]!) { removeLabelsFromLabelable(input: {labelableId: $labelableId, labelIds: $labelIds}) { clientMutationId } }",
  ADD_PROJECT_ITEM:
    "mutation($projectId: ID!, $contentId: ID!) { addProjectV2ItemById(input: {projectId: $projectId, contentId: $contentId}) { item { id } } }",
  SET_FIELD_OPTION:
    "mutation($projectId: ID!, $itemId: ID!, $fieldId: ID!, $optionId: String!) { updateProjectV2ItemFieldValue(input: {projectId: $projectId, itemId: $itemId, fieldId: $fieldId, value: {singleSelectOptionId: $optionId}}) { projectV2Item { id } } }",
  ADD_SUB_ISSUE:
    "mutation($issueId: ID!, $subIssueId: ID!) { addSubIssue(input: {issueId: $issueId, subIssueId: $subIssueId}) { issue { number } subIssue { number } } }",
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

/** The comment url of an addComment answer, or undefined when the answer is not what GitHub promises. */
export function addedCommentUrl(data: unknown): string | undefined {
  const url = rec(rec(rec(rec(data)?.addComment)?.commentEdge)?.node)?.url;
  return typeof url === "string" && url !== "" ? url : undefined;
}

/** The item id of an addProjectV2ItemById answer, or undefined when the answer is not what GitHub promises. */
export function addedItemId(data: unknown): string | undefined {
  const id = rec(rec(rec(data)?.addProjectV2ItemById)?.item)?.id;
  return typeof id === "string" && id !== "" ? id : undefined;
}
const fieldItemId = (data: unknown): string | undefined => {
  const id = rec(rec(rec(data)?.updateProjectV2ItemFieldValue)?.projectV2Item)?.id;
  return typeof id === "string" && id !== "" ? id : undefined;
};

const subIssueNumber = (data: unknown): number | undefined => {
  const n = rec(rec(rec(data)?.addSubIssue)?.subIssue)?.number;
  return typeof n === "number" && Number.isInteger(n) && n > 0 ? n : undefined;
};

const SHAPE_OK: Record<MutationText, (data: unknown) => boolean> = {
  [MUTATIONS.CREATE_ISSUE]: (data) => createdIssueNumber(data) !== undefined,
  [MUTATIONS.ADD_COMMENT]: (data) => addedCommentUrl(data) !== undefined,
  [MUTATIONS.REMOVE_LABELS]: (data) => rec(rec(data)?.removeLabelsFromLabelable) !== undefined,
  [MUTATIONS.ADD_PROJECT_ITEM]: (data) => addedItemId(data) !== undefined,
  [MUTATIONS.SET_FIELD_OPTION]: (data) => fieldItemId(data) !== undefined,
  [MUTATIONS.ADD_SUB_ISSUE]: (data) => subIssueNumber(data) !== undefined,
};
const allStrings = (v: Record<string, unknown>, keys: readonly string[]): boolean =>
  hasExactKeys(v, keys) && keys.every((k) => typeof v[k] === "string" && v[k] !== "");

const hasExactKeys = (v: Record<string, unknown>, keys: readonly string[]): boolean => {
  const own = Object.keys(v).sort();
  return own.length === keys.length && own.every((k, i) => k === keys[i]);
};

/**
 * The exact variables an answer-a-decision write may carry (the issue-creation write is checked by its caller).
 * Removing labels is limited to exactly one label id.
 */
const VARIABLES_OK: Partial<Record<MutationText, (v: Record<string, unknown>) => boolean>> = {
  [MUTATIONS.ADD_COMMENT]: (v) =>
    hasExactKeys(v, ["body", "subjectId"]) && typeof v.subjectId === "string" && typeof v.body === "string",
  [MUTATIONS.REMOVE_LABELS]: (v) =>
    hasExactKeys(v, ["labelIds", "labelableId"]) &&
    typeof v.labelableId === "string" &&
    Array.isArray(v.labelIds) &&
    v.labelIds.length === 1 &&
    typeof v.labelIds[0] === "string",
  [MUTATIONS.ADD_PROJECT_ITEM]: (v) => allStrings(v, ["contentId", "projectId"]),
  [MUTATIONS.SET_FIELD_OPTION]: (v) => allStrings(v, ["fieldId", "itemId", "optionId", "projectId"]),
  [MUTATIONS.ADD_SUB_ISSUE]: (v) => allStrings(v, ["issueId", "subIssueId"]) && v.issueId !== v.subIssueId,
};

export async function ghMutate(
  run: GhRunner,
  mutation: MutationText,
  variables: Record<string, unknown>,
): Promise<WriteResult> {
  // Checked at run time as well: a cast cannot smuggle another string through.
  if (!(Object.values(MUTATIONS) as string[]).includes(mutation)) return { kind: "failed", failure: WRITE_FAILED };
  const variablesOk = VARIABLES_OK[mutation];
  if (variablesOk && !variablesOk(variables)) return { kind: "failed", failure: WRITE_FAILED };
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
