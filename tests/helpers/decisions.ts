// #40: fake gh answers for GET /api/decisions. Shapes checked against real GitHub (read-only gh api graphql on this repo):
// the GraphQL bot login is "github-actions" (__typename Bot), a user is {login, __typename: "User"}, author can be null,
// a missing repository is exit 1 with stdout {"data":{"repository":null},"errors":[{"type":"NOT_FOUND","path":["repository"],...}]}.
import { done, type GhCall, type GhOutcome, type ScriptedGh, scriptedGh } from "./gh.ts";

export interface FakeComment {
  author: { login: string; __typename?: string } | null;
  body: string;
  createdAt: string;
  url: string;
}
export function comment(over: Partial<FakeComment> = {}, n = 1): FakeComment {
  return {
    author: { login: "example-owner", __typename: "User" },
    body: "Some text",
    createdAt: "2026-12-05T09:00:00Z",
    url: `https://github.com/example-owner/example-repo/issues/1#issuecomment-${1000 + n}`,
    ...over,
  };
}
export const QUESTION = "Which way?\nOption A: keep it\nOption B: drop it\nRecommendation: Option A";

export interface FakeIssue {
  number: number;
  title: string;
  createdAt: string;
  updatedAt: string;
  url: string;
  comments: { totalCount: number; nodes: FakeComment[] };
}
export function issue(over: Partial<Omit<FakeIssue, "comments">> = {}, comments: FakeComment[] = []): FakeIssue {
  const number = over.number ?? 1;
  return {
    number,
    title: `Title ${number}`,
    createdAt: "2026-12-01T09:00:00Z",
    updatedAt: "2026-12-05T09:00:00Z",
    url: `https://github.com/example-owner/example-repo/issues/${number}`,
    ...over,
    comments: { totalCount: comments.length, nodes: comments },
  };
}

/**
 * One gh call per project, answered with two aliases of the repository: "waiting" (open issues with label needs:decision)
 * and "recent" (issues updated since a date). Each has totalCount and nodes.
 */
export function decisionsJson(
  waiting: FakeIssue[],
  recent: FakeIssue[] = [],
  totals: { waiting?: number; recent?: number } = {},
): string {
  return JSON.stringify({
    data: {
      repository: {
        waiting: { totalCount: totals.waiting ?? waiting.length, nodes: waiting },
        recent: { totalCount: totals.recent ?? recent.length, nodes: recent },
      },
    },
  });
}

/** The real answer of GitHub for a repository that does not exist or is not visible. */
export const NOT_FOUND_OUTCOME: GhOutcome = done(
  JSON.stringify({
    data: { repository: null },
    errors: [
      {
        type: "NOT_FOUND",
        path: ["repository"],
        locations: [{ line: 1, column: 9 }],
        message: "Could not resolve to a Repository with the name 'other-owner/other-repo'.",
      },
    ],
  }),
  "gh: Could not resolve to a Repository with the name 'other-owner/other-repo'.",
  1,
);

export const repoOf = (c: GhCall): string => {
  const own = c.args.find((a) => a.startsWith("owner="))?.slice(6);
  const name = c.args.find((a) => a.startsWith("name="))?.slice(5);
  return `${own}/${name}`;
};

/** Routes each gh call by the owner= and name= values to the outcome for that repository. */
export function ghByRepo(map: Record<string, GhOutcome | ((c: GhCall) => GhOutcome | Promise<GhOutcome>)>): ScriptedGh {
  return scriptedGh((c) => {
    const h = map[repoOf(c)];
    if (!h) return done("", "unexpected repo", 1);
    return typeof h === "function" ? h(c) : h;
  });
}
