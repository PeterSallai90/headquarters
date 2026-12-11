import type { IssueItem } from "../../shared/api.ts";
import { FAILURES, type GithubFailure } from "./failures.ts";
import type { GhRunner } from "./gh.ts";
import { ghGraphql } from "./graphql.ts";

const FIELDS =
  "totalCount nodes { number title createdAt updatedAt author { login } milestone { title } labels(first: 20) { nodes { name } } }";
export const ISSUES_QUERY = `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { issues(first: 100, states: OPEN, orderBy: {field: UPDATED_AT, direction: DESC}) { ${FIELDS} } } }`;
export const ISSUES_BY_LABEL_QUERY = `query($owner: String!, $name: String!, $label: String!) { repository(owner: $owner, name: $name) { issues(first: 100, states: OPEN, labels: [$label], orderBy: {field: UPDATED_AT, direction: DESC}) { ${FIELDS} } } }`;

export type IssuesResult = { ok: true; issues: IssueItem[]; hasMore: boolean } | { ok: false; failure: GithubFailure };

const bad: IssuesResult = { ok: false, failure: FAILURES["bad-output"] };
const rec = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;

function mapNode(raw: unknown, repo: string): IssueItem | undefined {
  const n = rec(raw);
  if (!n) return undefined;
  const { number, title, createdAt, updatedAt } = n;
  if (typeof number !== "number" || !Number.isInteger(number) || number < 1) return undefined;
  if (typeof title !== "string" || typeof createdAt !== "string" || typeof updatedAt !== "string") return undefined;
  const author = n.author === null ? null : rec(n.author);
  if (author !== null && typeof author?.login !== "string") return undefined;
  const ms = n.milestone === null ? null : rec(n.milestone);
  if (ms !== null && typeof ms?.title !== "string") return undefined;
  const labelNodes = rec(n.labels)?.nodes;
  if (!Array.isArray(labelNodes)) return undefined;
  const labels: string[] = [];
  for (const l of labelNodes) {
    const name = rec(l)?.name;
    if (typeof name !== "string") return undefined;
    labels.push(name);
  }
  return {
    number,
    title,
    labels,
    milestone: ms ? (ms.title as string) : null,
    author: author ? (author.login as string) : "ghost",
    createdAt,
    updatedAt,
    url: `https://github.com/${repo}/issues/${number}`,
  };
}

export async function listOpenIssues(run: GhRunner, repo: string, label?: string): Promise<IssuesResult> {
  const [owner, name] = repo.split("/");
  if (!owner || !name) return bad;
  const vars: Record<string, string> = { owner, name };
  if (label) vars.label = label;
  const res = await ghGraphql(run, label ? ISSUES_BY_LABEL_QUERY : ISSUES_QUERY, vars);
  if (!res.ok) return res;
  const issues = rec(rec(rec(res.data)?.repository)?.issues);
  const total = issues?.totalCount;
  const nodes = issues?.nodes;
  if (typeof total !== "number" || !Array.isArray(nodes)) return bad;
  const items: IssueItem[] = [];
  for (const raw of nodes) {
    const item = mapNode(raw, repo);
    if (!item) return bad;
    items.push(item);
  }
  items.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
  return { ok: true, issues: items, hasMore: total > items.length };
}
