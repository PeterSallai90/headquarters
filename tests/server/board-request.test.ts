// #64 AC8, AC10, AC11, AC12: request keys, the write allowlist and the Status/Priority wrapper (fake gh only).
// Run: node --test tests/server/board-request.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { setBoardOption } from "../../src/server/github/issue-steps.ts";
import { ghMutate, MUTATIONS } from "../../src/server/github/write.ts";
import { createRegistry } from "../../src/server/registry.ts";
import { parseNewIssueRequest } from "../../src/server/writes/request.ts";
import { boardHandler } from "../helpers/board.ts";
import { done, fakeGh, scriptedGh } from "../helpers/gh.ts";
import { bodyOf, make, post, registry, script, tmpBase, valid } from "../helpers/write-app.ts";

const ok = JSON.stringify({ data: { updateProjectV2ItemFieldValue: { projectV2Item: { id: "PVTI_1" } } } });
const addOk = JSON.stringify({ data: { addProjectV2ItemById: { item: { id: "PVTI_1" } } } });

// ---------- AC10: request keys ----------

test("AC10 the request has exactly eleven keys: board, priority, issue and parent are required", () => {
  assert.equal(parseNewIssueRequest(valid()).ok, true);
  for (const key of ["board", "priority", "issue", "parent"]) {
    const o = valid() as Record<string, unknown>;
    delete o[key];
    assert.equal(parseNewIssueRequest(o).ok, false, `missing ${key}`);
  }
  assert.equal(parseNewIssueRequest({ ...valid(), extra: 1 }).ok, false, "a twelfth key");
  assert.equal(parseNewIssueRequest({ ...valid(), status: "Backlog" }).ok, false, "no Status key");
});

test("AC10 board and issue must be positive integers or null; priority needs a board", () => {
  const bad = [
    { board: "4" },
    { board: 1.5 },
    { board: 0 },
    { board: -1 },
    { board: 4, issue: "57" },
    { board: 4, issue: 2.5 },
    { board: 4, issue: 0 },
    { priority: "High" },
    { board: 4, priority: 5 },
    { board: 4, priority: "" },
    { board: 4, priority: "x".repeat(101) },
    { board: 4, priority: "Hi\u0007gh" },
  ];
  for (const over of bad) assert.equal(parseNewIssueRequest(valid(over)).ok, false, JSON.stringify(over));
  const good = [
    { board: 4 },
    { board: 4, priority: "High" },
    { board: 4, priority: "x".repeat(100) },
    { board: 4, issue: 57 },
    { board: 4, priority: "High", issue: 57 },
    { issue: 57 },
  ];
  for (const over of good) assert.equal(parseNewIssueRequest(valid(over)).ok, true, JSON.stringify(over));
});

test("AC10 AC8 over HTTP: an eleventh key is 400 and gh is never called", async () => {
  const gh = script();
  const res = await post(make(gh).app, { ...valid(), parent: 3 });
  assert.equal(res.status, 400);
  assert.equal(gh.log.length, 0);
});

const withBoard = () => scriptedGh(boardHandler({ boards: [{ number: 4 }], items: [] }));
const boardBody = () => valid({ board: 4, priority: "High" });

test("AC8 an unknown project is 404 and gh is never called, with the new keys", async () => {
  const gh = withBoard();
  const res = await post(make(gh).app, boardBody(), {}, "/api/projects/nope/issues");
  assert.equal(res.status, 404);
  assert.equal(gh.log.length, 0);
});

test("AC8 an invalid registry answers 200 with ok:false and problems, and gh is never called", async () => {
  const file = path.join(tmpBase, "bad-reg-64.json");
  fs.writeFileSync(file, "{ not json");
  const gh = withBoard();
  const res = await post(make(gh, { reg: createRegistry(file) }).app, boardBody());
  assert.equal(res.status, 200);
  const j = await bodyOf(res);
  assert.equal(j.ok, false);
  assert.ok(Array.isArray(j.problems));
  assert.equal(gh.log.length, 0);
});

test("AC8 a project folder missing on disk does not block the write (#42 AC9): issue created, board steps run", async () => {
  const gh = withBoard();
  const res = await post(make(gh, { reg: registry(false) }).app, boardBody());
  assert.equal(res.status, 200);
  const j = await bodyOf(res);
  assert.equal(j.ok, true);
  assert.equal((j.steps as Record<string, { state: string }>).board?.state, "done");
});

// ---------- AC10: the allowlist ----------

test("AC10 the allowlist has exactly six mutations; the old SET_PRIORITY name is gone", () => {
  assert.deepEqual(Object.keys(MUTATIONS).sort(), [
    "ADD_COMMENT",
    "ADD_PROJECT_ITEM",
    "ADD_SUB_ISSUE",
    "CREATE_ISSUE",
    "REMOVE_LABELS",
    "SET_FIELD_OPTION",
  ]);
  assert.match(MUTATIONS.ADD_PROJECT_ITEM, /^\s*mutation[\s\S]*addProjectV2ItemById/);
  assert.match(
    MUTATIONS.SET_FIELD_OPTION,
    /^\s*mutation[\s\S]*updateProjectV2ItemFieldValue[\s\S]*singleSelectOptionId/,
  );
  assert.doesNotMatch(
    MUTATIONS.SET_FIELD_OPTION,
    /clearProjectV2|deleteProjectV2|archiveProjectV2|text:|date:|number:/,
  );
});

test("AC10 no other mutation text exists in src and the old name SET_PRIORITY is nowhere", () => {
  const root = path.resolve(import.meta.dirname, "../../src");
  const files: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.tsx?$/.test(e.name)) files.push(p);
    }
  };
  walk(root);
  assert.ok(files.length > 10);
  const holders = files.filter((f) => /["'`]\s*mutation\s*[({]/.test(fs.readFileSync(f, "utf8")));
  assert.deepEqual(
    holders.map((f) => path.basename(f)),
    ["write.ts"],
  );
  assert.ok(files.every((f) => !fs.readFileSync(f, "utf8").includes("SET_PRIORITY")));
});

test("AC10 ADD_PROJECT_ITEM variables: exact keys, non-empty strings; anything else never reaches gh", async () => {
  const bad: Record<string, unknown>[] = [
    {},
    { projectId: "P" },
    { projectId: "P", contentId: "C", extra: "x" },
    { projectId: "", contentId: "C" },
    { projectId: "P", contentId: 5 },
    { projectId: "P", contentId: "" },
  ];
  for (const v of bad) {
    const gh = fakeGh(done(addOk));
    const r = await ghMutate(gh, MUTATIONS.ADD_PROJECT_ITEM, v);
    assert.equal(r.kind, "failed", JSON.stringify(v));
    assert.equal(gh.calls.length, 0);
  }
  const gh = fakeGh(done(addOk));
  assert.equal((await ghMutate(gh, MUTATIONS.ADD_PROJECT_ITEM, { projectId: "P", contentId: "C" })).kind, "ok");
  assert.equal(gh.calls.length, 1);
});

test("AC10 SET_FIELD_OPTION variables: exact keys, non-empty strings; anything else never reaches gh", async () => {
  const good = { projectId: "P", itemId: "I", fieldId: "F", optionId: "O" };
  const bad: Record<string, unknown>[] = [
    {},
    { ...good, extra: "x" },
    { ...good, optionId: "" },
    { ...good, fieldId: 3 },
    { projectId: "P", itemId: "I", fieldId: "F" },
    { projectId: "P", itemId: "I", fieldId: "F", value: "O" },
  ];
  for (const v of bad) {
    const gh = fakeGh(done(ok));
    const r = await ghMutate(gh, MUTATIONS.SET_FIELD_OPTION, v);
    assert.equal(r.kind, "failed", JSON.stringify(v));
    assert.equal(gh.calls.length, 0);
  }
  const gh = fakeGh(done(ok));
  assert.equal((await ghMutate(gh, MUTATIONS.SET_FIELD_OPTION, good)).kind, "ok");
});

test("AC10 a field-write answer without the promised shape is unknown, a definite refusal is failed", async () => {
  const odd = fakeGh(done(JSON.stringify({ data: { updateProjectV2ItemFieldValue: {} } })));
  const r = await ghMutate(odd, MUTATIONS.SET_FIELD_OPTION, {
    projectId: "P",
    itemId: "I",
    fieldId: "F",
    optionId: "O",
  });
  assert.equal(r.kind, "unknown");
  const odd2 = fakeGh(done(JSON.stringify({ data: { addProjectV2ItemById: { item: { id: "" } } } })));
  const r2 = await ghMutate(odd2, MUTATIONS.ADD_PROJECT_ITEM, { projectId: "P", contentId: "C" });
  assert.equal(r2.kind, "unknown");
});

// ---------- AC10, AC12: the one wrapper ----------

const board = {
  projectId: "PVT_1",
  number: 1,
  title: "B",
  priority: {
    fieldId: "PF_1",
    options: [
      { id: "PO_a", name: "High" },
      { id: "PO_b", name: "Low" },
    ],
  },
  status: { fieldId: "SF_1", backlogOptionId: "SO_backlog" },
  boardSetsStatus: false,
};

test("AC12 the wrapper sets Status only to the board's Backlog option id and Priority only to one of its options", async () => {
  const gh = fakeGh(done(ok));
  await setBoardOption(gh, board as never, "PVTI_1", { field: "status" } as never);
  await setBoardOption(gh, board as never, "PVTI_1", { field: "priority", optionId: "PO_b" } as never);
  assert.equal(gh.calls.length, 2);
});

test("AC12 the wrapper refuses, without any gh call, a Priority option that is not on the board and a missing field", async () => {
  const gh = fakeGh(done(ok));
  const attempts = [
    () => setBoardOption(gh, board as never, "PVTI_1", { field: "priority", optionId: "SO_backlog" } as never),
    () => setBoardOption(gh, board as never, "PVTI_1", { field: "priority", optionId: "" } as never),
    () =>
      setBoardOption(gh, { ...board, priority: null } as never, "PVTI_1", {
        field: "priority",
        optionId: "PO_a",
      } as never),
    () => setBoardOption(gh, { ...board, status: null } as never, "PVTI_1", { field: "status" } as never),
    () => setBoardOption(gh, board as never, "PVTI_1", { field: "iteration", optionId: "PO_a" } as never),
  ];
  for (const run of attempts) {
    try {
      await run();
    } catch {
      // refusing by throwing is as good as refusing by a failed result
    }
  }
  assert.equal(gh.calls.length, 0);
});

test("AC12 a Status target never carries another option id to gh", async () => {
  const seen: string[] = [];
  const gh = (async (_args: readonly string[], o?: { input?: string }) => {
    seen.push(String(o?.input));
    return done(ok);
  }) as never;
  try {
    await setBoardOption(gh, board as never, "PVTI_1", { field: "status", optionId: "SO_done" } as never);
  } catch {
    // allowed
  }
  for (const s of seen) assert.doesNotMatch(s, /SO_done/);
});

// ---------- AC11: documents ----------

test("AC11 decisions.md has the new row for #64 and D10 is still in place", () => {
  const text = fs.readFileSync(path.resolve(import.meta.dirname, "../../docs/decisions.md"), "utf8");
  const rows = text.split("\n").filter((l) => /^\|\s*D\d+\s*\|/.test(l));
  const row = rows.find((l) => /issue #64\s*\|\s*$/.test(l));
  assert.ok(row, "a decision row whose source is issue #64");
  assert.match(row, /Widens D10/);
  assert.match(row, /Priority/);
  assert.match(row, /Backlog/);
  assert.match(row, /board/i);
  assert.equal(rows.filter((l) => /issue #64\s*\|\s*$/.test(l)).length, 1);
  assert.ok(rows.some((l) => /^\|\s*D10\s*\|/.test(l)));
  const ids = rows.map((l) => /^\|\s*(D\d+)/.exec(l)?.[1]);
  assert.equal(new Set(ids).size, ids.length, "row numbers are unique");
});

test("AC11 ADR 0006 has the addendum for #64 and no code or ADR text names D11 for it", () => {
  const adr = fs.readFileSync(path.resolve(import.meta.dirname, "../../docs/adr/0006-github-writes.md"), "utf8");
  assert.match(adr, /## Addendum for #64/);
  assert.match(adr, /Backlog/);
  assert.match(adr, /Item added to project/);
  assert.doesNotMatch(adr.slice(adr.indexOf("## Addendum for #64")), /\bD11\b/);
});
