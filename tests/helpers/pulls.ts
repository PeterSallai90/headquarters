// #39: canned GraphQL answers for the pull request reads. Field names follow GitHub's GraphQL schema.
// Contract the developer must follow: the list query answers repository { open: pullRequests {...}, merged: pullRequests {...} }
// (aliases `open` and `merged`); the detail query contains "pullRequest(number" and answers repository { pullRequest {...} }.
import { done, type GhCall, type GhOutcome, scriptedGh } from "./gh.ts";

export type Rollup = { state: string; contexts?: { nodes: unknown[] } } | null;

export function prNode(over: Record<string, unknown> = {}) {
  return {
    number: 1,
    title: "Title",
    isDraft: false,
    state: "OPEN",
    headRefName: "1-feature",
    author: { login: "example-user" },
    createdAt: "2026-12-01T09:00:00Z",
    updatedAt: "2026-12-02T09:00:00Z",
    mergedAt: null,
    labels: { nodes: [{ name: "type:feature" }] },
    url: "https://github.com/example-owner/example-repo/pull/1",
    reviewDecision: null,
    commits: { nodes: [{ commit: { statusCheckRollup: null } }] },
    ...over,
  };
}
export const withRollup = (rollup: Rollup) => ({ commits: { nodes: [{ commit: { statusCheckRollup: rollup } }] } });
export const checkRun = (name: string, conclusion: string | null, status = "COMPLETED") => ({
  __typename: "CheckRun",
  name,
  conclusion,
  status,
  detailsUrl: `https://github.com/example-owner/example-repo/actions/runs/${name.length}`,
});
export const statusCtx = (context: string, state: string) => ({
  __typename: "StatusContext",
  context,
  state,
  targetUrl: `https://ci.example/${context}`,
});

export function listJson(open: unknown[], merged: unknown[] = [], openTotal = open.length): string {
  return JSON.stringify({
    data: { repository: { open: { totalCount: openTotal, nodes: open }, merged: { nodes: merged } } },
  });
}
export function detailJson(pr: unknown | null): string {
  return JSON.stringify({ data: { repository: { pullRequest: pr } } });
}
/** What GitHub really answers for a missing pull request (data with null, plus a NOT_FOUND error). */
export function detailNotFoundJson(number = 99999): string {
  return JSON.stringify({
    data: { repository: { pullRequest: null } },
    errors: [
      {
        type: "NOT_FOUND",
        path: ["repository", "pullRequest"],
        message: `Could not resolve to a PullRequest with the number of ${number}.`,
      },
    ],
  });
}
/** What GitHub answers when the repository itself is missing. */
export function repoNotFoundJson(): string {
  return JSON.stringify({
    data: { repository: null },
    errors: [
      {
        type: "NOT_FOUND",
        path: ["repository"],
        message: "Could not resolve to a Repository with the name 'example-owner/example-repo'.",
      },
    ],
  });
}
export function detailNode(over: Record<string, unknown> = {}) {
  return {
    ...prNode({ number: 7, url: "https://github.com/example-owner/example-repo/pull/7" }),
    body: "Body text",
    baseRefName: "develop",
    changedFiles: 3,
    additions: 10,
    deletions: 2,
    ...over,
  };
}
export const isDetail = (c: GhCall) => c.args.join(" ").includes("pullRequest(number");

/** One runner for both endpoints: list answers `list`, detail answers `detail`. */
export function pullsGh(list: GhOutcome, detail: GhOutcome = done(detailJson(null))) {
  return scriptedGh((c) => (isDetail(c) ? detail : list));
}
