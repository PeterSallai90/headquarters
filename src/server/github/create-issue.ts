// Creates one issue for one confirmation (ADR 0006). The order matters:
// claim (synchronous) -> start log line -> fresh read -> resolve names to ids -> look-up (only after an
// unclear earlier try) -> the one allowlisted write -> end log line.
import type { IssueOptionsOk, NewIssueAnswer, NewIssueRequest } from "../../shared/api.ts";
import { type ConfirmationStore, fingerprintOf } from "../writes/confirmations.ts";
import type { WriteLog, WriteLogEntry } from "../writes/write-log.ts";
import { FAILURES, WRITE_FAILURES, type WriteFailure } from "./failures.ts";
import type { GhRunner } from "./gh.ts";
import { ghGraphql } from "./graphql.ts";
import { type IssueOptionsData, readIssueOptions, toOptionsAnswer } from "./issue-options.ts";
import { createdIssueNumber, ghMutate, MUTATIONS } from "./write.ts";

export interface Created {
  number: number;
}
export interface CreateDeps {
  run: GhRunner;
  log: WriteLog;
  store: ConfirmationStore<Created>;
  now: () => Date;
}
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
  const { run, log, store, now } = deps;
  const id = req.confirmationId;
  const repo = project.repo;
  const url = (n: number) => `https://github.com/${repo}/issues/${n}`;
  // First statement with an effect: nothing may be awaited between building the fingerprint and the claim.
  const claim = store.claim(
    id,
    fingerprintOf([project.id, req.title, req.body, req.type, req.lane, req.milestone, req.labels]),
    now(),
  );
  const entry = (phase: "start" | "end", result: string | null, issue: number | null): WriteLogEntry => ({
    time: now().toISOString(),
    project: project.id,
    repo,
    action: "create-issue",
    confirmationId: id,
    phase,
    title: req.title,
    result,
    issue,
  });
  const writes = claim.kind === "new" || claim.kind === "retry" || claim.kind === "lookup";
  // What the id goes back to when nothing was written by this attempt.
  const restore = claim.kind === "lookup" ? "unknown" : "failed";
  const fail = async (f: WriteFailure, options?: IssueOptionsOk): Promise<Reply> => {
    await log.append(entry("end", f.code, null));
    console.warn(`GitHub write failed: ${f.code}`);
    const body: NewIssueAnswer = { ok: false, code: f.code, message: f.message };
    if (options) body.options = options;
    return { status: f.status, body };
  };
  const succeed = async (number: number, result: string, repeated: boolean): Promise<Reply> => {
    const logged = await log.append(entry("end", result, number));
    return { status: 200, body: { ok: true, number, url: url(number), repeated, logged } };
  };

  if (!(await log.append(entry("start", null, null)))) {
    if (writes) store.finish(id, restore);
    console.warn("GitHub write not sent: log-failed");
    return { status: 500, body: { ok: false, code: "log-failed", message: WRITE_FAILURES["log-failed"].message } };
  }
  if (claim.kind === "in-progress") return fail(WRITE_FAILURES["in-progress"]);
  if (claim.kind === "mismatch") return fail(WRITE_FAILURES.mismatch);
  if (claim.kind === "replay") return succeed(claim.answer.number, "replayed", true);

  let sent = false;
  try {
    const read = await readIssueOptions(run, repo);
    if (!read.ok) {
      store.finish(id, restore);
      return await fail(read.failure);
    }
    const o: IssueOptionsData = read.options;
    const stop = async (f: WriteFailure, options?: IssueOptionsOk): Promise<Reply> => {
      store.finish(id, restore);
      return fail(f, options);
    };
    if (!o.issuesEnabled) return await stop(WRITE_FAILURES["issues-disabled"]);
    if (o.types.length === 0) return await stop(WRITE_FAILURES["missing-labels"]);
    const type = pick(o.types, (l) => l.name === req.type);
    // The lane is optional: an empty lane adds no lane label.
    const lane = req.lane === "" ? null : pick(o.lanes, (l) => l.name === req.lane);
    const milestone = req.milestone === null ? null : pick(o.milestones, (m) => m.number === req.milestone);
    const others = req.labels.map((n) => pick(o.labels, (l) => l.name === n));
    if (!type || lane === undefined || milestone === undefined || others.includes(undefined)) {
      return await stop(WRITE_FAILURES["choice-gone"], toOptionsAnswer(repo, o));
    }
    if (claim.kind === "lookup") {
      const found = await findCreated(run, repo, req, claim.firstAttemptAt);
      if (!found.ok) {
        store.finish(id, "unknown");
        return await fail(found.failure);
      }
      if (found.found !== null) {
        store.finish(id, "done", { number: found.found });
        return await succeed(found.found, "found", true);
      }
    }
    sent = true;
    const w = await ghMutate(run, MUTATIONS.CREATE_ISSUE, {
      repositoryId: o.repositoryId,
      title: req.title,
      body: req.body,
      labelIds: [type.id, ...(lane ? [lane.id] : []), ...others.flatMap((l) => (l ? [l.id] : []))],
      milestoneId: milestone ? milestone.id : null,
    });
    if (w.kind === "ok") {
      const number = createdIssueNumber(w.data) as number;
      store.finish(id, "done", { number });
      return await succeed(number, "created", false);
    }
    if (w.kind === "unknown") {
      store.finish(id, "unknown");
      return await fail(w.failure);
    }
    store.finish(id, "failed");
    if (w.failure.code === "choice-gone") {
      // Something vanished between the read and the write: hand the owner the lists as they are now.
      const again = await readIssueOptions(run, repo);
      return await fail(w.failure, again.ok ? toOptionsAnswer(repo, again.options) : undefined);
    }
    return await fail(w.failure);
  } catch (err) {
    // A bug must not leave the id stuck in "sending"; after a write was started the safe state is "unknown".
    store.finish(id, sent ? "unknown" : restore);
    throw err;
  }
}
