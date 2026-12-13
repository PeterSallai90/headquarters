// The follow-up steps after the issue exists (#64, ADR 0006 addendum): put it on the board, set Status to
// Backlog, set Priority. Every step returns a StepResult and never throws on a GitHub failure.
// setBoardOption() is the only caller of SET_FIELD_OPTION: no other field or option can reach GitHub.
import type { StepResult } from "../../shared/api.ts";
import type { BoardIds, IssueItems } from "./boards.ts";
import { readIssueItems } from "./boards.ts";
import { readParentLink } from "./epics.ts";
import { type StepName, stepFailure, WRITE_FAILED, WRITE_FAILURES, type WriteFailure } from "./failures.ts";
import type { GhRunner } from "./gh.ts";
import { addedItemId, ghMutate, MUTATIONS, type WriteResult } from "./write.ts";

export type Sleep = (ms: number) => Promise<void>;
export const RECHECK_MS = 1000;

export type BoardTarget = { field: "priority"; optionId: string } | { field: "status" };

/**
 * Sets one single-select field of a board item. Priority: only to an option the board's Priority field has.
 * Status: only to the board's Backlog option; there is no parameter that could carry another option.
 * The ids come from the boards read of the same request. Anything else is refused without a gh call.
 */
export async function setBoardOption(
  run: GhRunner,
  board: BoardIds,
  itemId: string,
  target: BoardTarget,
): Promise<WriteResult> {
  const refused: WriteResult = { kind: "failed", failure: WRITE_FAILED };
  if (typeof itemId !== "string" || itemId === "") return refused;
  if (target.field === "status") {
    if (!board.status) return refused;
    return ghMutate(run, MUTATIONS.SET_FIELD_OPTION, {
      projectId: board.projectId,
      itemId,
      fieldId: board.status.fieldId,
      optionId: board.status.backlogOptionId,
    });
  }
  if (target.field === "priority") {
    const prio = board.priority;
    if (!prio || typeof target.optionId !== "string" || !prio.options.some((o) => o.id === target.optionId)) {
      return refused;
    }
    return ghMutate(run, MUTATIONS.SET_FIELD_OPTION, {
      projectId: board.projectId,
      itemId,
      fieldId: prio.fieldId,
      optionId: target.optionId,
    });
  }
  return refused;
}

export const stepFailed = (step: StepName, f: WriteFailure): StepResult => ({
  state: "failed",
  ...stepFailure(step, f),
});
const unexpected = (step: StepName): StepResult => stepFailed(step, WRITE_FAILED);

export interface BoardOutcome {
  result: StepResult;
  /** The item of this issue on the board, when there is one. */
  itemId: string | null;
}

/** Check, add, re-check: the board may have added the issue itself (auto-add), so look before and after. */
export async function boardStep(
  run: GhRunner,
  sleep: Sleep,
  repo: string,
  number: number,
  board: BoardIds,
  issueId: string,
  items: IssueItems["items"],
): Promise<BoardOutcome> {
  try {
    const have = items.find((i) => i.projectId === board.projectId);
    if (have) return { result: { state: "already" }, itemId: have.id };
    const w = await ghMutate(run, MUTATIONS.ADD_PROJECT_ITEM, { projectId: board.projectId, contentId: issueId });
    if (w.kind === "ok") return { result: { state: "done" }, itemId: addedItemId(w.data) ?? null };
    // The answer is an error or unclear: the board's own workflow may have won the race. Look once more.
    await sleep(RECHECK_MS);
    const again = await readIssueItems(run, repo, number);
    const found = again.ok ? again.read.items.find((i) => i.projectId === board.projectId) : undefined;
    if (found) return { result: { state: w.kind === "unknown" ? "done" : "already" }, itemId: found.id };
    return { result: stepFailed("board", w.failure), itemId: null };
  } catch {
    return { result: unexpected("board"), itemId: null };
  }
}

/** Status: Backlog, only when Headquarters added the item itself and the board does not set Status on its own. */
export async function statusStep(
  run: GhRunner,
  board: BoardIds,
  itemId: string | null,
  boardResult: StepResult,
): Promise<StepResult> {
  try {
    if (boardResult.state === "failed" || boardResult.state === "not-tried") return { state: "not-tried" };
    if (boardResult.state !== "done" || !board.status || board.boardSetsStatus) return { state: "skipped" };
    if (itemId === null) return unexpected("status");
    const w = await setBoardOption(run, board, itemId, { field: "status" });
    return w.kind === "ok" ? { state: "done" } : stepFailed("status", w.failure);
  } catch {
    return unexpected("status");
  }
}

/** Priority: the option the owner chose, by name; its id comes from the fresh boards read. */
export async function priorityStep(
  run: GhRunner,
  board: BoardIds,
  itemId: string | null,
  boardResult: StepResult,
  priority: string | null,
): Promise<StepResult> {
  try {
    if (priority === null || !board.priority) return { state: "skipped" };
    if (boardResult.state === "failed" || boardResult.state === "not-tried") return { state: "not-tried" };
    const option = board.priority.options.find((o) => o.name === priority);
    if (!option || itemId === null) return unexpected("priority");
    const w = await setBoardOption(run, board, itemId, { field: "priority", optionId: option.id });
    return w.kind === "ok" ? { state: "done" } : stepFailed("priority", w.failure);
  } catch {
    return unexpected("priority");
  }
}

/**
 * Links the new issue under an epic. The only caller of ADD_SUB_ISSUE: the ids come from the step's own read,
 * and empty or equal ids are refused without a gh call. Never replaces a parent.
 */
export async function linkParent(run: GhRunner, epicId: string, childId: string): Promise<WriteResult> {
  if (typeof epicId !== "string" || typeof childId !== "string" || epicId === "" || childId === "") {
    return { kind: "failed", failure: WRITE_FAILED };
  }
  if (epicId === childId) return { kind: "failed", failure: WRITE_FAILED };
  return ghMutate(run, MUTATIONS.ADD_SUB_ISSUE, { issueId: epicId, subIssueId: childId });
}

const MAX_SUB_ISSUES = 100;

/** Parent: check before linking, link once, re-check after an unclear answer. Never throws. */
export async function parentStep(
  run: GhRunner,
  sleep: Sleep,
  repo: string,
  number: number,
  parent: number | null,
): Promise<StepResult> {
  try {
    if (parent === null) return { state: "skipped" };
    const read = await readParentLink(run, repo, number, parent);
    if (!read.ok) return stepFailed("parent", read.failure);
    const { childId, childParent, epic } = read.link;
    if (childParent === parent) return { state: "already" };
    if (childParent !== null) return stepFailed("parent", WRITE_FAILURES.mismatch);
    if (epic === null || !epic.open || !epic.isEpic) return stepFailed("parent", WRITE_FAILURES["choice-gone"]);
    if (epic.subIssues >= MAX_SUB_ISSUES) {
      return {
        state: "failed",
        code: "failed",
        message: "The epic already has 100 sub-issues, the most GitHub allows.",
      };
    }
    const w = await linkParent(run, epic.id, childId);
    if (w.kind === "ok") return { state: "done" };
    await sleep(RECHECK_MS);
    const again = await readParentLink(run, repo, number, parent);
    if (again.ok && again.link.childParent === parent) return { state: "done" };
    return stepFailed("parent", w.failure);
  } catch {
    return unexpected("parent");
  }
}
