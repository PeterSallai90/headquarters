// #38: fake gh runner for server tests. No process is started, no network is used.
import assert from "node:assert/strict";
import type { GhOutcome, GhRunner } from "../../src/server/github/gh.ts";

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
