import type { ChecksState, PullCheck, PullDetailItem, PullItem, PullState, ReviewState } from "../../shared/api.ts";
import { FAILURES, type GithubFailure } from "./failures.ts";
import type { GhRunner } from "./gh.ts";
import { ghGraphql } from "./graphql.ts";

export const BODY_LIMIT = 50_000;

const FIELDS =
  "number title isDraft state headRefName author { login } createdAt updatedAt mergedAt labels(first: 30) { nodes { name } } url reviewDecision commits(last: 1) { nodes { commit { statusCheckRollup { state contexts(first: 100) { nodes { __typename ... on CheckRun { name conclusion status detailsUrl } ... on StatusContext { context state targetUrl } } } } } } }";
export const PULLS_QUERY = `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { open: pullRequests(first: 100, states: OPEN, orderBy: {field: UPDATED_AT, direction: DESC}) { totalCount nodes { ${FIELDS} } } merged: pullRequests(first: 50, states: MERGED, orderBy: {field: UPDATED_AT, direction: DESC}) { nodes { ${FIELDS} } } } }`;
/** The number goes into the query text (the adapter sends variables as strings only), so it must be a checked integer. */
export const pullQuery = (number: number): string =>
  `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { pullRequest(number: ${number}) { ${FIELDS} body baseRefName changedFiles additions deletions } } }`;

export type PullsResult = { ok: true; pulls: PullItem[]; hasMore: boolean } | { ok: false; failure: GithubFailure };
export type PullResult =
  | { ok: true; pull: PullDetailItem }
  | { ok: false; notFound: true }
  | { ok: false; notFound?: false; failure: GithubFailure };

const bad = { ok: false, failure: FAILURES["bad-output"] } as const;
const rec = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

function checkResult(ctx: Record<string, unknown>): PullCheck["result"] | undefined {
  if (ctx.__typename === "StatusContext") {
    switch (ctx.state) {
      case "SUCCESS":
        return "passing";
      case "FAILURE":
      case "ERROR":
        return "failing";
      default:
        return "pending";
    }
  }
  if (ctx.status !== "COMPLETED") return "pending";
  switch (ctx.conclusion) {
    case "SUCCESS":
    case "NEUTRAL":
    case "SKIPPED":
      return "passing";
    case null:
    case undefined:
      return "pending";
    default:
      return "failing";
  }
}

function checkRuns(rollup: Record<string, unknown>): PullCheck[] | undefined {
  const nodes = rec(rollup.contexts)?.nodes;
  if (!Array.isArray(nodes)) return undefined;
  const out: PullCheck[] = [];
  for (const raw of nodes) {
    const n = rec(raw);
    if (!n) return undefined;
    const result = checkResult(n);
    const name = str(n.name) ?? str(n.context);
    if (!result || name === undefined) return undefined;
    out.push({ name, result, url: str(n.detailsUrl) ?? str(n.targetUrl) ?? "" });
  }
  return out;
}

function checksState(node: Record<string, unknown>): { checks: ChecksState; runs: PullCheck[] } | undefined {
  const commits = rec(node.commits)?.nodes;
  if (!Array.isArray(commits)) return undefined;
  const rollup = rec(rec(rec(commits[0])?.commit)?.statusCheckRollup);
  if (!rollup) return { checks: "none", runs: [] };
  const runs = checkRuns(rollup);
  if (runs) {
    if (runs.length === 0) return { checks: "none", runs };
    const rs = runs.map((r) => r.result);
    return { checks: rs.includes("failing") ? "failing" : rs.includes("pending") ? "pending" : "passing", runs };
  }
  if (rollup.contexts !== undefined) return undefined;
  switch (rollup.state) {
    case "SUCCESS":
      return { checks: "passing", runs: [] };
    case "FAILURE":
    case "ERROR":
      return { checks: "failing", runs: [] };
    case "PENDING":
    case "EXPECTED":
      return { checks: "pending", runs: [] };
    default:
      return { checks: "none", runs: [] };
  }
}

const REVIEWS: Record<string, ReviewState> = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changes-requested",
  REVIEW_REQUIRED: "review-required",
};

function mapItem(raw: unknown): { item: PullItem; runs: PullCheck[]; node: Record<string, unknown> } | undefined {
  const n = rec(raw);
  if (!n) return undefined;
  const { number } = n;
  if (typeof number !== "number" || !Number.isInteger(number) || number < 1) return undefined;
  const title = str(n.title);
  const headBranch = str(n.headRefName);
  const createdAt = str(n.createdAt);
  const updatedAt = str(n.updatedAt);
  const url = str(n.url);
  if (title === undefined || headBranch === undefined || !createdAt || !updatedAt || url === undefined)
    return undefined;
  const mergedAt = n.mergedAt === null || n.mergedAt === undefined ? null : str(n.mergedAt);
  if (mergedAt === undefined) return undefined;
  const author = n.author === null ? null : rec(n.author);
  if (author !== null && str(author?.login) === undefined) return undefined;
  const labelNodes = rec(n.labels)?.nodes;
  if (!Array.isArray(labelNodes)) return undefined;
  const labels: string[] = [];
  for (const l of labelNodes) {
    const name = str(rec(l)?.name);
    if (name === undefined) return undefined;
    labels.push(name);
  }
  const cs = checksState(n);
  if (!cs) return undefined;
  const state: PullState = n.state === "MERGED" ? "merged" : n.isDraft === true ? "draft" : "open";
  return {
    node: n,
    runs: cs.runs,
    item: {
      number,
      title,
      headBranch,
      author: author ? (author.login as string) : "ghost",
      state,
      createdAt,
      updatedAt,
      mergedAt,
      labels,
      checks: cs.checks,
      review: (typeof n.reviewDecision === "string" && REVIEWS[n.reviewDecision]) || "none",
      url,
    },
  };
}

const byDesc = (key: (p: PullItem) => string) => (a: PullItem, b: PullItem) =>
  key(a) < key(b) ? 1 : key(a) > key(b) ? -1 : 0;

export async function listPulls(run: GhRunner, repo: string): Promise<PullsResult> {
  const [owner, name] = repo.split("/");
  if (!owner || !name) return bad;
  const res = await ghGraphql(run, PULLS_QUERY, { owner, name });
  if (!res.ok) return res;
  const repository = rec(rec(res.data)?.repository);
  const open = rec(repository?.open);
  const mergedNodes = rec(repository?.merged)?.nodes;
  const total = open?.totalCount;
  if (typeof total !== "number" || !Array.isArray(open?.nodes) || !Array.isArray(mergedNodes)) return bad;
  const map = (nodes: unknown[]): PullItem[] | undefined => {
    const items: PullItem[] = [];
    for (const raw of nodes) {
      const m = mapItem(raw);
      if (!m) return undefined;
      items.push(m.item);
    }
    return items;
  };
  const openItems = map(open.nodes as unknown[]);
  const mergedItems = map(mergedNodes);
  if (!openItems || !mergedItems) return bad;
  // GitHub cannot order pull requests by merge time, so we fetch 50 by last update and keep the 20 merged latest.
  openItems.sort(byDesc((p) => p.updatedAt));
  mergedItems.sort(byDesc((p) => p.mergedAt ?? ""));
  return {
    ok: true,
    pulls: [...openItems, ...mergedItems.slice(0, 20)],
    hasMore: total > openItems.length,
  };
}

export async function readPull(run: GhRunner, repo: string, number: number): Promise<PullResult> {
  const [owner, name] = repo.split("/");
  if (!owner || !name) return bad;
  if (!Number.isSafeInteger(number) || number <= 0) return bad;
  const res = await ghGraphql(run, pullQuery(number), { owner, name });
  if (!res.ok) return res.pullRequestMissing ? { ok: false, notFound: true } : res;
  const repository = rec(rec(res.data)?.repository);
  if (!repository || !("pullRequest" in repository)) return bad;
  if (repository.pullRequest === null) return { ok: false, notFound: true };
  const m = mapItem(repository.pullRequest);
  if (!m) return bad;
  const n = m.node;
  const body = n.body === null ? "" : str(n.body);
  const baseBranch = str(n.baseRefName);
  const { changedFiles, additions, deletions } = n;
  if (
    body === undefined ||
    baseBranch === undefined ||
    typeof changedFiles !== "number" ||
    typeof additions !== "number" ||
    typeof deletions !== "number"
  ) {
    return bad;
  }
  return {
    ok: true,
    pull: {
      ...m.item,
      body: body.slice(0, BODY_LIMIT),
      truncated: body.length > BODY_LIMIT,
      baseBranch,
      changedFiles,
      additions,
      deletions,
      checkRuns: m.runs,
    },
  };
}
