// #64 AC4, AC5, AC6, AC10, AC12: the board, Status and Priority steps after the issue exists (fake gh only).
// Run: node --test tests/server/board-steps.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type BoardWorld,
  boardHandler,
  kindOf,
  priorityFieldOf,
  priorityOptionOf,
  projectIdOf,
  statusFieldOf,
  statusOptionOf,
} from "../helpers/board.ts";
import { done, type GhCall, isMutation, scriptedGh } from "../helpers/gh.ts";
import { bodyOf, deferred, gqlErr, make, post, stdinOf, tick, valid } from "../helpers/write-app.ts";

const world = (over: Partial<BoardWorld> = {}): BoardWorld => ({ boards: [{ number: 4 }], items: [], ...over });
function setup(w: BoardWorld) {
  const gh = scriptedGh(boardHandler(w));
  return { gh, w, ...make(gh) };
}
const req = (over: Record<string, unknown> = {}) => valid({ board: 4, ...over });
const kinds = (gh: { log: GhCall[] }) => gh.log.filter(isMutation).map(kindOf);
const steps = (j: Record<string, unknown>) => j.steps as Record<string, { state: string; code?: string }>;
const state = (j: Record<string, unknown>, step: string) => steps(j)[step]?.state;
const fieldCalls = (gh: { log: GhCall[] }) => gh.log.filter((c) => isMutation(c) && kindOf(c) === "field");

// ---------- AC4, AC12: the happy paths ----------

test("AC4 AC12 the item is not on the board: one add, then Status Backlog, ids from the fresh read", async () => {
  const { gh, app } = setup(world());
  const res = await post(app, req());
  assert.equal(res.status, 200);
  const j = await bodyOf(res);
  assert.equal(j.ok, true);
  assert.equal(j.number, 57);
  assert.deepEqual(kinds(gh), ["create", "add", "field"]);
  const add = stdinOf(gh.mutations.find((c) => kindOf(c) === "add")).variables;
  assert.deepEqual(add, { projectId: projectIdOf(4), contentId: "I_57" });
  const f = stdinOf(fieldCalls(gh)[0]).variables;
  assert.deepEqual(f, {
    projectId: projectIdOf(4),
    itemId: "PVTI_new",
    fieldId: statusFieldOf(4),
    optionId: statusOptionOf(4, "Backlog"),
  });
  assert.equal(state(j, "board"), "done");
  assert.equal(state(j, "status"), "done");
  assert.equal(state(j, "priority"), "skipped");
});

test("AC1 AC5 priority chosen: board, then Status, then Priority with the option id of the chosen name", async () => {
  const { gh, app } = setup(world());
  const j = await bodyOf(await post(app, req({ priority: "High" })));
  assert.deepEqual(kinds(gh), ["create", "add", "field", "field"]);
  const [first, second] = fieldCalls(gh).map((c) => stdinOf(c).variables);
  assert.equal(first?.fieldId, statusFieldOf(4));
  assert.deepEqual(second, {
    projectId: projectIdOf(4),
    itemId: "PVTI_new",
    fieldId: priorityFieldOf(4),
    optionId: priorityOptionOf(4, "High"),
  });
  assert.equal(state(j, "priority"), "done");
  // The name from the browser is never sent as such.
  assert.doesNotMatch(JSON.stringify(gh.mutations.map((c) => c.input)), /"High"/);
});

test("AC1 empty priority: no priority is set", async () => {
  const { gh, app } = setup(world());
  const j = await bodyOf(await post(app, req({ priority: null })));
  assert.equal(state(j, "priority"), "skipped");
  assert.ok(fieldCalls(gh).every((c) => stdinOf(c).variables.fieldId === statusFieldOf(4)));
});

test("AC4 auto-add: the board already holds the item, so no add, no error and no Status write", async () => {
  const { gh, app } = setup(world({ items: [{ id: "PVTI_auto", project: { id: projectIdOf(4) } }] }));
  const res = await post(app, req({ priority: "Low" }));
  assert.equal(res.status, 200);
  const j = await bodyOf(res);
  assert.equal(j.ok, true);
  assert.equal(state(j, "board"), "already");
  assert.equal(state(j, "status"), "skipped");
  assert.ok(!kinds(gh).includes("add"));
  // The existing item's id is used for Priority.
  const prio = fieldCalls(gh).map((c) => stdinOf(c).variables);
  assert.equal(prio.length, 1);
  assert.equal(prio[0]?.itemId, "PVTI_auto");
  assert.equal(prio[0]?.fieldId, priorityFieldOf(4));
  assert.equal(state(j, "priority"), "done");
});

test("AC4 the add answers an error but the re-read shows the item (auto-add race): no failure shown", async () => {
  const w = world();
  w.add = () => {
    w.items.push({ id: "PVTI_race", project: { id: projectIdOf(4) } });
    return gqlErr("VALIDATION");
  };
  const { gh, app } = setup(w);
  const res = await post(app, req());
  assert.equal(res.status, 200);
  const j = await bodyOf(res);
  assert.equal(j.ok, true);
  assert.equal(state(j, "board"), "already");
  assert.equal(state(j, "status"), "skipped");
  assert.equal(gh.mutations.filter((c) => kindOf(c) === "add").length, 1);
  assert.doesNotMatch(JSON.stringify(j), /failed/);
});

test("AC4 an unclear add (timeout) with the item on the re-read is no failure", async () => {
  const w = world();
  w.add = () => {
    w.items.push({ id: "PVTI_race", project: { id: projectIdOf(4) } });
    return { kind: "timeout" };
  };
  const { app } = setup(w);
  const j = await bodyOf(await post(app, req()));
  assert.equal(j.ok, true);
  assert.notEqual(state(j, "board"), "failed");
});

test("AC4 the board is added once only, also when the owner sends the same confirmation twice", async () => {
  const { gh, app } = setup(world());
  const body = req({ priority: "High" });
  await post(app, body);
  const again = await post(app, body);
  assert.equal(again.status, 200);
  assert.equal(gh.mutations.filter((c) => kindOf(c) === "add").length, 1);
  assert.equal(gh.mutations.filter((c) => kindOf(c) === "create").length, 1);
});

// ---------- AC12: Status skipped ----------

const statusSkipped: [string, Partial<BoardWorld>][] = [
  ["no Status field", { boards: [{ number: 4, status: null }] }],
  ["Status field without Backlog", { boards: [{ number: 4, status: ["Todo", "Done"] }] }],
  ["backlog in lower case does not match", { boards: [{ number: 4, status: ["backlog", "Done"] }] }],
  ["the board's Item added to project workflow is on", { boards: [{ number: 4, setsStatus: true }] }],
];
for (const [name, over] of statusSkipped) {
  test(`AC12 Status skipped, no write: ${name}; issue created and added`, async () => {
    const { gh, app } = setup(world(over));
    const res = await post(app, req());
    assert.equal(res.status, 200);
    const j = await bodyOf(res);
    assert.equal(j.ok, true);
    assert.equal(state(j, "board"), "done");
    assert.equal(state(j, "status"), "skipped");
    assert.deepEqual(kinds(gh), ["create", "add"]);
  });
}

test("AC12 Priority still works when Status is skipped", async () => {
  const { gh, app } = setup(world({ boards: [{ number: 4, status: null }] }));
  const j = await bodyOf(await post(app, req({ priority: "Medium" })));
  assert.equal(state(j, "priority"), "done");
  assert.deepEqual(kinds(gh), ["create", "add", "field"]);
  assert.equal(stdinOf(fieldCalls(gh)[0]).variables.fieldId, priorityFieldOf(4));
});

test("AC3 board without a Priority field: the issue is created and added, priority skipped", async () => {
  for (const priority of [null, "other"] as const) {
    const { gh, app } = setup(world({ boards: [{ number: 4, priority }] }));
    const j = await bodyOf(await post(app, req()));
    assert.equal(j.ok, true);
    assert.equal(state(j, "board"), "done");
    assert.equal(state(j, "priority"), "skipped");
    assert.ok(fieldCalls(gh).every((c) => stdinOf(c).variables.fieldId === statusFieldOf(4)));
  }
});

test("AC2 no board chosen (none linked or could not load): only the issue is created", async () => {
  const { gh, app } = setup(world({ boards: [] }));
  const j = await bodyOf(await post(app, valid()));
  assert.equal(j.ok, true);
  assert.deepEqual(kinds(gh), ["create"]);
  assert.deepEqual(steps(j), {
    board: { state: "skipped" },
    status: { state: "skipped" },
    priority: { state: "skipped" },
    parent: { state: "skipped" },
  });
});

test("AC2 with several boards the chosen number decides which board gets the item", async () => {
  const { gh, app } = setup(world({ boards: [{ number: 4 }, { number: 9 }] }));
  await post(app, req({ board: 9, priority: "Low" }));
  const add = stdinOf(gh.mutations.find((c) => kindOf(c) === "add")).variables;
  assert.equal(add.projectId, projectIdOf(9));
  const ids = fieldCalls(gh).map((c) => stdinOf(c).variables.fieldId);
  assert.deepEqual(ids, [statusFieldOf(9), priorityFieldOf(9)]);
});

// ---------- AC2: choice-gone, nothing written ----------

test("AC2 a board number that is not linked (or closed) is choice-gone and nothing is written", async () => {
  for (const [boards, board] of [
    [[{ number: 4 }], 99],
    [[{ number: 4, closed: true }], 4],
  ] as const) {
    const { gh, app } = setup(world({ boards: boards as never }));
    const res = await post(app, req({ board }));
    assert.equal(res.status, 409);
    assert.equal((await bodyOf(res)).code, "choice-gone");
    assert.equal(gh.mutations.length, 0);
  }
});

test("AC1 a priority that is not an option of the board, or a board without Priority field, is choice-gone", async () => {
  const a = setup(world());
  const r1 = await post(a.app, req({ priority: "Urgent" }));
  assert.equal(r1.status, 409);
  assert.equal((await bodyOf(r1)).code, "choice-gone");
  assert.equal(a.gh.mutations.length, 0);
  const b = setup(world({ boards: [{ number: 4, priority: null }] }));
  const r2 = await post(b.app, req({ priority: "High" }));
  assert.equal(r2.status, 409);
  assert.equal((await bodyOf(r2)).code, "choice-gone");
  assert.equal(b.gh.mutations.length, 0);
});

test("AC7 the boards read fails although the owner chose a board: that failure, nothing written", async () => {
  const { gh, app } = setup(world({ boardsRead: () => ({ kind: "timeout" }) }));
  const res = await post(app, req());
  assert.notEqual(res.status, 200);
  assert.equal((await bodyOf(res)).ok, false);
  assert.equal(gh.mutations.length, 0);
});

// ---------- AC6: partial failure and retry ----------

test("AC6 board add fails: ok answer with the issue, board failed, Status and Priority not tried", async () => {
  const { gh, app } = setup(world({ add: () => gqlErr("FORBIDDEN") }));
  const res = await post(app, req({ priority: "High" }));
  assert.equal(res.status, 200);
  const j = await bodyOf(res);
  assert.equal(j.ok, true);
  assert.equal(j.number, 57);
  assert.match(String(j.url), /\/issues\/57$/);
  assert.equal(state(j, "board"), "failed");
  assert.equal(state(j, "status"), "not-tried");
  assert.equal(state(j, "priority"), "not-tried");
  assert.equal(typeof steps(j).board?.code, "string");
  assert.ok(String((steps(j).board as { message?: string }).message).length > 0);
  assert.equal(fieldCalls(gh).length, 0);
  assert.doesNotMatch(JSON.stringify(j), /SENTINEL|ghp_|PVT_/);
});

test("AC6 retry after a failed board step: no second issue, no look-up, then add, Status, Priority", async () => {
  const w = world({ add: () => gqlErr("FORBIDDEN") });
  const { gh, app } = setup(w);
  const body = req({ priority: "High" });
  await post(app, body);
  w.add = undefined;
  const before = gh.log.length;
  const res = await post(app, body);
  assert.equal(res.status, 200);
  const j = await bodyOf(res);
  assert.equal(j.number, 57);
  const after = gh.log.slice(before);
  assert.ok(!after.some((c) => isMutation(c) && kindOf(c) === "create"));
  assert.ok(!after.some((c) => !isMutation(c) && c.args.join(" ").includes("createdAt")));
  assert.deepEqual(after.filter(isMutation).map(kindOf), ["add", "field", "field"]);
  assert.equal(state(j, "board"), "done");
  assert.equal(state(j, "status"), "done");
  assert.equal(state(j, "priority"), "done");
});

test("AC6 AC12 Status fails, Priority done: retry runs only the Status write", async () => {
  const w = world({ status: () => gqlErr("FORBIDDEN") });
  const { gh, app } = setup(w);
  const body = req({ priority: "High" });
  const first = await bodyOf(await post(app, body));
  assert.equal(first.ok, true);
  assert.equal(state(first, "board"), "done");
  assert.equal(state(first, "status"), "failed");
  assert.equal(state(first, "priority"), "done");
  w.status = undefined;
  const before = gh.log.length;
  const j = await bodyOf(await post(app, body));
  const sent = gh.log.slice(before).filter(isMutation);
  assert.deepEqual(sent.map(kindOf), ["field"]);
  assert.equal(stdinOf(sent[0]).variables.fieldId, statusFieldOf(4));
  assert.equal(state(j, "status"), "done");
  assert.equal(state(j, "priority"), "done");
});

test("AC6 Priority fails: retry sets only Priority and never touches Status or the board", async () => {
  const w = world({ priority: () => gqlErr("FORBIDDEN") });
  const { gh, app } = setup(w);
  const body = req({ priority: "Low" });
  const first = await bodyOf(await post(app, body));
  assert.equal(state(first, "status"), "done");
  assert.equal(state(first, "priority"), "failed");
  w.priority = undefined;
  const before = gh.log.length;
  const j = await bodyOf(await post(app, body));
  const sent = gh.log.slice(before).filter(isMutation);
  assert.deepEqual(sent.map(kindOf), ["field"]);
  assert.equal(stdinOf(sent[0]).variables.fieldId, priorityFieldOf(4));
  assert.equal(state(j, "priority"), "done");
});

test("AC6 a Status that is done is never written again on retry", async () => {
  const w = world({ priority: () => gqlErr("FORBIDDEN") });
  const { gh, app } = setup(w);
  const body = req({ priority: "Low" });
  await post(app, body);
  w.priority = undefined;
  await post(app, body);
  const statusWrites = fieldCalls(gh).filter((c) => stdinOf(c).variables.fieldId === statusFieldOf(4));
  assert.equal(statusWrites.length, 1);
});

test("AC6 AC12 retry where the board added the item meanwhile: board already, Status skipped", async () => {
  const w = world({ add: () => gqlErr("FORBIDDEN") });
  const { gh, app } = setup(w);
  const body = req();
  await post(app, body);
  w.add = undefined;
  w.items.push({ id: "PVTI_auto", project: { id: projectIdOf(4) } });
  const before = gh.log.length;
  const j = await bodyOf(await post(app, body));
  assert.equal(state(j, "board"), "already");
  assert.equal(state(j, "status"), "skipped");
  assert.deepEqual(gh.log.slice(before).filter(isMutation).map(kindOf), []);
});

test("AC6 a step that throws leaves the issue known: ok answer, that step failed, retry works", async () => {
  const w = world({
    status: () => {
      throw new Error("boom");
    },
  });
  const { gh, app } = setup(w);
  const body = req();
  const res = await post(app, body);
  assert.equal(res.status, 200);
  const j = await bodyOf(res);
  assert.equal(j.ok, true);
  assert.equal(state(j, "status"), "failed");
  w.status = undefined;
  const before = gh.log.length;
  const r = await bodyOf(await post(app, body));
  assert.equal(state(r, "status"), "done");
  assert.ok(!gh.log.slice(before).some((c) => isMutation(c) && kindOf(c) === "create"));
});

test("AC6 a restarted server (empty store) with the issue number: verified, no new issue, the steps run", async () => {
  const w = world({ issue: { number: 57 } });
  const { gh, app } = setup(w);
  const res = await post(app, req({ issue: 57, priority: "High" }));
  assert.equal(res.status, 200);
  const j = await bodyOf(res);
  assert.equal(j.number, 57);
  assert.ok(!kinds(gh).includes("create"));
  assert.deepEqual(kinds(gh), ["add", "field", "field"]);
  assert.equal(state(j, "board"), "done");
});

test("AC6 the issue number of a stranger's issue, or one with another title or text, is not-created and nothing is written", async () => {
  for (const issue of [
    { number: 57, author: "someone-else" },
    { number: 57, title: "Another title" },
    { number: 57, body: "Another text" },
  ]) {
    const { gh, app } = setup(world({ issue }));
    const res = await post(app, req({ issue: 57 }));
    assert.equal(res.status, 409);
    assert.equal((await bodyOf(res)).code, "not-created");
    assert.equal(gh.mutations.length, 0);
  }
});

test("AC6 a request with an issue number never creates, even when the id is new and the issue matches", async () => {
  const { gh, app } = setup(world({ issue: { number: 12 } }));
  const j = await bodyOf(await post(app, req({ issue: 12 })));
  assert.equal(j.number, 12);
  assert.ok(!kinds(gh).includes("create"));
});

test("AC6 an issue number that differs from the stored one on a retry is a mismatch", async () => {
  const { app } = setup(world({ add: () => gqlErr("FORBIDDEN") }));
  const body = req();
  await post(app, body);
  const res = await post(app, { ...body, issue: 99 });
  assert.equal(res.status, 409);
  assert.equal((await bodyOf(res)).code, "mismatch");
});

test("AC6 two retries at once: one runs, the other is in-progress", async () => {
  const w = world({ add: () => gqlErr("FORBIDDEN") });
  const { app } = setup(w);
  const body = req();
  await post(app, body);
  const gate = deferred();
  w.add = () => gate.promise;
  const first = post(app, body);
  await tick();
  const second = await post(app, body);
  assert.equal(second.status, 409);
  assert.equal((await bodyOf(second)).code, "in-progress");
  gate.release(done(JSON.stringify({ data: { addProjectV2ItemById: { item: { id: "PVTI_new" } } } })));
  assert.equal((await first).status, 200);
});

test("AC6 a Priority that is not on this confirmation's stored plan cannot change on retry (same id, other priority)", async () => {
  const { app } = setup(world({ add: () => gqlErr("FORBIDDEN") }));
  const body = req({ priority: "High" });
  await post(app, body);
  const res = await post(app, { ...body, priority: "Low" });
  assert.equal(res.status, 409);
  assert.equal((await bodyOf(res)).code, "mismatch");
});

// ---------- AC5: write log ----------

test("AC5 the log has a start and an end line with the steps, and no id, text or gh output", async () => {
  const { gh, app, log } = setup({ ...world(), items: [] });
  await post(app, req({ priority: "High" }));
  assert.equal(gh.mutations.length, 4);
  const [start, end] = log.entries;
  assert.equal(log.entries.length, 2);
  assert.equal(start?.phase, "start");
  assert.equal(start?.board, 4);
  assert.equal(start?.priority, "High");
  assert.equal(start?.status, "backlog");
  assert.equal(end?.phase, "end");
  assert.equal(end?.boardStep, "done");
  assert.equal(end?.statusStep, "done");
  assert.equal(end?.priorityStep, "done");
  assert.doesNotMatch(JSON.stringify(log.entries), /PVT|PVTI|PF_|SF_|PO_|SO_|I_57|Steps\.\.\./);
});

test("AC5 the log records skipped, already and failed steps", async () => {
  const a = setup(world({ items: [{ id: "PVTI_auto", project: { id: projectIdOf(4) } }] }));
  await post(a.app, req());
  const endA = a.log.entries.at(-1);
  assert.equal(endA?.boardStep, "already");
  assert.equal(endA?.statusStep, "skipped");
  assert.equal(endA?.priorityStep, "skipped");
  const b = setup(world({ add: () => gqlErr("FORBIDDEN") }));
  await post(b.app, req({ priority: "High" }));
  const endB = b.log.entries.at(-1);
  assert.match(String(endB?.boardStep), /^failed:/);
  assert.equal(endB?.statusStep, "not-tried");
  assert.equal(endB?.priorityStep, "not-tried");
  const c = setup(world({ boards: [] }));
  await post(c.app, valid());
  assert.equal(c.log.entries[0]?.board, null);
  assert.equal(c.log.entries[0]?.priority, null);
  assert.equal(c.log.entries[0]?.status, null);
});

test("AC5 a retry is logged as one more start and end line", async () => {
  const w = world({ add: () => gqlErr("FORBIDDEN") });
  const { app, log } = setup(w);
  const body = req();
  await post(app, body);
  w.add = undefined;
  await post(app, body);
  assert.equal(log.entries.length, 4);
  assert.equal(log.entries[3]?.boardStep, "done");
});

test("AC5 nothing is sent when the start log line cannot be written", async () => {
  const gh = scriptedGh(boardHandler(world()));
  const { app } = make(gh, { log: { append: async () => false } });
  const res = await post(app, req());
  assert.equal(res.status, 500);
  assert.equal(gh.mutations.length, 0);
});

test("AC10 only add, field and create mutations ever reach gh in a full run", async () => {
  const { gh, app } = setup(world());
  await post(app, req({ priority: "High" }));
  for (const c of gh.mutations) assert.ok(["create", "add", "field"].includes(kindOf(c)));
  assert.ok(gh.mutations.every((c) => stdinOf(c).query.startsWith("mutation")));
});

test("AC6 a definite step failure is told in plain words with no gh output", async () => {
  const { app } = setup(world({ status: () => gqlErr("FORBIDDEN") }));
  const j = await bodyOf(await post(app, req()));
  const st = steps(j).status as { message?: string };
  assert.ok((st.message ?? "").length > 0);
  assert.doesNotMatch(JSON.stringify(j), /SENTINEL|ghp_|C:\\|at Object/);
});
