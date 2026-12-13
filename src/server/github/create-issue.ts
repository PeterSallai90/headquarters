// Creates one issue for one confirmation (ADR 0006 and its addendum for #64). The order matters:
// claim (synchronous) -> fresh boards read (a read, only when a board was chosen) -> start log line ->
// fresh repository read -> resolve names to ids -> look-up (only after an unclear earlier try) -> the issue ->
// board, Status, Priority steps -> end log line.
// Once the issue number is known the confirmation is only ever "sending" or "done", never "failed" or "unknown".
import type {
  EpicsPart,
  IssueOptionsOk,
  NewIssueAnswer,
  NewIssueRequest,
  NewIssueSteps,
  StepResult,
} from "../../shared/api.ts";
import { type ConfirmationStore, fingerprintOf } from "../writes/confirmations.ts";
import type { WriteLog, WriteLogEntry } from "../writes/write-log.ts";
import {
  type BoardIds,
  type BoardsResult,
  type IssueItems,
  readBoards,
  readIssueItems,
  toBoardsPart,
} from "./boards.ts";
import { readEpics } from "./epics.ts";
import { FAILURES, WRITE_FAILURES, type WriteFailure } from "./failures.ts";
import type { GhRunner } from "./gh.ts";
import { ghGraphql } from "./graphql.ts";
import { type IssueOptionsData, readIssueOptions, toOptionsAnswer } from "./issue-options.ts";
import { boardStep, parentStep, priorityStep, type Sleep, statusStep, stepFailed } from "./issue-steps.ts";
import { createdIssueNumber, ghMutate, MUTATIONS } from "./write.ts";

export interface Created {
  number: number;
  steps: NewIssueSteps;
}
export interface CreateDeps {
  run: GhRunner;
  log: WriteLog;
  store: ConfirmationStore<Created>;
  now: () => Date;
  /** Waits before the board is looked at again after an unclear add; tests pass a fast one. */
  sleep: Sleep;
}

const STEP_NAMES = ["board", "status", "priority", "parent"] as const;
/** True when a step of the stored answer did not end well, so a retry has something to repeat. */
export const isResumable = (a: Created): boolean =>
  STEP_NAMES.some((n) => a.steps[n].state === "failed" || a.steps[n].state === "not-tried");
const todo = (r: StepResult | undefined): boolean => r === undefined || r.state === "failed" || r.state === "not-tried";
const stepText = (r: StepResult): string => (r.state === "failed" ? `failed:${r.code}` : r.state);
export interface Reply {
  status: 200 | 400 | 409 | 500 | 502 | 503 | 504;
  body: NewIssueAnswer;
}

export const LOOKUP_QUERY =
  "query($owner: String!, $name: String!) { viewer { login } repository(owner: $owner, name: $name) { issues(first: 20, orderBy: {field: CREATED_AT, direction: DESC}) { nodes { number title body createdAt author { login } } } } }";
const LOOKUP_SLACK_MS = 60_000;

const rec = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
const lf = (s: string): string => s.replaceAll("\r\n", "\n");

type LookupResult = { ok: true; found: number | null } | { ok: false; failure: WriteFailure };

/** Looks for an issue the owner's account made since the first attempt, with the same title and text. */
async function findCreated(run: GhRunner, repo: string, req: NewIssueRequest, since: Date): Promise<LookupResult> {
  const [owner, name] = repo.split("/");
  if (!owner || !name) return { ok: false, failure: FAILURES["bad-output"] };
  const res = await ghGraphql(run, LOOKUP_QUERY, { owner, name });
  if (!res.ok) return res;
  const login = rec(rec(res.data)?.viewer)?.login;
  const nodes = rec(rec(rec(res.data)?.repository)?.issues)?.nodes;
  if (typeof login !== "string" || !Array.isArray(nodes)) return { ok: false, failure: FAILURES["bad-output"] };
  const from = since.getTime() - LOOKUP_SLACK_MS;
  for (const raw of nodes) {
    const n = rec(raw);
    const author = n?.author === null ? null : rec(n?.author);
    if (
      !n ||
      typeof n.number !== "number" ||
      !Number.isInteger(n.number) ||
      n.number < 1 ||
      typeof n.title !== "string" ||
      typeof n.body !== "string" ||
      typeof n.createdAt !== "string" ||
      (author !== null && typeof author?.login !== "string")
    ) {
      return { ok: false, failure: FAILURES["bad-output"] };
    }
    if (author?.login !== login) continue;
    if (!(Date.parse(n.createdAt) >= from)) continue;
    if (n.title !== req.title || lf(n.body) !== lf(req.body)) continue;
    return { ok: true, found: n.number };
  }
  return { ok: true, found: null };
}

function pick<T extends { id: string }>(list: T[], match: (x: T) => boolean): T | undefined {
  return list.find(match);
}

export async function createIssue(
  deps: CreateDeps,
  project: { id: string; repo: string },
  req: NewIssueRequest,
): Promise<Reply> {
  const { run, log, store, now, sleep } = deps;
  const id = req.confirmationId;
  const repo = project.repo;
  const url = (n: number) => `https://github.com/${repo}/issues/${n}`;
  // First statement with an effect: nothing may be awaited between building the fingerprint and the claim.
  const claim = store.claim(
    id,
    fingerprintOf([
      project.id,
      req.title,
      req.body,
      req.type,
      req.lane,
      req.milestone,
      req.labels,
      req.board,
      req.priority,
      req.parent,
    ]),
    now(),
    isResumable,
  );
  const stored = claim.kind === "resume" || claim.kind === "replay" ? claim.answer : null;
  const issueMismatch = stored !== null && req.issue !== null && req.issue !== stored.number;
  const entry = (
    phase: "start" | "end",
    result: string | null,
    issue: number | null,
    extra: Partial<WriteLogEntry> = {},
  ): WriteLogEntry => ({
    time: now().toISOString(),
    project: project.id,
    repo,
    action: "create-issue",
    confirmationId: id,
    phase,
    title: req.title,
    result,
    issue,
    ...extra,
  });
  const writes = claim.kind === "new" || claim.kind === "retry" || claim.kind === "lookup" || claim.kind === "resume";
  // What the id goes back to when nothing was written by this attempt.
  const restore = claim.kind === "lookup" ? "unknown" : claim.kind === "resume" ? "done" : "failed";
  const fail = async (f: WriteFailure, options?: IssueOptionsOk): Promise<Reply> => {
    await log.append(entry("end", f.code, null));
    console.warn(`GitHub write failed: ${f.code}`);
    const body: NewIssueAnswer = { ok: false, code: f.code, message: f.message };
    if (options) body.options = options;
    return { status: f.status, body };
  };
  const succeed = async (number: number, result: string, repeated: boolean, steps: NewIssueSteps): Promise<Reply> => {
    const logged = await log.append(
      entry("end", result, number, {
        boardStep: stepText(steps.board),
        statusStep: stepText(steps.status),
        priorityStep: stepText(steps.priority),
        parentStep: stepText(steps.parent),
      }),
    );
    return { status: 200, body: { ok: true, number, url: url(number), repeated, logged, steps } };
  };

  // The number of the issue once it is known; from then on the entry may only end as "done".
  let known: number | null = stored?.number ?? null;
  const reached: Partial<NewIssueSteps> = {};
  let sent = false;
  try {
    // A read, not a write: the planned Status for the start line depends on the board.
    const boardsRes: BoardsResult | undefined =
      writes && !issueMismatch && req.board !== null ? await readBoards(run, repo) : undefined;
    const chosen: BoardIds | undefined =
      boardsRes?.ok === true ? boardsRes.boards.find((b) => b.number === req.board) : undefined;
    const planned = chosen?.status && !chosen.boardSetsStatus ? "backlog" : null;
    const started = await log.append(
      entry("start", null, null, {
        step: claim.kind === "resume" || req.issue !== null ? "resume" : "create",
        board: req.board,
        priority: req.priority,
        status: planned,
        parent: req.parent,
      }),
    );
    if (!started) {
      if (writes) store.finish(id, restore);
      console.warn("GitHub write not sent: log-failed");
      return { status: 500, body: { ok: false, code: "log-failed", message: WRITE_FAILURES["log-failed"].message } };
    }
    if (claim.kind === "in-progress") return await fail(WRITE_FAILURES["in-progress"]);
    if (claim.kind === "mismatch") return await fail(WRITE_FAILURES.mismatch);
    if (issueMismatch) {
      if (claim.kind === "resume") store.finish(id, "done");
      return await fail(WRITE_FAILURES.mismatch);
    }
    if (claim.kind === "replay") return await succeed(claim.answer.number, "replayed", true, claim.answer.steps);

    const boardsPart = async () => toBoardsPart(boardsRes ?? (await readBoards(run, repo)));
    const epicsPart = async (): Promise<EpicsPart> => {
      const r = await readEpics(run, repo);
      return r.ok
        ? { state: "ok", epics: r.epics, more: r.more }
        : { state: "unavailable", code: r.failure.code, message: r.failure.message };
    };
    const optionsAnswer = async (o?: IssueOptionsData): Promise<IssueOptionsOk | undefined> => {
      const data = o ? { ok: true as const, options: o } : await readIssueOptions(run, repo);
      if (!data.ok) return undefined;
      const [boards, epics] = await Promise.all([boardsPart(), epicsPart()]);
      return toOptionsAnswer(repo, data.options, boards, epics);
    };
    const stop = async (f: WriteFailure, options?: IssueOptionsOk): Promise<Reply> => {
      store.finish(id, restore);
      return fail(f, options);
    };

    // The boards and the Priority named in the request must still be there.
    if (req.board !== null) {
      if (!boardsRes) throw new Error("boards were not read");
      if (!boardsRes.ok) return await stop(boardsRes.failure);
      if (!chosen || (req.priority !== null && !chosen.priority?.options.some((o) => o.name === req.priority))) {
        return await stop(WRITE_FAILURES["choice-gone"], await optionsAnswer());
      }
    }

    let number: number;
    let result: string;
    let repeated = true;
    let itemsRead: IssueItems | undefined;
    if (claim.kind === "resume") {
      number = claim.answer.number;
      result = "resumed";
    } else if (req.issue !== null) {
      // The store does not know this issue (for example after a restart): prove on GitHub that it is the one.
      const r = await readIssueItems(run, repo, req.issue);
      if (!r.ok) return await stop(r.failure);
      const i = r.read.issue;
      if (i.author !== r.read.viewer || i.title !== req.title || lf(i.body) !== lf(req.body)) {
        return await stop(WRITE_FAILURES["not-created"]);
      }
      number = req.issue;
      result = "verified";
      itemsRead = r.read;
    } else {
      const read = await readIssueOptions(run, repo);
      if (!read.ok) return await stop(read.failure);
      const o: IssueOptionsData = read.options;
      if (!o.issuesEnabled) return await stop(WRITE_FAILURES["issues-disabled"]);
      if (o.types.length === 0) return await stop(WRITE_FAILURES["missing-labels"]);
      const type = pick(o.types, (l) => l.name === req.type);
      // The lane is optional: an empty lane adds no lane label.
      const lane = req.lane === "" ? null : pick(o.lanes, (l) => l.name === req.lane);
      const milestone = req.milestone === null ? null : pick(o.milestones, (m) => m.number === req.milestone);
      const others = req.labels.map((n) => pick(o.labels, (l) => l.name === n));
      if (!type || lane === undefined || milestone === undefined || others.includes(undefined)) {
        return await stop(WRITE_FAILURES["choice-gone"], await optionsAnswer(o));
      }
      let found: number | null = null;
      if (claim.kind === "lookup") {
        const f = await findCreated(run, repo, req, claim.firstAttemptAt);
        if (!f.ok) {
          store.finish(id, "unknown");
          return await fail(f.failure);
        }
        found = f.found;
      }
      if (found !== null) {
        number = found;
        result = "found";
      } else {
        sent = true;
        const w = await ghMutate(run, MUTATIONS.CREATE_ISSUE, {
          repositoryId: o.repositoryId,
          title: req.title,
          body: req.body,
          labelIds: [type.id, ...(lane ? [lane.id] : []), ...others.flatMap((l) => (l ? [l.id] : []))],
          milestoneId: milestone ? milestone.id : null,
        });
        if (w.kind === "unknown") {
          store.finish(id, "unknown");
          return await fail(w.failure);
        }
        if (w.kind === "failed") {
          store.finish(id, "failed");
          if (w.failure.code === "choice-gone") {
            // Something vanished between the read and the write: hand the owner the lists as they are now.
            return await fail(w.failure, await optionsAnswer());
          }
          return await fail(w.failure);
        }
        number = createdIssueNumber(w.data) as number;
        result = "created";
        repeated = false;
      }
    }
    // From here on the issue exists.
    known = number;
    sent = false;

    const none: StepResult = { state: "skipped" };
    let steps: NewIssueSteps = { board: none, status: none, priority: none, parent: none };
    const prev = stored?.steps;
    // On a resume the board block runs only when one of its steps is still to do.
    const boardTodo = !prev || todo(prev.board) || todo(prev.status) || todo(prev.priority);
    if (prev && !boardTodo) {
      steps = { ...steps, board: prev.board, status: prev.status, priority: prev.priority };
      reached.board = prev.board;
      reached.status = prev.status;
      reached.priority = prev.priority;
    } else if (chosen && req.board !== null) {
      let itemsFailure: WriteFailure | undefined;
      if (!itemsRead) {
        const r = await readIssueItems(run, repo, number);
        if (r.ok) itemsRead = r.read;
        else if (claim.kind === "resume") return await stop(r.failure);
        else itemsFailure = r.failure;
      }
      const onBoard = itemsRead?.items.find((i) => i.projectId === chosen.projectId);
      let boardRes: StepResult;
      let itemId: string | null;
      if (prev && !todo(prev.board)) {
        boardRes = prev.board;
        itemId = onBoard?.id ?? null;
      } else if (!itemsRead) {
        boardRes = stepFailed("board", itemsFailure ?? FAILURES.failed);
        itemId = null;
      } else {
        const out = await boardStep(run, sleep, repo, number, chosen, itemsRead.issue.id, itemsRead.items);
        boardRes = out.result;
        itemId = out.itemId;
      }
      reached.board = boardRes;
      const statusRes = prev && !todo(prev.status) ? prev.status : await statusStep(run, chosen, itemId, boardRes);
      reached.status = statusRes;
      const priorityRes =
        prev && !todo(prev.priority) ? prev.priority : await priorityStep(run, chosen, itemId, boardRes, req.priority);
      reached.priority = priorityRes;
      steps = { ...steps, board: boardRes, status: statusRes, priority: priorityRes };
    }
    // The parent does not depend on the board result.
    const parentRes = prev && !todo(prev.parent) ? prev.parent : await parentStep(run, sleep, repo, number, req.parent);
    reached.parent = parentRes;
    steps = { ...steps, parent: parentRes };
    store.finish(id, "done", { number, steps });
    return await succeed(number, result, repeated, steps);
  } catch (err) {
    if (known === null) {
      // A bug must not leave the id stuck in "sending"; after the create write was started the safe state is "unknown".
      store.finish(id, sent ? "unknown" : restore);
      throw err;
    }
    // The issue exists: the entry ends as "done" with the steps reached so far; the rest can be retried.
    console.warn("GitHub write step crashed");
    const lost = stepFailed("board", FAILURES.failed);
    const prev = stored?.steps;
    const steps: NewIssueSteps = {
      board: reached.board ?? prev?.board ?? lost,
      status: reached.status ?? prev?.status ?? { state: "not-tried" },
      priority: reached.priority ?? prev?.priority ?? { state: "not-tried" },
      parent: reached.parent ?? prev?.parent ?? { state: "not-tried" },
    };
    store.finish(id, "done", { number: known, steps });
    return await succeed(known, "crashed", false, steps);
  }
}
