// #66 AC3, AC4, AC5: the parent step after the issue exists, its retry and resume (fake gh only).
// Run: node --test tests/server/parent-steps.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { kindOf } from "../helpers/board.ts";
import { childId, type EpicWorld, epicHandler, epicId, isLink } from "../helpers/epics.ts";
import { type GhCall, isMutation, scriptedGh } from "../helpers/gh.ts";
import { bodyOf, gqlErr, make, post, stdinOf, valid } from "../helpers/write-app.ts";

const world = (over: Partial<EpicWorld> = {}): EpicWorld => ({
  boards: [{ number: 4 }],
  items: [],
  epics: [{ number: 12, title: "Shop" }],
  ...over,
});
function setup(w: EpicWorld) {
  const gh = scriptedGh(epicHandler(w));
  return { gh, w, ...make(gh) };
}
const req = (over: Record<string, unknown> = {}) => valid({ board: 4, parent: 12, ...over });
type St = { state: string; code?: string; message?: string };
const steps = (j: Record<string, unknown>) => j.steps as Record<string, St>;
const links = (gh: { log: GhCall[] }) => gh.log.filter(isLink);
const kinds = (gh: { log: GhCall[] }) => gh.log.filter(isMutation).map((c) => (isLink(c) ? "link" : kindOf(c)));
const reads = (gh: { log: GhCall[] }, part: string) =>
  gh.log.filter((c) => !isMutation(c) && c.args.join(" ").includes(part));

// ---------- AC3: the happy path ----------

test("AC3 create, then the link read, then addSubIssue with the ids from that read", async () => {
  const { gh, app, log } = setup(world());
  const res = await post(app, req());
  assert.equal(res.status, 200);
  const j = await bodyOf(res);
  assert.equal(j.ok, true);
  assert.equal(j.number, 57);
  assert.equal(steps(j).parent?.state, "done");
  assert.equal(steps(j).board?.state, "done");
  assert.deepEqual(kinds(gh), ["create", "add", "field", "link"]);
  const order = gh.log.map((c) =>
    isLink(c) ? "link" : c.args.join(" ").includes("subIssuesSummary") ? "linkread" : isMutation(c) ? "m" : "r",
  );
  assert.ok(order.indexOf("linkread") < order.indexOf("link"));
  assert.ok(order.indexOf("linkread") > order.indexOf("m"), "the read comes after the create");
  assert.deepEqual(stdinOf(links(gh)[0]).variables, { issueId: epicId(12), subIssueId: childId(57) });
  assert.ok(stdinOf(links(gh)[0]).query.startsWith("mutation"));
  // No user text in argv; the write log has the number only.
  assert.doesNotMatch(JSON.stringify(links(gh)[0]?.args), /Fix the save dialog|Steps/);
  assert.equal(log.entries[0]?.parent, 12);
  assert.equal(log.entries[1]?.parentStep, "done");
  assert.doesNotMatch(JSON.stringify(log.entries), /Shop/);
});

test("AC3 parent null: the step is skipped and no link read or write happens", async () => {
  const { gh, app, log } = setup(world());
  const j = await bodyOf(await post(app, req({ parent: null })));
  assert.equal(steps(j).parent?.state, "skipped");
  assert.equal(links(gh).length, 0);
  assert.equal(reads(gh, "subIssuesSummary").length, 0);
  assert.equal(log.entries[0]?.parent, null);
});

test("AC3 the parent step does not depend on the board result", async () => {
  const { gh, app } = setup(world({ add: () => gqlErr("FORBIDDEN") }));
  const j = await bodyOf(await post(app, req()));
  assert.equal(steps(j).board?.state, "failed");
  assert.equal(steps(j).parent?.state, "done");
  assert.equal(links(gh).length, 1);
});

test("AC3 without a board the parent is still linked", async () => {
  const { gh, app } = setup(world({ boards: [] }));
  const j = await bodyOf(await post(app, valid({ parent: 12 })));
  assert.equal(steps(j).parent?.state, "done");
  assert.equal(links(gh).length, 1);
});

test("AC3 the same confirmation sent twice links once", async () => {
  const { gh, app } = setup(world());
  const body = req();
  await post(app, body);
  await post(app, body);
  assert.equal(links(gh).length, 1);
});

test("AC3 a different parent on the same confirmation id cannot change the stored plan", async () => {
  const w = world({ epics: [{ number: 12 }, { number: 13 }] });
  const { gh, app } = setup(w);
  const body = req();
  await post(app, body);
  const res = await post(app, { ...body, parent: 13 });
  assert.notEqual(res.status, 200);
  assert.equal(links(gh).length, 1);
});

// ---------- AC4: the epic is gone or the link is not possible ----------

const gone: [string, Partial<EpicWorld>][] = [
  ["closed", { epics: [{ number: 12, open: false }] }],
  ["label removed", { epics: [{ number: 12, labels: ["type:feature"] }] }],
  ["deleted or not found", { epics: [] }],
];
for (const [name, over] of gone) {
  test(`AC4 the epic is ${name} at link time: issue created, parent failed choice-gone, no write`, async () => {
    const { gh, app } = setup(world(over));
    const res = await post(app, req());
    assert.equal(res.status, 200);
    const j = await bodyOf(res);
    assert.equal(j.ok, true);
    assert.equal(j.number, 57);
    assert.equal(steps(j).parent?.state, "failed");
    assert.equal(steps(j).parent?.code, "choice-gone");
    assert.ok((steps(j).parent?.message ?? "").length > 0);
    assert.equal(steps(j).board?.state, "done");
    assert.equal(links(gh).length, 0);
  });
}

test("AC4 the end log line records the failure as failed:choice-gone", async () => {
  const { app, log } = setup(world({ epics: [{ number: 12, open: false }] }));
  await post(app, req());
  assert.equal(log.entries[1]?.parentStep, "failed:choice-gone");
});

test("AC4 the new issue already has this parent: already, no write", async () => {
  const { gh, app } = setup(world({ childParent: 12 }));
  const j = await bodyOf(await post(app, req()));
  assert.equal(steps(j).parent?.state, "already");
  assert.equal(links(gh).length, 0);
});

test("AC4 the new issue has another parent: mismatch, no write, the other parent is never replaced", async () => {
  const { gh, app } = setup(world({ childParent: 99 }));
  const j = await bodyOf(await post(app, req()));
  assert.equal(steps(j).parent?.state, "failed");
  assert.equal(steps(j).parent?.code, "mismatch");
  assert.equal(links(gh).length, 0);
});

test("AC4 an epic with 100 sub-issues: failed with the limit message, no write", async () => {
  const { gh, app } = setup(world({ epics: [{ number: 12, subIssues: 100 }] }));
  const j = await bodyOf(await post(app, req()));
  assert.equal(steps(j).parent?.state, "failed");
  assert.match(steps(j).parent?.message ?? "", /100 sub-issues/);
  assert.equal(links(gh).length, 0);
});

test("AC4 99 sub-issues is still linked", async () => {
  const { gh, app } = setup(world({ epics: [{ number: 12, subIssues: 99 }] }));
  const j = await bodyOf(await post(app, req()));
  assert.equal(steps(j).parent?.state, "done");
  assert.equal(links(gh).length, 1);
});

test("AC4 a forbidden link: failed with the account wording, no gh output in the answer", async () => {
  const { app } = setup(world({ link: () => gqlErr("FORBIDDEN") }));
  const j = await bodyOf(await post(app, req()));
  assert.equal(steps(j).parent?.state, "failed");
  assert.match(steps(j).parent?.message ?? "", /may not change issues/);
  assert.doesNotMatch(JSON.stringify(j), /SENTINEL|ghp_|E_12|I_57/);
});

test("AC4 an unclear link (timeout) whose re-read shows it linked is done, with one write", async () => {
  const w = world();
  w.link = () => {
    w.childParent = 12;
    return { kind: "timeout" };
  };
  const { gh, app } = setup(w);
  const j = await bodyOf(await post(app, req()));
  assert.equal(steps(j).parent?.state, "done");
  assert.equal(links(gh).length, 1);
  assert.equal(reads(gh, "subIssuesSummary").length, 2);
});

test("AC4 an unclear link not found on the re-read is failed", async () => {
  const { app } = setup(world({ link: () => ({ kind: "timeout" }) }));
  const j = await bodyOf(await post(app, req()));
  assert.equal(steps(j).parent?.state, "failed");
});

test("AC4 a failing link read is a failed parent step, the issue stays created", async () => {
  const { gh, app } = setup(world({ linkRead: () => gqlErr("FORBIDDEN") }));
  const j = await bodyOf(await post(app, req()));
  assert.equal(j.ok, true);
  assert.equal(steps(j).parent?.state, "failed");
  assert.equal(links(gh).length, 0);
});

test("AC4 a crash inside the parent step leaves the issue created with the parent failed or not tried", async () => {
  const { app } = setup(
    world({
      linkRead: () => {
        throw new Error("boom");
      },
    }),
  );
  const res = await post(app, req());
  assert.equal(res.status, 200);
  const j = await bodyOf(res);
  assert.equal(j.ok, true);
  assert.ok(["failed", "not-tried"].includes(steps(j).parent?.state ?? ""));
});

// ---------- AC4: retry and resume ----------

test("AC4 retry after choice-gone with the same confirmation: no create, no board write, only read and link", async () => {
  const w = world({ epics: [{ number: 12, open: false }] });
  const { gh, app } = setup(w);
  const body = req();
  await post(app, body);
  w.epics = [{ number: 12, title: "Shop" }];
  const before = gh.log.length;
  const j = await bodyOf(await post(app, body));
  const after = gh.log.slice(before);
  assert.equal(j.number, 57);
  assert.deepEqual(
    after.filter(isMutation).map((c) => (isLink(c) ? "link" : kindOf(c))),
    ["link"],
  );
  assert.equal(steps(j).parent?.state, "done");
  assert.equal(steps(j).board?.state, "done");
  assert.equal(steps(j).status?.state, "done");
});

test("AC4 a parent that is done is never linked again on retry", async () => {
  const w = world({ add: () => gqlErr("FORBIDDEN") });
  const { gh, app } = setup(w);
  const body = req();
  await post(app, body);
  w.add = undefined;
  await post(app, body);
  assert.equal(links(gh).length, 1);
});

test("AC4 retry with only the parent to do still runs when the issue-items read fails", async () => {
  const w = world({ epics: [{ number: 12, open: false }] });
  const { gh, app } = setup(w);
  const body = req();
  await post(app, body);
  w.epics = [{ number: 12 }];
  w.itemsRead = () => gqlErr("FORBIDDEN");
  const j = await bodyOf(await post(app, body));
  assert.equal(j.ok, true);
  assert.equal(steps(j).parent?.state, "done");
  assert.equal(links(gh).length, 1);
});

test("AC4 retry after a restart (empty store, issue number set) verifies the issue and never creates one", async () => {
  const w = world({ issue: { number: 57 } });
  const { gh, app } = setup(w);
  const j = await bodyOf(await post(app, req({ issue: 57 })));
  assert.equal(j.number, 57);
  assert.ok(!kinds(gh).includes("create"));
  assert.equal(steps(j).parent?.state, "done");
  assert.equal(links(gh).length, 1);
});

test("AC4 a retry is logged as one more start and end line with the parent step", async () => {
  const w = world({ epics: [{ number: 12, open: false }] });
  const { app, log } = setup(w);
  const body = req();
  await post(app, body);
  w.epics = [{ number: 12 }];
  await post(app, body);
  assert.equal(log.entries.length, 4);
  assert.equal(log.entries[3]?.parentStep, "done");
});

test("AC4 the parent step failing never changes the answer from ok to an error", async () => {
  const { app } = setup(world({ link: () => gqlErr("NOT_FOUND") }));
  const res = await post(app, req());
  assert.equal(res.status, 200);
  assert.equal((await bodyOf(res)).ok, true);
});
