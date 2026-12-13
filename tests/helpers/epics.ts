// #66: scripted fake GitHub for the parent (epic) step and the epics reads. Builds on the #64 board world.
// Reads are told apart by the query text, the write by the mutation name inside the JSON on stdin.

import { type BoardWorld, boardHandler } from "./board.ts";
import { done, type GhCall, type GhOutcome, isMutation } from "./gh.ts";
import { stdinOf } from "./write-app.ts";

export interface EpicCfg {
  number: number;
  title?: string;
  open?: boolean;
  /** Labels of the issue; default ["type:epic"]. */
  labels?: string[];
  /** Number of sub-issues it already has. */
  subIssues?: number;
  /** Repository the search hit belongs to; default the registry repo. */
  repo?: string;
}
type Hook = (c: GhCall) => GhOutcome | Promise<GhOutcome>;
export interface EpicWorld extends BoardWorld {
  epics: EpicCfg[];
  /** false = the repository has no type:epic label. */
  hasLabel?: boolean;
  /** Overrides totalCount of the list read. */
  total?: number;
  /** The parent the new issue already has (null = none). Set by a successful link. */
  childParent?: number | null;
  epicsRead?: Hook;
  searchRead?: Hook;
  linkRead?: Hook;
  link?: Hook;
}
export const epicId = (n: number) => `E_${n}`;
export const childId = (n: number) => `I_${n}`;
const REPO = "example-owner/example-repo";
const isEpic = (e: EpicCfg) => (e.labels ?? ["type:epic"]).includes("type:epic");

export const epicsJson = (w: EpicWorld) =>
  JSON.stringify({
    data: {
      repository: {
        label: w.hasLabel === false ? null : { name: "type:epic" },
        issues: {
          totalCount: w.total ?? w.epics.filter((e) => e.open !== false).length,
          nodes: w.epics
            .filter((e) => e.open !== false && isEpic(e))
            .map((e) => ({ number: e.number, title: e.title ?? `Epic ${e.number}` })),
        },
      },
    },
  });
const hit = (e: EpicCfg) => ({
  __typename: "Issue",
  number: e.number,
  title: e.title ?? `Epic ${e.number}`,
  state: e.open === false ? "CLOSED" : "OPEN",
  repository: { nameWithOwner: e.repo ?? REPO },
  labels: { nodes: (e.labels ?? ["type:epic"]).map((name) => ({ name })) },
});
export const searchJson = (hits: unknown[], issueCount = hits.length) =>
  JSON.stringify({ data: { search: { issueCount, nodes: hits } } });
export const notFound = (path: string) =>
  done(
    JSON.stringify({
      data: { repository: { [path]: null } },
      errors: [{ type: "NOT_FOUND", path: ["repository", path], message: "x" }],
    }),
    "",
    1,
  );

const numberOf = (text: string, alias: string) =>
  Number(new RegExp(`${alias}: issue\\(number: (\\d+)\\)`).exec(text)?.[1]);

/** Link read: the new issue's id and parent, plus the epic's id, state, labels and sub-issue count. */
function linkReadJson(w: EpicWorld, text: string): GhOutcome {
  const c = numberOf(text, "child");
  const p = numberOf(text, "epic");
  const e = w.epics.find((x) => x.number === p);
  if (!e) return notFound("epic");
  return done(
    JSON.stringify({
      data: {
        repository: {
          child: { id: childId(c), parent: w.childParent == null ? null : { number: w.childParent } },
          epic: {
            id: epicId(p),
            state: e.open === false ? "CLOSED" : "OPEN",
            labels: { nodes: (e.labels ?? ["type:epic"]).map((name) => ({ name })) },
            subIssuesSummary: { total: e.subIssues ?? 0 },
          },
        },
      },
    }),
  );
}

export function epicHandler(w: EpicWorld) {
  const board = boardHandler(w);
  return async (c: GhCall): Promise<GhOutcome> => {
    if (isMutation(c)) {
      if (!stdinOf(c).query.includes("addSubIssue")) return board(c);
      const out = await (w.link ?? (() => linkOk(c)))(c);
      if (out.kind === "done" && out.exitCode === 0) {
        w.childParent = Number(String(stdinOf(c).variables.issueId).slice(2));
      }
      return out;
    }
    const text = c.args.join(" ");
    if (text.includes("subIssuesSummary")) return (w.linkRead ?? (() => linkReadJson(w, text)))(c);
    if (text.includes("labels: [$label]")) return (w.epicsRead ?? (() => done(epicsJson(w))))(c);
    if (text.includes("search(")) {
      return (w.searchRead ?? (() => done(searchJson(w.epics.map(hit)))))(c);
    }
    if (text.includes("title state labels")) {
      const e = w.epics.find((x) => x.number === Number(/issue\(number: (\d+)\)/.exec(text)?.[1]));
      return e ? done(JSON.stringify({ data: { repository: { issue: hit(e) } } })) : notFound("issue");
    }
    return board(c);
  };
}
export const linkOk = (c: GhCall) => {
  const v = stdinOf(c).variables;
  return done(
    JSON.stringify({
      data: {
        addSubIssue: {
          issue: { number: Number(String(v.issueId).slice(2)) },
          subIssue: { number: Number(String(v.subIssueId).slice(2)) },
        },
      },
    }),
  );
};
export const isLink = (c: GhCall) => isMutation(c) && stdinOf(c).query.includes("addSubIssue");
