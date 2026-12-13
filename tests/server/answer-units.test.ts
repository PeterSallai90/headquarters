// #43 AC2, AC5, AC6, AC12: shared answer rules, request parser, write allowlist. Run: node --test tests/server/answer-units.test.ts
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { addedCommentUrl, ghMutate, MUTATIONS } from "../../src/server/github/write.ts";
import { parseAnswerRequest } from "../../src/server/writes/request.ts";
import { ANSWER_MAX, answerProblem } from "../../src/shared/issue-rules.ts";
import { addedJson, removedJson } from "../helpers/answer.ts";
import { done, scriptedGh } from "../helpers/gh.ts";

test("AC2 the limit is 60,000", () => assert.equal(ANSWER_MAX, 60_000));
test("AC2 empty and whitespace-only say Enter an answer", () => {
  for (const t of ["", "   ", "\n\n\t \r\n"]) assert.match(String(answerProblem(t)), /Enter an answer/);
});
test("AC2 60,000 is accepted, 60,001 names the limit, NUL is refused", () => {
  assert.equal(answerProblem("x".repeat(60_000)), null);
  assert.match(String(answerProblem("x".repeat(60_001))), /60,000/);
  assert.notEqual(answerProblem("a\u0000b"), null);
  assert.equal(answerProblem("  padded  "), null);
});

const id = () => randomUUID();
test("AC5 parseAnswerRequest accepts exactly confirmationId, step and text", () => {
  for (const step of ["answer", "label"]) {
    const r = parseAnswerRequest({ confirmationId: id(), step, text: "Option B" }) as Record<string, unknown>;
    assert.equal(r.ok, true);
  }
});
test("AC6 parseAnswerRequest refuses extra keys, bad step, bad id and bad text", () => {
  const good = { confirmationId: id(), step: "answer", text: "Option B" };
  const bad: unknown[] = [
    null,
    [],
    "x",
    { ...good, label: "type:bug" },
    { ...good, labels: ["owner-approved"] },
    { ...good, labelIds: ["x"] },
    { ...good, action: "close" },
    { ...good, state: "CLOSED" },
    { ...good, step: "close" },
    { ...good, step: undefined },
    { ...good, confirmationId: "not-a-uuid" },
    { ...good, text: 5 },
    { ...good, text: "   " },
    { ...good, text: "x".repeat(60_001) },
    { confirmationId: good.confirmationId, step: "answer" },
  ];
  for (const b of bad) {
    const r = parseAnswerRequest(b) as { ok: boolean; message?: string };
    assert.equal(r.ok, false, JSON.stringify(b)?.slice(0, 80));
  }
});
test("AC6 the parse message never echoes input", () => {
  const r = parseAnswerRequest({ confirmationId: id(), step: "answer", text: "ok", label: "ECHO-SENTINEL" }) as {
    message?: string;
  };
  assert.doesNotMatch(JSON.stringify(r), /ECHO-SENTINEL/);
});

test("AC6 the allowlist holds addComment and removeLabelsFromLabelable (#64 added two board writes, #66 the sub-issue link, six in all)", () => {
  assert.deepEqual(Object.keys(MUTATIONS).sort(), [
    "ADD_COMMENT",
    "ADD_PROJECT_ITEM",
    "ADD_SUB_ISSUE",
    "CREATE_ISSUE",
    "REMOVE_LABELS",
    "SET_FIELD_OPTION",
  ]);
  assert.match(MUTATIONS.ADD_COMMENT, /^\s*mutation/);
  assert.match(MUTATIONS.ADD_COMMENT, /addComment/);
  assert.match(MUTATIONS.REMOVE_LABELS, /removeLabelsFromLabelable/);
  for (const m of [MUTATIONS.ADD_COMMENT, MUTATIONS.REMOVE_LABELS])
    assert.doesNotMatch(m, /closeIssue|deleteIssueComment|updateIssueComment|addLabelsToLabelable|updateIssue\b/);
});

test("AC6 REMOVE_LABELS with two label ids, a non-array or a wrong key makes no gh call", async () => {
  const bad: Record<string, unknown>[] = [
    { labelableId: "I", labelIds: ["a", "b"] },
    { labelableId: "I", labelIds: [] },
    { labelableId: "I", labelIds: "a" },
    { labelableId: "I", labelIds: [5] },
    { labelableId: "I", labelIds: ["a"], extra: 1 },
    { labelableId: "I" },
  ];
  for (const v of bad) {
    const gh = scriptedGh(() => done(removedJson()));
    const r = await ghMutate(gh, MUTATIONS.REMOVE_LABELS, v);
    assert.equal(r.kind, "failed", JSON.stringify(v));
    assert.equal(gh.log.length, 0);
  }
});
test("AC6 ADD_COMMENT with a wrong variable key makes no gh call", async () => {
  for (const v of [{ subjectId: "I" }, { subjectId: "I", body: "x", labelIds: ["a"] }, { id: "I", body: "x" }]) {
    const gh = scriptedGh(() => done(addedJson()));
    assert.equal((await ghMutate(gh, MUTATIONS.ADD_COMMENT, v)).kind, "failed");
    assert.equal(gh.log.length, 0);
  }
});

test("AC5 AC12 addComment sends fixed args and the text unchanged on stdin", async () => {
  const text = `@user \`$(rm -rf /)\` "; && | %PATH%\r\n**md** [x](y)\n${"line\n".repeat(5000)}`;
  const gh = scriptedGh(() => done(addedJson()));
  const r = await ghMutate(gh, MUTATIONS.ADD_COMMENT, { subjectId: "I_1", body: text });
  assert.equal(r.kind, "ok");
  assert.deepEqual(gh.log[0]?.args, ["api", "graphql", "--input", "-"]);
  const sent = JSON.parse(String(gh.log[0]?.input));
  assert.equal(sent.variables.body, text);
  assert.equal(sent.variables.subjectId, "I_1");
  assert.equal(
    addedCommentUrl((r as { data: unknown }).data),
    "https://github.com/example-owner/example-repo/issues/12#issuecomment-777",
  );
});
test("AC5 an addComment answer without a url is unknown, a removeLabels answer without the object is unknown", async () => {
  const a = await ghMutate(
    scriptedGh(() => done(JSON.stringify({ data: { addComment: null } }))),
    MUTATIONS.ADD_COMMENT,
    {
      subjectId: "I",
      body: "x",
    },
  );
  assert.equal(a.kind, "unknown");
  const r = await ghMutate(
    scriptedGh(() => done(JSON.stringify({ data: { removeLabelsFromLabelable: null } }))),
    MUTATIONS.REMOVE_LABELS,
    { labelableId: "I", labelIds: ["L"] },
  );
  assert.equal(r.kind, "unknown");
});
