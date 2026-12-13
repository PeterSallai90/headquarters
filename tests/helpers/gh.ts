// #38: fake gh runner for server tests. No process is started, no network is used.
import assert from "node:assert/strict";
import type { GhOutcome, GhRunner } from "../../src/server/github/gh.ts";

export type { GhOutcome };

export type FakeGh = GhRunner & { calls: string[][] };

/** Returns the canned outcomes in order (the last one repeats) and records every argument array. */
export function fakeGh(outcomes: GhOutcome | GhOutcome[]): FakeGh {
  const list = Array.isArray(outcomes) ? outcomes : [outcomes];
  const calls: string[][] = [];
  const run = (async (args: readonly string[]) => {
    calls.push([...args]);
    return list[Math.min(calls.length - 1, list.length - 1)] as GhOutcome;
  }) as FakeGh;
  run.calls = calls;
  return run;
}

/** A runner that fails the test when it is called. */
export const noGh: GhRunner = async () => {
  assert.fail("gh must not be called");
};

export const done = (stdout: string, stderr = "", exitCode = 0): GhOutcome => ({
  kind: "done",
  exitCode,
  stdout,
  stderr,
});

/** GraphQL answer for the issues query. */
export function issuesJson(nodes: unknown[], totalCount = nodes.length): string {
  return JSON.stringify({ data: { repository: { issues: { totalCount, nodes } } } });
}
export function node(over: Record<string, unknown> = {}) {
  return {
    number: 1,
    title: "Title",
    createdAt: "2026-12-01T09:00:00Z",
    updatedAt: "2026-12-02T09:00:00Z",
    author: { login: "example-user" },
    milestone: { title: "M1 Cockpit" },
    labels: { nodes: [{ name: "type:feature" }] },
    ...over,
  };
}

// #42: scripted fake for the write path. Records args and stdin input; a handler may return a promise
// (a deferred outcome) so concurrency can be tested. No process, no network.
export interface GhCall {
  args: string[];
  input: string | undefined;
}
export type ScriptedGh = GhRunner & { log: GhCall[]; mutations: GhCall[]; reads: GhCall[] };
export function scriptedGh(handler: (call: GhCall) => GhOutcome | Promise<GhOutcome>): ScriptedGh {
  const log: GhCall[] = [];
  const run = (async (args: readonly string[], opts?: { input?: string }) => {
    const call = { args: [...args], input: opts?.input };
    log.push(call);
    return handler(call);
  }) as ScriptedGh;
  run.log = log;
  Object.defineProperty(run, "mutations", { get: () => log.filter((c) => c.input !== undefined) });
  Object.defineProperty(run, "reads", { get: () => log.filter((c) => c.input === undefined) });
  return run;
}
export const isMutation = (c: GhCall) => c.input !== undefined;
export const isLookup = (c: GhCall) =>
  c.input === undefined && c.args.join(" ").includes("viewer") && !c.args.join(" ").includes("projectItems");

export function optionsJson(
  over: {
    types?: string[];
    lanes?: string[];
    milestones?: { number: number; title: string }[];
    issuesEnabled?: boolean;
    extraLabels?: string[];
    /** Labels that are not type:/lane:, e.g. area:ui; also forbidden ones to prove they are dropped. */
    others?: string[];
  } = {},
): string {
  const types = over.types ?? ["type:bug", "type:chore", "type:feature"];
  const lanes = over.lanes ?? ["lane:fast", "lane:full"];
  const ms = over.milestones ?? [{ number: 2, title: "M1 Cockpit" }];
  const lab = (n: string) => ({ id: `LA_${n}`, name: n });
  return JSON.stringify({
    data: {
      repository: {
        id: "R_repo1",
        hasIssuesEnabled: over.issuesEnabled ?? true,
        types: { nodes: [...types, ...(over.extraLabels ?? [])].map(lab) },
        lanes: { nodes: lanes.map(lab) },
        // every label of the repo (assumed field name `labels`), for the "Other labels" list
        labels: { nodes: [...types, ...lanes, ...(over.extraLabels ?? []), ...(over.others ?? [])].map(lab) },
        milestones: { nodes: ms.map((m) => ({ id: `MI_${m.number}`, ...m })) },
      },
    },
  });
}
export const createdJson = (n: number) => JSON.stringify({ data: { createIssue: { issue: { number: n } } } });
export const lookupJson = (nodes: unknown[], login = "owner-login") =>
  JSON.stringify({ data: { viewer: { login }, repository: { issues: { nodes } } } });
