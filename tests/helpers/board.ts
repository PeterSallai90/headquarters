// #64: scripted fake GitHub for the board, Priority and Status steps. No process, no network.
// Reads are told apart by the constant query text (projectsV2 = boards read, projectItems = issue items read),
// writes by the mutation name inside the JSON on stdin.

import { createdJson, done, type GhCall, type GhOutcome, isMutation, lookupJson, optionsJson } from "./gh.ts";
import { stdinOf } from "./write-app.ts";

export interface BoardCfg {
  number: number;
  title?: string;
  closed?: boolean;
  /** Option names of the single-select "Priority" field; null = no such field; "other" = a field of another type. */
  priority?: string[] | null | "other";
  /** Option names of the single-select "Status" field; null = no such field. */
  status?: string[] | null;
  /** The "Item added to project" workflow is enabled. */
  setsStatus?: boolean;
}
export const projectIdOf = (n: number) => `PVT_${n}`;
export const priorityFieldOf = (n: number) => `PF_${n}`;
export const priorityOptionOf = (n: number, name: string) => `PO_${n}_${name}`;
export const statusFieldOf = (n: number) => `SF_${n}`;
export const statusOptionOf = (n: number, name: string) => `SO_${n}_${name}`;

const opts = (n: number, names: string[], idOf: (n: number, name: string) => string) =>
  names.map((name) => ({ id: idOf(n, name), name }));

export function boardNode(b: BoardCfg) {
  const n = b.number;
  const prio = b.priority === undefined ? ["High", "Medium", "Low"] : b.priority;
  const status = b.status === undefined ? ["Backlog", "In progress", "Done"] : b.status;
  return {
    id: projectIdOf(n),
    number: n,
    title: b.title ?? `Board ${n}`,
    closed: b.closed ?? false,
    priority:
      prio === null
        ? null
        : prio === "other"
          ? { __typename: "ProjectV2IterationField" }
          : {
              __typename: "ProjectV2SingleSelectField",
              id: priorityFieldOf(n),
              name: "Priority",
              options: opts(n, prio, priorityOptionOf),
            },
    status:
      status === null
        ? null
        : {
            __typename: "ProjectV2SingleSelectField",
            id: statusFieldOf(n),
            name: "Status",
            options: opts(n, status, statusOptionOf),
          },
    workflows: { nodes: [{ name: "Item added to project", enabled: b.setsStatus ?? false }] },
  };
}
export const boardsJson = (boards: BoardCfg[], totalCount = boards.length) =>
  JSON.stringify({ data: { repository: { projectsV2: { totalCount, nodes: boards.map(boardNode) } } } });

export interface Item {
  id: string;
  project: { id: string };
}
export function itemsJson(
  o: { items?: Item[]; author?: string; title?: string; body?: string; number?: number; login?: string } = {},
) {
  return JSON.stringify({
    data: {
      viewer: { login: o.login ?? "owner-login" },
      repository: {
        issue: {
          id: `I_${o.number ?? 57}`,
          title: o.title ?? "Fix the save dialog",
          body: o.body ?? "Steps...\n- [ ] item",
          author: { login: o.author ?? "owner-login" },
          projectItems: { nodes: o.items ?? [] },
        },
      },
    },
  });
}

type Hook = (c: GhCall) => GhOutcome | Promise<GhOutcome>;
export interface BoardWorld {
  boards: BoardCfg[];
  /** Items the issue already has (e.g. added by the board's auto-add workflow). */
  items: Item[];
  /** Replaces the whole answer of the boards read (offline, missing scope, ...). */
  boardsRead?: Hook;
  /** Replaces the answer of an issue-items read. */
  itemsRead?: Hook;
  /** Replaces the answer of a write, by kind. */
  add?: Hook;
  status?: Hook;
  priority?: Hook;
  create?: Hook;
  /** The issue as GitHub holds it (number, title, text, author) for the items read. */
  issue?: { number: number; title?: string; body?: string; author?: string };
  /** Overrides the repository read. */
  options?: Hook;
}
export const addOk = (id = "PVTI_new") => done(JSON.stringify({ data: { addProjectV2ItemById: { item: { id } } } }));
export const fieldOk = (id = "PVTI_new") =>
  done(JSON.stringify({ data: { updateProjectV2ItemFieldValue: { projectV2Item: { id } } } }));

export const kindOf = (c: GhCall): "create" | "add" | "field" | "other" => {
  if (!isMutation(c)) return "other";
  const q = stdinOf(c).query;
  if (q.includes("addProjectV2ItemById")) return "add";
  if (q.includes("updateProjectV2ItemFieldValue")) return "field";
  if (q.includes("createIssue")) return "create";
  return "other";
};

/** The handler for scriptedGh(). `world` may be changed between requests. */
export function boardHandler(world: BoardWorld) {
  return async (c: GhCall): Promise<GhOutcome> => {
    const num = world.issue?.number ?? 57;
    if (isMutation(c)) {
      const k = kindOf(c);
      if (k === "create") return (world.create ?? (() => done(createdJson(num))))(c);
      if (k === "add") {
        const out = await (world.add ?? (() => addOk()))(c);
        if (out.kind === "done" && out.exitCode === 0) {
          const v = stdinOf(c).variables;
          world.items.push({ id: "PVTI_new", project: { id: String(v.projectId) } });
        }
        return out;
      }
      if (k === "field") {
        const v = stdinOf(c).variables;
        const hook = String(v.fieldId).startsWith("SF_") ? world.status : world.priority;
        return (hook ?? (() => fieldOk()))(c);
      }
      throw new Error("unexpected mutation");
    }
    const text = c.args.join(" ");
    if (text.includes("projectsV2")) {
      return (world.boardsRead ?? (() => done(boardsJson(world.boards))))(c);
    }
    if (text.includes("projectItems")) {
      const read: Hook =
        world.itemsRead ??
        (() =>
          done(
            itemsJson({
              items: world.items,
              number: num,
              title: world.issue?.title,
              body: world.issue?.body,
              author: world.issue?.author,
            }),
          ));
      return read(c);
    }
    if (text.includes("viewer")) return done(lookupJson([]));
    return (world.options ?? (() => done(optionsJson())))(c);
  };
}
