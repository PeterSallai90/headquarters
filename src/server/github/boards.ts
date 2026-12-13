// Reads the project boards (Projects v2) linked to a repository, with their "Priority" and "Status" fields,
// and the board items of one issue (#64, ADR 0006 addendum). Ids stay on the server; toBoardsPart() drops them.
// Both queries are constants without double quotes; the field names go in as variables.
import type { BoardOption, BoardsPart } from "../../shared/api.ts";
import { FAILURES, type GithubFailure } from "./failures.ts";
import type { GhRunner } from "./gh.ts";
import { ghGraphql } from "./graphql.ts";

export const PRIORITY_FIELD = "Priority";
export const STATUS_FIELD = "Status";
export const BACKLOG_OPTION = "Backlog";
export const AUTO_STATUS_WORKFLOW = "Item added to project";

export const BOARDS_QUERY =
  "query($owner: String!, $name: String!, $field: String!, $statusField: String!) { repository(owner: $owner, name: $name) { projectsV2(first: 100, orderBy: {field: NUMBER, direction: ASC}) { totalCount nodes { id number title closed priority: field(name: $field) { __typename ... on ProjectV2SingleSelectField { id name options { id name } } } status: field(name: $statusField) { __typename ... on ProjectV2SingleSelectField { id options { id name } } } workflows(first: 20) { nodes { name enabled } } } } } }";

export function issueItemsQuery(n: number): string {
  if (!Number.isInteger(n) || n < 1) throw new Error("not an issue number");
  return `query($owner: String!, $name: String!) { viewer { login } repository(owner: $owner, name: $name) { issue(number: ${n}) { id title body author { login } projectItems(first: 100, includeArchived: true) { nodes { id project { id } } } } } }`;
}

const MAX_OPTIONS = 100;
const MAX_TITLE = 256;
const MAX_OPTION_NAME = 100;

/** Server-only shape of one board: never sent to the browser. */
export interface BoardIds {
  projectId: string;
  number: number;
  title: string;
  priority: { fieldId: string; options: { id: string; name: string }[]; more: boolean } | null;
  status: { fieldId: string; backlogOptionId: string } | null;
  /** True when the board's "Item added to project" workflow is on: that workflow sets Status itself. */
  boardSetsStatus: boolean;
}
export type BoardsResult = { ok: true; boards: BoardIds[]; more: boolean } | { ok: false; failure: GithubFailure };

const bad = { ok: false, failure: FAILURES["bad-output"] } as const;
const rec = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
const hasControl = (s: string): boolean => [...s].some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127);

type Opt = { id: string; name: string };
function readOptions(raw: unknown): Opt[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: Opt[] = [];
  for (const o of raw) {
    const r = rec(o);
    if (typeof r?.id !== "string" || typeof r.name !== "string" || r.id === "") return undefined;
    out.push({ id: r.id, name: r.name });
  }
  return out;
}

/** The single-select field behind an alias, or null when it is missing or of another type. */
function selectField(raw: unknown): { id: string; options: Opt[] } | null | undefined {
  if (raw === null || raw === undefined) return null;
  const f = rec(raw);
  if (!f || typeof f.__typename !== "string") return undefined;
  if (f.__typename !== "ProjectV2SingleSelectField") return null;
  const options = readOptions(f.options);
  if (typeof f.id !== "string" || f.id === "" || !options) return undefined;
  return { id: f.id, options };
}

function boardSetsStatus(raw: unknown): boolean | undefined {
  const nodes = rec(raw)?.nodes;
  if (!Array.isArray(nodes)) return undefined;
  let on = false;
  for (const n of nodes) {
    const r = rec(n);
    if (typeof r?.name !== "string" || typeof r.enabled !== "boolean") return undefined;
    if (r.name === AUTO_STATUS_WORKFLOW && r.enabled) on = true;
  }
  return on;
}

export async function readBoards(run: GhRunner, repo: string): Promise<BoardsResult> {
  const [owner, name] = repo.split("/");
  if (!owner || !name) return bad;
  const res = await ghGraphql(run, BOARDS_QUERY, { owner, name, field: PRIORITY_FIELD, statusField: STATUS_FIELD });
  if (!res.ok) return res;
  const projects = rec(rec(rec(res.data)?.repository)?.projectsV2);
  const nodes = projects?.nodes;
  const total = projects?.totalCount;
  if (!Array.isArray(nodes) || typeof total !== "number" || !Number.isInteger(total)) return bad;
  const boards: BoardIds[] = [];
  const seen = new Set<number>();
  for (const raw of nodes) {
    const n = rec(raw);
    if (
      typeof n?.id !== "string" ||
      n.id === "" ||
      typeof n.number !== "number" ||
      !Number.isInteger(n.number) ||
      n.number < 1 ||
      typeof n.title !== "string" ||
      typeof n.closed !== "boolean"
    ) {
      return bad;
    }
    if (n.closed) continue;
    if (n.title.length > MAX_TITLE || hasControl(n.title)) return bad;
    if (seen.has(n.number)) return bad;
    seen.add(n.number);
    const prio = selectField(n.priority);
    const status = selectField(n.status);
    const sets = boardSetsStatus(n.workflows);
    if (prio === undefined || status === undefined || sets === undefined) return bad;
    let priority: BoardIds["priority"] = null;
    if (prio) {
      const kept = prio.options.slice(0, MAX_OPTIONS);
      if (kept.some((o) => o.name.length > MAX_OPTION_NAME || hasControl(o.name))) return bad;
      priority = { fieldId: prio.id, options: kept, more: prio.options.length > MAX_OPTIONS };
    }
    const backlog = status?.options.find((o) => o.name === BACKLOG_OPTION);
    boards.push({
      projectId: n.id,
      number: n.number,
      title: n.title,
      priority,
      status: status && backlog ? { fieldId: status.id, backlogOptionId: backlog.id } : null,
      boardSetsStatus: sets,
    });
  }
  return { ok: true, boards, more: total > nodes.length };
}

/** The part that may go to the browser: numbers, titles and names only, never an id. */
export function toBoardsPart(r: BoardsResult): BoardsPart {
  if (!r.ok) return { state: "unavailable", code: r.failure.code, message: r.failure.message };
  const boards: BoardOption[] = r.boards.map((b) => ({
    number: b.number,
    title: b.title,
    priority: b.priority ? { options: b.priority.options.map((o) => o.name), more: b.priority.more } : null,
    status: b.boardSetsStatus ? "board-sets-status" : b.status ? "backlog" : "no-backlog",
  }));
  return { state: "ok", more: r.more, boards };
}

export interface IssueItems {
  viewer: string;
  issue: { id: string; title: string; body: string; author: string | null };
  /** The boards the issue is on: item id and board id. */
  items: { id: string; projectId: string }[];
}
export type IssueItemsResult = { ok: true; read: IssueItems } | { ok: false; failure: GithubFailure };

export async function readIssueItems(run: GhRunner, repo: string, n: number): Promise<IssueItemsResult> {
  const [owner, name] = repo.split("/");
  if (!owner || !name) return bad;
  const res = await ghGraphql(run, issueItemsQuery(n), { owner, name });
  if (!res.ok) return res;
  const data = rec(res.data);
  const viewer = rec(data?.viewer)?.login;
  const issue = rec(rec(data?.repository)?.issue);
  const author = issue?.author === null ? null : rec(issue?.author)?.login;
  const nodes = rec(issue?.projectItems)?.nodes;
  if (
    typeof viewer !== "string" ||
    typeof issue?.id !== "string" ||
    issue.id === "" ||
    typeof issue.title !== "string" ||
    typeof issue.body !== "string" ||
    (author !== null && typeof author !== "string") ||
    !Array.isArray(nodes)
  ) {
    return bad;
  }
  const items: IssueItems["items"] = [];
  for (const raw of nodes) {
    const r = rec(raw);
    const projectId = rec(r?.project)?.id;
    if (typeof r?.id !== "string" || r.id === "" || typeof projectId !== "string") return bad;
    items.push({ id: r.id, projectId });
  }
  return {
    ok: true,
    read: { viewer, issue: { id: issue.id, title: issue.title, body: issue.body, author }, items },
  };
}
