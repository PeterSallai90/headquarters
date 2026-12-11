// Answers one waiting decision for one confirmation (ADR 0006, addendum for #43). The order matters:
// claim (synchronous) -> start log line -> fresh read -> look-up (only after an unclear earlier try, or for the
// label step) -> comment -> mark done at once -> remove the label -> end log line.
// The comment is posted at most once per confirmation; the label step alone can be repeated.
import type { AnswerAnswer, AnswerRequest } from "../../shared/api.ts";
import { type ConfirmationStore, fingerprintOf } from "../writes/confirmations.ts";
import type { WriteLog, WriteLogEntry } from "../writes/write-log.ts";
import { answerFailure, FAILURES, type GithubFailure, WRITE_FAILURES, type WriteFailure } from "./failures.ts";
import type { GhRunner } from "./gh.ts";
import { ghGraphql } from "./graphql.ts";
import { addedCommentUrl, ghMutate, MUTATIONS } from "./write.ts";

export interface Answered {
  commentUrl: string;
  labelRemoved: boolean;
}
export interface AnswerDeps {
  run: GhRunner;
  log: WriteLog;
  store: ConfirmationStore<Answered>;
  now: () => Date;
}
export interface AnswerReply {
  status: 200 | 400 | 409 | 500 | 502 | 503 | 504;
  body: AnswerAnswer;
}

const FIELDS = "id number title state labels(first: 100) { nodes { id name } }";
/** The number goes into the query text (the adapter sends variables as strings only), so it must be a checked integer. */
export const decisionIssueQuery = (number: number): string =>
  `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { issue(number: ${number}) { ${FIELDS} } } }`;
export const answerLookupQuery = (number: number): string =>
  `query($owner: String!, $name: String!) { viewer { login } repository(owner: $owner, name: $name) { issue(number: ${number}) { comments(last: 30) { nodes { author { login } body createdAt url } } } } }`;

const LOOKUP_SLACK_MS = 60_000;
const READ_LIMITS = { maxBytes: 16 * 1024 * 1024 };
const LABEL = "needs:decision";

const rec = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
const lf = (s: string): string => s.replaceAll("\r\n", "\n");
const bad = { ok: false, failure: FAILURES["bad-output"] } as const;

export interface DecisionIssue {
  id: string;
  number: number;
  title: string;
  state: string;
  /** The GitHub id of the issue's own needs:decision label, or null when it has none. */
  needsDecisionId: string | null;
}
export type ReadResult = { ok: true; issue: DecisionIssue | null } | { ok: false; failure: GithubFailure };

/** An issue can be answered when it is open and still carries needs:decision. */
export const isAnswerable = (i: DecisionIssue | null): i is DecisionIssue =>
  i !== null && i.state === "OPEN" && i.needsDecisionId !== null;

function split(repo: string): [string, string] | undefined {
  const [owner, name] = repo.split("/");
  return owner && name ? [owner, name] : undefined;
}

/** Reads the issue fresh from GitHub. issue: null means deleted, moved, or the number is a pull request. */
export async function readDecisionIssue(run: GhRunner, repo: string, number: number): Promise<ReadResult> {
  const parts = split(repo);
  if (!parts || !Number.isSafeInteger(number) || number < 1) return bad;
  const res = await ghGraphql(run, decisionIssueQuery(number), { owner: parts[0], name: parts[1] }, READ_LIMITS);
  if (!res.ok) return res;
  const repository = rec(rec(res.data)?.repository);
  if (!repository) return { ok: false, failure: FAILURES["repo-not-found"] };
  if (repository.issue === null) return { ok: true, issue: null };
  const i = rec(repository.issue);
  const nodes = rec(i?.labels)?.nodes;
  if (
    !i ||
    typeof i.id !== "string" ||
    typeof i.number !== "number" ||
    typeof i.title !== "string" ||
    typeof i.state !== "string" ||
    !Array.isArray(nodes)
  ) {
    return bad;
  }
  let needsDecisionId: string | null = null;
  for (const n of nodes) {
    const l = rec(n);
    if (typeof l?.id !== "string" || typeof l.name !== "string") return bad;
    if (needsDecisionId === null && l.name.toLowerCase() === LABEL) needsDecisionId = l.id;
  }
  return { ok: true, issue: { id: i.id, number: i.number, title: i.title, state: i.state, needsDecisionId } };
}

type FindResult = { ok: true; url: string | null } | { ok: false; failure: WriteFailure };

/**
 * Looks for a comment of the owner's account with exactly this text among the last 30 comments.
 * since: only comments created at or after it count (null: any time).
 */
async function findAnswer(
  run: GhRunner,
  repo: string,
  number: number,
  text: string,
  since: Date | null,
): Promise<FindResult> {
  const parts = split(repo);
  if (!parts) return { ok: false, failure: FAILURES["bad-output"] };
  const res = await ghGraphql(run, answerLookupQuery(number), { owner: parts[0], name: parts[1] }, READ_LIMITS);
  if (!res.ok) return res;
  const login = rec(rec(res.data)?.viewer)?.login;
  const repository = rec(rec(res.data)?.repository);
  if (typeof login !== "string" || !repository) return { ok: false, failure: FAILURES["bad-output"] };
  if (repository.issue === null) return { ok: true, url: null };
  const nodes = rec(rec(repository.issue)?.comments)?.nodes;
  if (!Array.isArray(nodes)) return { ok: false, failure: FAILURES["bad-output"] };
  const from = since === null ? Number.NEGATIVE_INFINITY : since.getTime() - LOOKUP_SLACK_MS;
  let found: string | null = null;
  for (const raw of nodes) {
    const n = rec(raw);
    const author = n?.author === null ? null : rec(n?.author);
    if (
      !n ||
      typeof n.body !== "string" ||
      typeof n.createdAt !== "string" ||
      typeof n.url !== "string" ||
      (author !== null && typeof author?.login !== "string")
    ) {
      return { ok: false, failure: FAILURES["bad-output"] };
    }
    if (found !== null || author?.login !== login) continue;
    if (!(Date.parse(n.createdAt) >= from)) continue;
    if (lf(n.body) === lf(text)) found = n.url;
  }
  return { ok: true, url: found };
}

/** The wording of a failed label removal (the comment is already on GitHub). */
function labelFailure(f: WriteFailure): WriteFailure {
  if (f.code === "failed") return { ...f, message: "GitHub did not remove the label. Try again later." };
  if (f.code === "unknown-outcome") return { ...f, message: "GitHub did not confirm the label removal in time." };
  return answerFailure(f);
}

const PARTIAL = "Your answer was posted, but the label could not be removed: ";
const REPLAY_PARTIAL: WriteFailure = {
  code: "failed",
  status: 502,
  message: "the earlier attempt to remove it did not finish.",
};

export async function answerDecision(
  deps: AnswerDeps,
  project: { id: string; repo: string },
  number: number,
  req: AnswerRequest,
): Promise<AnswerReply> {
  const { run, log, store, now } = deps;
  const id = req.confirmationId;
  const repo = project.repo;
  const issueUrl = `https://github.com/${repo}/issues/${number}`;
  // First statement with an effect: nothing may be awaited between building the fingerprint and the claim.
  const claim = store.claim(id, fingerprintOf([project.id, number, req.text]), now());
  // What the id goes back to when this attempt wrote nothing (null: the id was not changed by this attempt).
  const restore =
    claim.kind === "new" || claim.kind === "retry" ? "failed" : claim.kind === "lookup" ? "unknown" : null;
  const release = () => {
    if (restore) store.finish(id, restore);
  };
  let comment = "not-sent";
  let label = "not-tried";
  // Only an https link into this issue is passed on; anything else falls back to the issue itself.
  const safe = (url: string | undefined | null): string =>
    typeof url === "string" && url.startsWith(`${issueUrl}#issuecomment-`) ? url : issueUrl;
  const entry = (phase: "start" | "end", result: string | null): WriteLogEntry => ({
    time: now().toISOString(),
    project: project.id,
    repo,
    action: "answer-decision",
    confirmationId: id,
    phase,
    result,
    issue: number,
    step: req.step,
    comment: phase === "start" ? null : comment,
    label: phase === "start" ? null : label,
  });
  const fail = async (f: WriteFailure, result: string): Promise<AnswerReply> => {
    const logged = await log.append(entry("end", result));
    console.warn(`GitHub answer failed: ${f.code}`);
    return { status: f.status, body: { ok: false, code: f.code, message: f.message, posted: false, logged } };
  };
  const partial = async (f: WriteFailure, commentUrl: string, result: string): Promise<AnswerReply> => {
    const logged = await log.append(entry("end", result));
    console.warn(`GitHub answer partly sent: ${f.code}`);
    return {
      status: f.status,
      body: { ok: false, code: f.code, message: `${PARTIAL}${f.message}`, posted: true, commentUrl, logged },
    };
  };
  const succeed = async (commentUrl: string, result: string, repeated: boolean): Promise<AnswerReply> => {
    const logged = await log.append(entry("end", result));
    return { status: 200, body: { ok: true, number, url: issueUrl, commentUrl, repeated, logged } };
  };

  if (!(await log.append(entry("start", null)))) {
    release();
    console.warn("GitHub answer not sent: log-failed");
    return {
      status: 500,
      body: { ok: false, code: "log-failed", message: WRITE_FAILURES["log-failed"].message, posted: false },
    };
  }
  if (claim.kind === "in-progress") return fail(answerFailure(WRITE_FAILURES["in-progress"]), "in-progress");
  if (claim.kind === "mismatch") return fail(WRITE_FAILURES.mismatch, "mismatch");
  if (claim.kind === "replay") {
    if (claim.answer.labelRemoved) {
      comment = "already-posted";
      label = "removed";
      return succeed(claim.answer.commentUrl, "replayed", true);
    }
    if (req.step === "answer") {
      comment = "already-posted";
      return partial(REPLAY_PARTIAL, claim.answer.commentUrl, "replayed");
    }
  }

  // "sent": ADD_COMMENT was started, the outcome is not known yet. "posted": the comment is proven, the id is done.
  let phase: "none" | "sent" | "posted" = "none";
  try {
    const read = await readDecisionIssue(run, repo, number);
    if (!read.ok) {
      release();
      return await fail(read.failure, "failed");
    }
    const issue = read.issue;
    let commentUrl: string;
    let repeated = false;

    if (claim.kind === "replay") {
      // The label-only retry of a comment this server posted itself.
      commentUrl = claim.answer.commentUrl;
      comment = "already-posted";
      phase = "posted";
    } else if (req.step === "answer") {
      let proven: string | null = null;
      if (claim.kind === "lookup") {
        const found = await findAnswer(run, repo, number, req.text, claim.firstAttemptAt);
        if (!found.ok) {
          release();
          return await fail(found.failure, "failed");
        }
        proven = found.url;
      }
      if (proven !== null) {
        commentUrl = safe(proven);
        comment = "found";
        repeated = true;
        store.finish(id, "done", { commentUrl, labelRemoved: false });
        phase = "posted";
      } else {
        if (!isAnswerable(issue)) {
          release();
          return await fail(WRITE_FAILURES["already-answered"], "already-answered");
        }
        phase = "sent";
        const w = await ghMutate(run, MUTATIONS.ADD_COMMENT, { subjectId: issue.id, body: req.text });
        if (w.kind !== "ok") {
          comment = w.kind === "unknown" ? "unknown-outcome" : w.failure.code;
          if (w.kind === "unknown") store.finish(id, "unknown");
          else {
            phase = "none";
            release();
          }
          return await fail(answerFailure(w.failure), "failed");
        }
        commentUrl = safe(addedCommentUrl(w.data));
        comment = "posted";
        // The key ordering: from here on the comment must never be posted again.
        store.finish(id, "done", { commentUrl, labelRemoved: false });
        phase = "posted";
      }
    } else {
      // step "label" without proof from this server (for example after a restart): the comment must already be there.
      if (issue === null) {
        release();
        return await fail(WRITE_FAILURES["already-answered"], "already-answered");
      }
      const found = await findAnswer(run, repo, number, req.text, null);
      if (!found.ok) {
        release();
        return await fail(found.failure, "failed");
      }
      if (found.url === null) {
        release();
        return await fail(WRITE_FAILURES["not-answered"], "not-answered");
      }
      commentUrl = safe(found.url);
      comment = "found";
      repeated = true;
      store.finish(id, "done", { commentUrl, labelRemoved: false });
      phase = "posted";
    }

    // The label step.
    if (issue === null) return await fail(WRITE_FAILURES["already-answered"], "already-answered");
    if (issue.needsDecisionId === null) {
      label = "already-gone";
      store.finish(id, "done", { commentUrl, labelRemoved: true });
      return await succeed(commentUrl, "sent", repeated);
    }
    const w = await ghMutate(run, MUTATIONS.REMOVE_LABELS, {
      labelableId: issue.id,
      labelIds: [issue.needsDecisionId],
    });
    if (w.kind === "ok") {
      label = "removed";
      store.finish(id, "done", { commentUrl, labelRemoved: true });
      return await succeed(commentUrl, "sent", repeated);
    }
    // An unclear label removal is treated like a failed one: removing it again is safe.
    label = w.kind === "unknown" ? "unknown-outcome" : w.failure.code;
    store.finish(id, "done", { commentUrl, labelRemoved: false });
    return await partial(labelFailure(w.failure), commentUrl, "partly-sent");
  } catch (err) {
    // A bug must not leave the id stuck in "sending"; after the comment was started the safe state is "unknown".
    if (phase === "sent") store.finish(id, "unknown");
    else if (phase === "none") release();
    throw err;
  }
}
