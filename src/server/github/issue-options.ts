// Reads what the new-issue form may offer: the repository's type:* and lane:* labels and open milestones,
// with their GitHub ids. The ids stay on the server; toOptionsAnswer() drops them (ADR 0006 rule 3).
import type { BoardsPart, EpicsPart, IssueOptionsOk } from "../../shared/api.ts";
import { isNeverSet, isOtherLabel } from "../../shared/issue-rules.ts";
import { FAILURES, type GithubFailure } from "./failures.ts";
import type { GhRunner } from "./gh.ts";
import { ghGraphql } from "./graphql.ts";

export const OPTIONS_QUERY =
  "query($owner: String!, $name: String!, $typeQ: String!, $laneQ: String!) { repository(owner: $owner, name: $name) { id hasIssuesEnabled types: labels(first: 100, query: $typeQ) { nodes { id name } } lanes: labels(first: 100, query: $laneQ) { nodes { id name } } labels(first: 100, orderBy: {field: NAME, direction: ASC}) { nodes { id name } } milestones(first: 100, states: OPEN, orderBy: {field: NUMBER, direction: ASC}) { nodes { id number title } } } }";

export interface NamedId {
  id: string;
  name: string;
}
export interface MilestoneId {
  id: string;
  number: number;
  title: string;
}
export interface IssueOptionsData {
  repositoryId: string;
  issuesEnabled: boolean;
  types: NamedId[];
  lanes: NamedId[];
  /** All other labels (no type:, lane: or never-set ones). */
  labels: NamedId[];
  milestones: MilestoneId[];
}
export type OptionsResult = { ok: true; options: IssueOptionsData } | { ok: false; failure: GithubFailure };

const bad: OptionsResult = { ok: false, failure: FAILURES["bad-output"] };
const rec = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
const hasControl = (s: string): boolean => [...s].some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127);

/** GitHub's label search also matches descriptions, so only names that start with the prefix are kept. */
function readLabels(raw: unknown, keep: (name: string) => boolean): NamedId[] | undefined {
  const nodes = rec(raw)?.nodes;
  if (!Array.isArray(nodes)) return undefined;
  const out: NamedId[] = [];
  for (const n of nodes) {
    const r = rec(n);
    if (typeof r?.id !== "string" || typeof r.name !== "string") return undefined;
    if (!keep(r.name) || isNeverSet(r.name)) continue;
    if (r.name.length > 50 || hasControl(r.name)) return undefined;
    out.push({ id: r.id, name: r.name });
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

function readMilestones(raw: unknown): MilestoneId[] | undefined {
  const nodes = rec(raw)?.nodes;
  if (!Array.isArray(nodes)) return undefined;
  const out: MilestoneId[] = [];
  for (const n of nodes) {
    const r = rec(n);
    if (typeof r?.id !== "string" || typeof r.title !== "string") return undefined;
    if (typeof r.number !== "number" || !Number.isInteger(r.number) || r.number < 1) return undefined;
    out.push({ id: r.id, number: r.number, title: r.title });
  }
  return out;
}

export async function readIssueOptions(run: GhRunner, repo: string): Promise<OptionsResult> {
  const [owner, name] = repo.split("/");
  if (!owner || !name) return bad;
  const res = await ghGraphql(run, OPTIONS_QUERY, { owner, name, typeQ: "type:", laneQ: "lane:" });
  if (!res.ok) return res;
  const r = rec(rec(res.data)?.repository);
  if (typeof r?.id !== "string" || typeof r.hasIssuesEnabled !== "boolean") return bad;
  const types = readLabels(r.types, (n) => n.startsWith("type:"));
  const lanes = readLabels(r.lanes, (n) => n.startsWith("lane:"));
  const labels = readLabels(r.labels, isOtherLabel);
  const milestones = readMilestones(r.milestones);
  if (!types || !lanes || !labels || !milestones) return bad;
  return {
    ok: true,
    options: { repositoryId: r.id, issuesEnabled: r.hasIssuesEnabled, types, lanes, labels, milestones },
  };
}

/** The part that may go to the browser: names and numbers only, never an id. */
export function toOptionsAnswer(
  repo: string,
  o: IssueOptionsData,
  boards: BoardsPart,
  epics: EpicsPart,
): IssueOptionsOk {
  return {
    ok: true,
    repo,
    issuesEnabled: o.issuesEnabled,
    types: o.types.map((t) => t.name),
    lanes: o.lanes.map((l) => l.name),
    labels: o.labels.map((l) => l.name),
    milestones: o.milestones.map((m) => ({ number: m.number, title: m.title })),
    boards,
    epics,
  };
}
