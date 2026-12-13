// #66 AC3, AC6: request key, the addSubIssue allowlist row and where it may be used (fake gh only).
// Run: node --test tests/server/parent-request.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { linkParent } from "../../src/server/github/issue-steps.ts";
import { ghMutate, MUTATIONS } from "../../src/server/github/write.ts";
import { parseNewIssueRequest } from "../../src/server/writes/request.ts";
import { done, fakeGh } from "../helpers/gh.ts";
import { bodyOf, make, post, script, valid } from "../helpers/write-app.ts";

const linked = JSON.stringify({ data: { addSubIssue: { issue: { number: 12 }, subIssue: { number: 57 } } } });

// ---------- AC3: the request ----------

test("AC3 parent is required and is null or an integer of 1 or more", () => {
  assert.equal(parseNewIssueRequest(valid({ parent: null })).ok, true);
  assert.equal(parseNewIssueRequest(valid({ parent: 12 })).ok, true);
  const missing = valid() as Record<string, unknown>;
  delete missing.parent;
  assert.equal(parseNewIssueRequest(missing).ok, false);
  for (const parent of [0, -1, 1.5, "12", true, [12], {}, Number.NaN]) {
    assert.equal(parseNewIssueRequest(valid({ parent })).ok, false, JSON.stringify(parent));
  }
});

test("AC3 a parent equal to the issue number of a retry is a 400 and nothing reaches gh", async () => {
  const gh = script();
  const { app } = make(gh);
  const res = await post(app, valid({ parent: 12, issue: 12 }));
  assert.equal(res.status, 400);
  assert.equal((await bodyOf(res)).ok, false);
  assert.equal(gh.log.length, 0);
});

// ---------- AC6: the allowlist ----------

test("AC6 ADD_SUB_ISSUE is one mutation and cannot replace, remove or reorder", () => {
  assert.match(MUTATIONS.ADD_SUB_ISSUE, /^\s*mutation[\s\S]*addSubIssue/);
  assert.doesNotMatch(MUTATIONS.ADD_SUB_ISSUE, /replaceParent|subIssueUrl|removeSubIssue|reprioritizeSubIssue/);
});

test("AC6 ADD_SUB_ISSUE variables: exactly issueId and subIssueId, non-empty and different; else gh is not called", async () => {
  const bad: Record<string, unknown>[] = [
    {},
    { issueId: "E" },
    { issueId: "E", subIssueId: "I", extra: "x" },
    { issueId: "", subIssueId: "I" },
    { issueId: "E", subIssueId: "" },
    { issueId: "E", subIssueId: 5 },
    { issueId: "E", subIssueId: "E" },
    { issueId: "E", subIssueId: "I", replaceParent: true },
  ];
  for (const v of bad) {
    const gh = fakeGh(done(linked));
    const r = await ghMutate(gh, MUTATIONS.ADD_SUB_ISSUE, v);
    assert.equal(r.kind, "failed", JSON.stringify(v));
    assert.equal(gh.calls.length, 0);
  }
  const gh = fakeGh(
    done(JSON.stringify({ data: { addSubIssue: { issue: { number: 12 }, subIssue: { number: 57 } } } })),
  );
  assert.equal((await ghMutate(gh, MUTATIONS.ADD_SUB_ISSUE, { issueId: "E", subIssueId: "I" })).kind, "ok");
  assert.equal(gh.calls.length, 1);
});

test("AC6 an answer without a positive subIssue.number is not ok", async () => {
  for (const data of [
    {},
    { addSubIssue: {} },
    { addSubIssue: { subIssue: { number: 0 } } },
    { addSubIssue: { subIssue: {} } },
  ]) {
    const r = await ghMutate(fakeGh(done(JSON.stringify({ data }))), MUTATIONS.ADD_SUB_ISSUE, {
      issueId: "E",
      subIssueId: "I",
    });
    assert.notEqual(r.kind, "ok", JSON.stringify(data));
  }
});

test("AC6 linkParent refuses empty or equal ids without a gh call", async () => {
  for (const [a, b] of [
    ["", "I"],
    ["E", ""],
    ["E", "E"],
    ["", ""],
  ] as const) {
    const gh = fakeGh(done(linked));
    const r = await linkParent(gh, a, b);
    assert.notEqual(r.kind, "ok");
    assert.equal(gh.calls.length, 0);
  }
});

test("AC6 only issue-steps.ts uses MUTATIONS.ADD_SUB_ISSUE", () => {
  const root = path.join(import.meta.dirname, "..", "..", "src");
  const users: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.tsx?$/.test(e.name) && fs.readFileSync(p, "utf8").includes("ADD_SUB_ISSUE")) {
        users.push(path.relative(root, p).replaceAll("\\", "/"));
      }
    }
  };
  walk(root);
  assert.deepEqual(users.sort(), ["server/github/issue-steps.ts", "server/github/write.ts"]);
});

test("AC6 the epics reads are queries, never mutations", () => {
  const src = fs.readFileSync(path.join(import.meta.dirname, "..", "..", "src/server/github/epics.ts"), "utf8");
  assert.doesNotMatch(src, /mutation/);
  assert.match(src, /type:epic/);
});
