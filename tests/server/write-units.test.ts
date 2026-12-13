// #42 AC3, AC5, AC7, AC12, AC14: shared rules, write allowlist and write log units.
// Run: node --test tests/server/write-units.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { ghMutate, MUTATIONS } from "../../src/server/github/write.ts";
import { createWriteLog } from "../../src/server/writes/write-log.ts";
import { BODY_MAX, bodyProblem, FORBIDDEN_LABELS, TITLE_MAX, titleProblem } from "../../src/shared/issue-rules.ts";
import { done, scriptedGh } from "../helpers/gh.ts";

test("AC3 limits are 256 and 60,000", () => {
  assert.equal(TITLE_MAX, 256);
  assert.equal(BODY_MAX, 60_000);
});

test("AC3 title: empty and whitespace-only say Enter a title; 256 ok; 257 names the limit", () => {
  assert.match(String(titleProblem("")), /Enter a title/);
  assert.match(String(titleProblem("   \t ")), /Enter a title/);
  assert.equal(titleProblem("a".repeat(256)), null);
  assert.match(String(titleProblem("a".repeat(257))), /256/);
  assert.equal(titleProblem("  padded  "), null);
});

test("AC3 title with a control character is a problem", () => {
  assert.notEqual(titleProblem("a\nb"), null);
  assert.notEqual(titleProblem("a\u0000b"), null);
});

test("AC3 description: empty ok; 60,000 ok; 60,001 names the limit; NUL is a problem", () => {
  assert.equal(bodyProblem(""), null);
  assert.equal(bodyProblem("x".repeat(60_000)), null);
  assert.match(String(bodyProblem("x".repeat(60_001))), /60,000/);
  assert.notEqual(bodyProblem("a\u0000b"), null);
  assert.equal(bodyProblem("line1\nline2\r\n- [ ] item"), null);
});

test("AC5 forbidden labels are exactly needs:decision and owner-approved", () => {
  assert.deepEqual([...FORBIDDEN_LABELS].sort(), ["needs:decision", "owner-approved"]);
});

test("AC14 the allowlist has exactly six mutations (#43 added two, #64 two, #66 one)", () => {
  assert.deepEqual(Object.keys(MUTATIONS).sort(), [
    "ADD_COMMENT",
    "ADD_PROJECT_ITEM",
    "ADD_SUB_ISSUE",
    "CREATE_ISSUE",
    "REMOVE_LABELS",
    "SET_FIELD_OPTION",
  ]);
  assert.match(MUTATIONS.CREATE_ISSUE, /^\s*mutation/);
  assert.match(MUTATIONS.CREATE_ISSUE, /createIssue/);
  assert.doesNotMatch(MUTATIONS.CREATE_ISSUE, /closeIssue|deleteIssue|updateIssue|createLabel/);
});

test("AC14 ghMutate refuses a string that is not on the list and calls no gh", async () => {
  const gh = scriptedGh(() => done("{}"));
  let kind = "threw";
  try {
    kind = (
      await ghMutate(gh, 'mutation { deleteRepository(input: {repositoryId: "x"}) { clientMutationId } }' as never, {})
    ).kind;
  } catch {
    // refusing by throwing is fine too
  }
  assert.notEqual(kind, "ok");
  assert.equal(gh.log.length, 0);
});

test("AC5 AC12 ghMutate sends fixed args and JSON on stdin; text never reaches argv", async () => {
  const gh = scriptedGh(() => done(JSON.stringify({ data: { createIssue: { issue: { number: 9 } } } })));
  const nasty = "`$(whoami)` ; & | \" ' \\ %PATH% @user @file **md**";
  const r = await ghMutate(gh, MUTATIONS.CREATE_ISSUE, { title: nasty, body: nasty });
  assert.equal(r.kind, "ok");
  assert.equal(gh.log.length, 1);
  assert.deepEqual(gh.log[0]?.args, ["api", "graphql", "--input", "-"]);
  const sent = JSON.parse(String(gh.log[0]?.input));
  assert.equal(sent.query, MUTATIONS.CREATE_ISSUE);
  assert.equal(sent.variables.title, nasty);
  assert.equal(sent.variables.body, nasty);
});

test("AC6 ghMutate: timeout and unreadable output are unknown; a definite error is failed", async () => {
  const t = await ghMutate(
    scriptedGh(() => ({ kind: "timeout" })),
    MUTATIONS.CREATE_ISSUE,
    {},
  );
  assert.equal(t.kind, "unknown");
  const junk = await ghMutate(
    scriptedGh(() => done("<html>")),
    MUTATIONS.CREATE_ISSUE,
    {},
  );
  assert.equal(junk.kind, "unknown");
  const noNumber = await ghMutate(
    scriptedGh(() => done(JSON.stringify({ data: { createIssue: { issue: { number: 0 } } } }))),
    MUTATIONS.CREATE_ISSUE,
    {},
  );
  assert.equal(noNumber.kind, "unknown");
  const missing = await ghMutate(
    scriptedGh(() => ({ kind: "missing" })),
    MUTATIONS.CREATE_ISSUE,
    {},
  );
  assert.equal(missing.kind, "failed");
  const gqlErr = await ghMutate(
    scriptedGh(() => done(JSON.stringify({ errors: [{ type: "VALIDATION", message: "x" }] }), "", 1)),
    MUTATIONS.CREATE_ISSUE,
    {},
  );
  assert.equal(gqlErr.kind, "failed");
});

test("AC7 write log: creates the folder, appends one JSON line per entry, never throws", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hq-wlog-"));
  const file = path.join(dir, "nested", "github-writes.jsonl");
  const log = createWriteLog(file);
  assert.equal(await log.append({ a: 1 } as never), true);
  assert.equal(await log.append({ b: 2 } as never), true);
  const lines = fs.readFileSync(file, "utf8").trimEnd().split("\n");
  assert.deepEqual(
    lines.map((l) => JSON.parse(l)),
    [{ a: 1 }, { b: 2 }],
  );
});

test("AC7 write log returns false when the file cannot be written", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hq-wlog-"));
  const blocker = path.join(dir, "file");
  fs.writeFileSync(blocker, "x");
  const log = createWriteLog(path.join(blocker, "sub", "log.jsonl")); // parent is a file
  assert.equal(await log.append({ a: 1 } as never), false);
});

test("AC6 ghMutate: errors without a type or with an unknown type are unknown; errors plus a valid number are ok", async () => {
  const untyped = scriptedGh(() => done(JSON.stringify({ errors: [{ message: "Something went wrong" }] }), "", 1));
  assert.equal((await ghMutate(untyped, MUTATIONS.CREATE_ISSUE, {})).kind, "unknown");
  const odd = scriptedGh(() => done(JSON.stringify({ errors: [{ type: "INTERNAL", message: "x" }] }), "", 1));
  assert.equal((await ghMutate(odd, MUTATIONS.CREATE_ISSUE, {})).kind, "unknown");
  const both = scriptedGh(() =>
    done(JSON.stringify({ data: { createIssue: { issue: { number: 5 } } }, errors: [{ message: "x" }] }), "", 1),
  );
  assert.equal((await ghMutate(both, MUTATIONS.CREATE_ISSUE, {})).kind, "ok");
});
