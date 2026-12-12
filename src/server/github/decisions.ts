import type { RecentDecision, WaitingDecision } from "../../shared/api.ts";
import { parseQuestions } from "../../shared/questions.ts";
import { FAILURES, type GithubFailure } from "./failures.ts";
import type { GhRunner } from "./gh.ts";
import { ghGraphql } from "./graphql.ts";

export const WAITING_MAX = 100;
export const RECENT_MAX = 50;
export const QUESTION_CHARS = 1500;
export const REST_CHARS = 20_000;
export const RECENT_DAYS = 14;
const LINE_CHARS = 300;

const FIELDS = (comments: number) =>
  `totalCount nodes { number title createdAt updatedAt url comments(last: ${comments}) { totalCount nodes { author { login } body createdAt url } } }`;
/** One call per project: the open needs:decision issues, and the issues updated since a date (for "BA decision:" comments). */
export const DECISIONS_QUERY = `query($owner: String!, $name: String!, $since: DateTime!) { repository(owner: $owner, name: $name) { waiting: issues(first: ${WAITING_MAX}, states: OPEN, labels: ["needs:decision"], orderBy: {field: CREATED_AT, direction: ASC}) { ${FIELDS(10)} } recent: issues(first: 30, filterBy: {since: $since}, orderBy: {field: UPDATED_AT, direction: DESC}) { ${FIELDS(30)} } } }`;

export type DecisionsResult =
  | {
      ok: true;
      waiting: Omit<WaitingDecision, "projectId" | "projectName">[];
      recent: Omit<RecentDecision, "projectId" | "projectName">[];
      waitingCount: number;
      waitingHasMore: boolean;
    }
  | { ok: false; failure: GithubFailure };

const bad = { ok: false, failure: FAILURES["bad-output"] } as const;
const rec = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

interface Comment {
  login: string | null;
  body: string;
  createdAt: string;
  url: string;
}
interface Issue {
  number: number;
  title: string;
  createdAt: string;
  updatedAt: string;
  totalComments: number;
  comments: Comment[];
}

function mapComment(raw: unknown): Comment | undefined {
  const c = rec(raw);
  if (!c) return undefined;
  const author = c.author === null ? null : rec(c.author);
  if (author !== null && str(author?.login) === undefined) return undefined;
  const body = str(c.body);
  const createdAt = str(c.createdAt);
  const url = str(c.url);
  if (body === undefined || !createdAt || url === undefined) return undefined;
  return { login: author ? (author.login as string) : null, body, createdAt, url };
}

function mapIssue(raw: unknown): Issue | undefined {
  const n = rec(raw);
  if (!n) return undefined;
  const { number } = n;
  if (typeof number !== "number" || !Number.isInteger(number) || number < 1) return undefined;
  const title = str(n.title);
  const createdAt = str(n.createdAt);
  const updatedAt = str(n.updatedAt);
  const comments = rec(n.comments);
  const nodes = comments?.nodes;
  if (title === undefined || !createdAt || !updatedAt || !Array.isArray(nodes)) return undefined;
  const totalComments = comments?.totalCount;
  if (typeof totalComments !== "number") return undefined;
  const mapped: Comment[] = [];
  for (const c of nodes) {
    const m = mapComment(c);
    if (!m) return undefined;
    mapped.push(m);
  }
  return { number, title, createdAt, updatedAt, totalComments, comments: mapped };
}

function mapList(v: unknown): { total: number; issues: Issue[] } | undefined {
  const list = rec(v);
  if (!list || typeof list.totalCount !== "number" || !Array.isArray(list.nodes)) return undefined;
  const issues: Issue[] = [];
  for (const raw of list.nodes) {
    const i = mapIssue(raw);
    if (!i) return undefined;
    issues.push(i);
  }
  return { total: list.totalCount, issues };
}

const OPTION = /\boptions?\b/i;
const RECOMMEND = /\brecommend(?:ation|ed)\b/i;
// Options signal: the word, or at least two parsed options. Recommendation signal: "recommendation" or "recommended".
const isQuestion = (body: string): boolean =>
  RECOMMEND.test(body) && (OPTION.test(body) || parseQuestions(body).some((q) => q.options.length >= 2));
const asc = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export async function readDecisions(run: GhRunner, repo: string, now: Date): Promise<DecisionsResult> {
  const [owner, name] = repo.split("/");
  if (!owner || !name) return bad;
  const since = new Date(now.getTime() - RECENT_DAYS * 86_400_000);
  const res = await ghGraphql(run, DECISIONS_QUERY, { owner, name, since: since.toISOString() });
  if (!res.ok) return res;
  const repository = rec(rec(res.data)?.repository);
  const waiting = mapList(repository?.waiting);
  const recent = mapList(repository?.recent);
  if (!waiting || !recent) return bad;
  // An author counts only if it is the owner of the registered repo or the GitHub Actions bot; all else is data.
  const trusted = (c: Comment): boolean => {
    if (c.login === null) return false;
    const l = c.login.toLowerCase();
    return l === owner.toLowerCase() || l === "github-actions" || l === "github-actions[bot]";
  };
  const issueUrl = (n: number) => `https://github.com/${repo}/issues/${n}`;

  const items = [...waiting.issues].sort((a, b) => asc(a.createdAt, b.createdAt));
  const waitingOut = items.slice(0, WAITING_MAX).map((i) => {
    const match = i.comments.filter((c) => trusted(c) && isQuestion(c.body)).at(-1);
    return {
      number: i.number,
      title: i.title,
      createdAt: i.createdAt,
      updatedAt: i.updatedAt,
      url: issueUrl(i.number),
      comments: i.totalComments,
      question: match ? match.body.slice(0, QUESTION_CHARS) : null,
      questionRest: match ? match.body.slice(QUESTION_CHARS, QUESTION_CHARS + REST_CHARS) : "",
    };
  });

  const cutoff = since.getTime();
  const recentOut: Omit<RecentDecision, "projectId" | "projectName">[] = [];
  for (const i of recent.issues) {
    if (!(new Date(i.updatedAt).getTime() >= cutoff)) continue;
    for (const c of i.comments) {
      if (!trusted(c) || !c.body.startsWith("BA decision:")) continue;
      recentOut.push({
        number: i.number,
        title: i.title,
        line: (c.body.split(/\r?\n/, 1)[0] ?? "").slice(0, LINE_CHARS),
        date: c.createdAt,
        url: c.url.startsWith(`https://github.com/${repo}/issues/`) ? c.url : issueUrl(i.number),
      });
    }
  }
  recentOut.sort((a, b) => asc(b.date, a.date));
  return {
    ok: true,
    waiting: waitingOut,
    recent: recentOut.slice(0, RECENT_MAX),
    waitingCount: waiting.total,
    waitingHasMore: waiting.total > WAITING_MAX || items.length > WAITING_MAX,
  };
}
