// Reads for the parent issue (#66): the open type:epic issues of the registry repository, a title search
// among them, and the link read of the parent step. Reads only (ADR 0005 rules); the one write that links
// a sub-issue lives in write.ts and issue-steps.ts. Ids stay on the server; titles are untrusted text.
import type { EpicOption } from "../../shared/api.ts";
import { classifyFailure, FAILURES, type GithubFailure } from "./failures.ts";
import type { GhRunner } from "./gh.ts";
import { ghGraphql, parseGraphqlOutcome } from "./graphql.ts";

export const EPIC_LABEL = "type:epic";
const LIST_SIZE = 100;
const SEARCH_SIZE = 50;
const MAX_TITLE = 256;

export const EPICS_QUERY =
  "query($owner: String!, $name: String!, $label: String!) { repository(owner: $owner, name: $name) { label(name: $label) { name } issues(first: 100, states: OPEN, labels: [$label], orderBy: {field: CREATED_AT, direction: DESC}) { totalCount nodes { number title } } } }";
export const SEARCH_QUERY =
  "query($q: String!) { search(query: $q, type: ISSUE, first: 50) { issueCount nodes { __typename ... on Issue { number title state repository { nameWithOwner } labels(first: 100) { nodes { name } } } } } }";

const int = (n: number): number => {
  if (!Number.isInteger(n) || n < 1) throw new Error("not an issue number");
  return n;
};
export const epicByNumberQuery = (n: number): string =>
  `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { issue(number: ${int(n)}) { number title state labels(first: 100) { nodes { name } } } } }`;
export const parentLinkQuery = (child: number, parent: number): string =>
  `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { child: issue(number: ${int(child)}) { id parent { number } } epic: issue(number: ${int(parent)}) { id state labels(first: 100) { nodes { name } } subIssuesSummary { total } } } }`;

const bad = { ok: false, failure: FAILURES["bad-output"] } as const;
const rec = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 1;
const clean = (s: string): string =>
  [...s]
    .map((ch) => (ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127 ? " " : ch))
    .join("")
    .slice(0, MAX_TITLE);
const splitRepo = (repo: string): [string, string] | undefined => {
  const [owner, name] = repo.split("/");
  return owner && name ? [owner, name] : undefined;
};
const hasEpicLabel = (labels: unknown): boolean | undefined => {
  const nodes = rec(labels)?.nodes;
  if (!Array.isArray(nodes)) return undefined;
  let found = false;
  for (const n of nodes) {
    const name = rec(n)?.name;
    if (typeof name !== "string") return undefined;
    if (name === EPIC_LABEL) found = true;
  }
  return found;
};

export type EpicsResult = { ok: true; epics: EpicOption[]; more: boolean } | { ok: false; failure: GithubFailure };

export async function readEpics(run: GhRunner, repo: string): Promise<EpicsResult> {
  const parts = splitRepo(repo);
  if (!parts) return bad;
  const res = await ghGraphql(run, EPICS_QUERY, { owner: parts[0], name: parts[1], label: EPIC_LABEL });
  if (!res.ok) return res;
  const r = rec(rec(res.data)?.repository);
  if (!r || !("label" in r)) return bad;
  if (r.label === null) return { ok: true, epics: [], more: false };
  const issues = rec(r.issues);
  const nodes = issues?.nodes;
  if (!issues || !Array.isArray(nodes) || typeof issues.totalCount !== "number") return bad;
  const epics: EpicOption[] = [];
  for (const raw of nodes) {
    const n = rec(raw);
    if (!isNum(n?.number) || typeof n.title !== "string") return bad;
    epics.push({ number: n.number, title: clean(n.title) });
  }
  return { ok: true, epics, more: issues.totalCount > LIST_SIZE };
}

/** Quotes and backslashes are replaced so the text stays one quoted phrase. */
const phrase = (text: string): string => text.replace(/["\\]/g, " ").replace(/\s+/g, " ").trim();

export async function searchEpics(run: GhRunner, repo: string, text: string): Promise<EpicsResult> {
  const parts = splitRepo(repo);
  if (!parts) return bad;
  const direct = /^#?([0-9]{1,9})$/.exec(text.trim());
  if (direct) {
    const n = Number(direct[1]);
    if (n < 1) return { ok: true, epics: [], more: false };
    const out = await readMissingAware(run, epicByNumberQuery(n), parts, "issue");
    if (!out.ok) return out;
    const issue = rec(rec(out.data.repository)?.issue);
    if (out.missing.has("issue") || issue === undefined) return { ok: true, epics: [], more: false };
    if (!isNum(issue.number) || typeof issue.title !== "string" || typeof issue.state !== "string") return bad;
    const epic = hasEpicLabel(issue.labels);
    if (epic === undefined) return bad;
    if (issue.state !== "OPEN" || !epic) return { ok: true, epics: [], more: false };
    return { ok: true, epics: [{ number: issue.number, title: clean(issue.title) }], more: false };
  }
  const q = `repo:${repo} is:issue is:open label:"${EPIC_LABEL}" in:title "${phrase(text)}"`;
  const res = await ghGraphql(run, SEARCH_QUERY, { q });
  if (!res.ok) return res;
  const search = rec(rec(res.data)?.search);
  const nodes = search?.nodes;
  if (!search || !Array.isArray(nodes) || typeof search.issueCount !== "number") return bad;
  const epics: EpicOption[] = [];
  for (const raw of nodes) {
    const n = rec(raw);
    if (!n || typeof n.__typename !== "string") return bad;
    if (n.__typename !== "Issue") continue;
    const nameWithOwner = rec(n.repository)?.nameWithOwner;
    const epic = hasEpicLabel(n.labels);
    if (!isNum(n.number) || typeof n.title !== "string" || typeof nameWithOwner !== "string" || epic === undefined) {
      return bad;
    }
    if (nameWithOwner.toLowerCase() !== repo.toLowerCase() || n.state !== "OPEN" || !epic) continue;
    epics.push({ number: n.number, title: clean(n.title) });
  }
  return { ok: true, epics, more: search.issueCount > SEARCH_SIZE };
}

/** Like ghGraphql, but a NOT_FOUND on repository.<alias> (with that field null) is not a failure. */
async function readMissingAware(
  run: GhRunner,
  query: string,
  [owner, name]: [string, string],
  ...aliases: string[]
): Promise<{ ok: true; data: Record<string, unknown>; missing: Set<string> } | { ok: false; failure: GithubFailure }> {
  const outcome = await run(["api", "graphql", "-f", `query=${query}`, "-f", `owner=${owner}`, "-f", `name=${name}`]);
  const parsed = parseGraphqlOutcome(outcome);
  if (parsed.kind === "data") {
    const data = rec(parsed.data);
    return data ? { ok: true, data, missing: new Set() } : bad;
  }
  if (parsed.kind === "errors") {
    const data = rec(parsed.data);
    const repository = rec(data?.repository);
    const missing = new Set<string>();
    const raw = JSON.parse(outcome.kind === "done" ? outcome.stdout : "{}") as { errors?: unknown[] };
    const onlyMissing = (raw.errors ?? []).every((e) => {
      const err = rec(e);
      const path = err?.path;
      const alias = Array.isArray(path) && path.length === 2 && path[0] === "repository" ? path[1] : undefined;
      if (err?.type === "NOT_FOUND" && typeof alias === "string" && aliases.includes(alias)) {
        if (repository && repository[alias] === null) {
          missing.add(alias);
          return true;
        }
      }
      return false;
    });
    if (data && repository && onlyMissing) return { ok: true, data, missing };
    return { ok: false, failure: classifyFailure(outcome, parsed.types) };
  }
  if (parsed.kind === "unreadable") return bad;
  return { ok: false, failure: classifyFailure(outcome) };
}

export interface ParentLink {
  childId: string;
  childParent: number | null;
  epic: { id: string; open: boolean; isEpic: boolean; subIssues: number } | null;
}
export type ParentLinkResult = { ok: true; link: ParentLink } | { ok: false; failure: GithubFailure };

/** What the parent step needs right before it links: both ids, the new issue's parent and the epic's state. */
export async function readParentLink(
  run: GhRunner,
  repo: string,
  child: number,
  parent: number,
): Promise<ParentLinkResult> {
  const parts = splitRepo(repo);
  if (!parts) return bad;
  const out = await readMissingAware(run, parentLinkQuery(child, parent), parts, "epic");
  if (!out.ok) return out;
  const r = rec(out.data.repository);
  // No epic: nothing can be linked, so the new issue's own data does not matter.
  if (out.missing.has("epic") || r?.epic === null)
    return { ok: true, link: { childId: "", childParent: null, epic: null } };
  const c = rec(r?.child);
  if (typeof c?.id !== "string" || c.id === "" || !("parent" in c)) return bad;
  let childParent: number | null = null;
  if (c.parent !== null) {
    const pn = rec(c.parent)?.number;
    if (!isNum(pn)) return bad;
    childParent = pn;
  }
  const e = rec(r?.epic);
  const isEpic = hasEpicLabel(e?.labels);
  const total = rec(e?.subIssuesSummary)?.total;
  if (typeof e?.id !== "string" || e.id === "" || typeof e.state !== "string" || isEpic === undefined) return bad;
  if (typeof total !== "number" || !Number.isInteger(total) || total < 0) return bad;
  return {
    ok: true,
    link: { childId: c.id, childParent, epic: { id: e.id, open: e.state === "OPEN", isEpic, subIssues: total } },
  };
}
