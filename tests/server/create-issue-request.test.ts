// #42 AC2, AC3, AC5, AC9-AC14: options route and request checks of the write route (fake gh only).
// Run: node --test tests/server/create-issue-request.test.ts
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { createRegistry } from "../../src/server/registry.ts";
import { createdJson, done, type GhCall, isLookup, isMutation, optionsJson } from "../helpers/gh.ts";
import {
  bodyOf,
  H,
  make,
  ORIGIN,
  P,
  post,
  REPO,
  registry,
  script,
  stdinOf,
  tmpBase,
  valid,
} from "../helpers/write-app.ts";

// ---------- AC2, AC10: issue-options ----------

test("AC2 options come from the repo: a different set shows that set, with no ids", async () => {
  const gh = script({
    options: () =>
      done(
        optionsJson({
          types: ["type:docs"],
          lanes: ["lane:x", "lane:y"],
          milestones: [
            { number: 4, title: "Beta" },
            { number: 5, title: "GA" },
          ],
          extraLabels: ["area:ui", "needs:decision", "owner-approved", "bug"],
        }),
      ),
  });
  const { app } = make(gh);
  const res = await app.request("/api/projects/story/issue-options", { headers: H });
  assert.equal(res.status, 200);
  const j = await bodyOf(res);
  assert.deepEqual(j, {
    ok: true,
    repo: REPO,
    issuesEnabled: true,
    types: ["type:docs"],
    lanes: ["lane:x", "lane:y"],
    labels: ["area:ui", "bug"],
    milestones: [
      { number: 4, title: "Beta" },
      { number: 5, title: "GA" },
    ],
    boards: { state: "ok", more: false, boards: [] },
    epics: { state: "ok", epics: [], more: false },
  });
  assert.doesNotMatch(JSON.stringify(j), /LA_|MI_|R_repo1/);
  assert.equal(gh.mutations.length, 0);
});

test("AC10 no milestones gives an empty list; no type labels gives an empty types list", async () => {
  const gh = script({ options: () => done(optionsJson({ milestones: [], types: [] })) });
  const j = await bodyOf(await make(gh).app.request("/api/projects/story/issue-options", { headers: H }));
  assert.deepEqual(j.milestones, []);
  assert.deepEqual(j.types, []);
});

test("AC2 options: unknown id is 404, bad shape is bad-output, GitHub failure uses the read table", async () => {
  const { app } = make(script());
  assert.equal((await app.request("/api/projects/nope/issue-options", { headers: H })).status, 404);
  const bad = await make(
    script({ options: () => done(JSON.stringify({ data: { repository: { id: 5 } } })) }),
  ).app.request("/api/projects/story/issue-options", { headers: H });
  assert.equal(bad.status, 502);
  assert.equal((await bodyOf(bad)).code, "bad-output");
  const off = await make(script({ options: () => ({ kind: "timeout" }) })).app.request(
    "/api/projects/story/issue-options",
    { headers: H },
  );
  assert.equal(off.status, 504);
});

test("AC2 options: a label name over 50 characters or with a control character is bad-output", async () => {
  for (const name of [`type:${"x".repeat(60)}`, "type:a\u0007b"]) {
    const res = await make(script({ options: () => done(optionsJson({ types: [name] })) })).app.request(
      "/api/projects/story/issue-options",
      { headers: H },
    );
    assert.equal(res.status, 502);
    assert.equal((await bodyOf(res)).code, "bad-output");
  }
});

test("AC2 the options read is a query, sent with -f variables, never a mutation", async () => {
  const gh = script();
  await make(gh).app.request("/api/projects/story/issue-options", { headers: H });
  // #64, #66: the boards and the epics are read next to the labels, all reads, no write
  assert.equal(gh.log.length, 3);
  assert.ok(gh.log.every((c) => c.input === undefined));
  const a = gh.log[0]?.args ?? [];
  assert.equal(a[0], "api");
  assert.ok(a.some((x) => x.startsWith("query=query")));
  assert.ok(a.includes("typeQ=type:") && a.includes("laneQ=lane:"));
  assert.equal(gh.log[0]?.input, undefined);
});

// ---------- AC13, AC5: request checks ----------

test("AC13 a foreign Origin, Origin null, a missing Origin and a wrong Host give 403, no gh and no log line", async () => {
  const gh = script();
  const { app, log } = make(gh);
  const body = valid();
  const cases: Record<string, string>[] = [
    { Origin: "https://evil.example" },
    { Origin: "null" },
    { Origin: `http://localhost:${P + 1}` },
    { Host: "evil.example" },
    { Host: `127.0.0.1:${P + 1}` },
  ];
  for (const h of cases) assert.equal((await post(app, body, h)).status, 403, JSON.stringify(h));
  const noOrigin = await app.request("/api/projects/story/issues", {
    method: "POST",
    headers: { ...H, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  assert.equal(noOrigin.status, 403);
  assert.equal(gh.log.length, 0);
  assert.equal(log.entries.length, 0);
});

test("AC5 only application/json is accepted (charset and case allowed); others are 415 with nothing done", async () => {
  const gh = script();
  const { app, log } = make(gh);
  const text = JSON.stringify(valid());
  for (const ct of [
    "text/plain",
    "application/x-www-form-urlencoded",
    "multipart/form-data; boundary=x",
    "",
    "application/jsonx",
  ]) {
    const res = await post(app, text, { "Content-Type": ct });
    assert.equal(res.status, 415, ct);
  }
  assert.equal(gh.log.length, 0);
  assert.equal(log.entries.length, 0);
  const ok = await post(app, valid(), { "Content-Type": "Application/JSON; charset=UTF-8" });
  assert.equal(ok.status, 200);
});

test("AC5 a body over 512 KiB is 413 with nothing done", async () => {
  const gh = script();
  const { app, log } = make(gh);
  const res = await post(app, JSON.stringify(valid({ body: "x".repeat(520 * 1024) })));
  assert.equal(res.status, 413);
  assert.equal(gh.log.length, 0);
  assert.equal(log.entries.length, 0);
});

test("AC5 invalid JSON and non-object JSON are 400 with nothing done", async () => {
  const gh = script();
  const { app, log } = make(gh);
  for (const b of ["{not json", "[]", "null", '"text"', "42"]) assert.equal((await post(app, b)).status, 400, b);
  assert.equal(gh.log.length, 0);
  assert.equal(log.entries.length, 0);
});

test("AC5 forbidden labels, extra keys and wrong prefixes are 400, no gh call, no log line", async () => {
  const gh = script();
  const { app, log } = make(gh);
  const id = randomUUID();
  const protoBody = `{"__proto__": {"x": 1}, "confirmationId": "${id}", "title": "t", "body": "", "type": "type:bug", "lane": "lane:fast", "milestone": null}`;
  const bad: (Record<string, unknown> | string)[] = [
    valid({ type: "needs:decision" }),
    valid({ lane: "owner-approved" }),
    valid({ type: "lane:full" }),
    valid({ lane: "type:bug" }),
    valid({ type: "bug" }),
    { ...valid(), extra: 1 },
    protoBody,
  ];
  for (const b of bad) {
    const res = await post(app, b);
    assert.equal(res.status, 400, JSON.stringify(b).slice(0, 80));
    const j = await bodyOf(res);
    assert.equal(j.code, "invalid");
    assert.equal(typeof j.message, "string");
  }
  for (const key of ["confirmationId", "title", "body", "type", "lane", "milestone", "labels"]) {
    const b = valid() as Record<string, unknown>;
    delete b[key];
    assert.equal((await post(app, b)).status, 400, `missing ${key}`);
  }
  assert.equal(gh.log.length, 0);
  assert.equal(log.entries.length, 0);
});

test("AC3 server rules: empty, whitespace, long title, long body, bad id, bad milestone are 400 with no gh", async () => {
  const gh = script();
  const { app } = make(gh);
  const bad = [
    valid({ title: "" }),
    valid({ title: "  \t " }),
    valid({ title: "a".repeat(257) }),
    valid({ title: "a\nb" }),
    valid({ body: "x".repeat(60_001) }),
    valid({ body: "a\u0000b" }),
    valid({ confirmationId: "not-a-uuid" }),
    valid({ confirmationId: randomUUID().toUpperCase() }),
    valid({ milestone: 0 }),
    valid({ milestone: -1 }),
    valid({ milestone: 1.5 }),
    valid({ milestone: "2" }),
    valid({ title: 5 }),
    valid({ body: null }),
  ];
  for (const b of bad) assert.equal((await post(app, b)).status, 400, JSON.stringify(b).slice(0, 100));
  const t = await bodyOf(await post(app, valid({ title: "" })));
  assert.match(String(t.message), /Enter a title/);
  const tl = await bodyOf(await post(app, valid({ title: "a".repeat(257) })));
  assert.match(String(tl.message), /256/);
  const bl = await bodyOf(await post(app, valid({ body: "x".repeat(60_001) })));
  assert.match(String(bl.message), /60,000/);
  assert.doesNotMatch(String(bl.message), /xxxxxx/);
  assert.equal(gh.log.length, 0);
});

test("AC14 PUT, PATCH and DELETE on the route are 404; GET and HEAD change nothing", async () => {
  const gh = script();
  const { app, log } = make(gh);
  for (const method of ["PUT", "PATCH", "DELETE"]) {
    const res = await app.request("/api/projects/story/issues", {
      method,
      headers: { ...H, Origin: ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify(valid()),
    });
    assert.equal(res.status, 404, method);
  }
  for (const method of ["GET", "HEAD"]) {
    await app.request("/api/projects/story/issues", { method, headers: H });
    await app.request("/api/projects/story/issue-options", { method, headers: H });
  }
  assert.equal(gh.mutations.length, 0);
  assert.equal(log.entries.length, 0);
  assert.equal((await post(app, valid(), {}, "/api/projects/story/issue-options")).status, 404);
  assert.equal((await post(app, valid(), {}, "/api/projects/story/labels")).status, 404);
  assert.equal(gh.mutations.length, 0);
});

test("AC5 POST to an unknown project is 404 and does nothing", async () => {
  const gh = script();
  const res = await post(make(gh).app, valid(), {}, "/api/projects/nope/issues");
  assert.equal(res.status, 404);
  assert.equal(gh.log.length, 0);
});

// ---------- AC5, AC12, AC11: the write ----------

test("AC5 one valid POST sends one mutation with ids from the fresh read and answers number and URL", async () => {
  const gh = script();
  const { app } = make(gh);
  const b = valid();
  const res = await post(app, b);
  assert.equal(res.status, 200);
  assert.deepEqual(await bodyOf(res), {
    ok: true,
    number: 57,
    url: `https://github.com/${REPO}/issues/57`,
    repeated: false,
    logged: true,
    // #64: no board chosen, so every follow-up step is skipped
    steps: {
      board: { state: "skipped" },
      status: { state: "skipped" },
      priority: { state: "skipped" },
      parent: { state: "skipped" },
    },
  });
  assert.equal(gh.mutations.length, 1);
  const m = gh.mutations[0] as GhCall;
  assert.deepEqual(m.args, ["api", "graphql", "--input", "-"]);
  const sent = stdinOf(m);
  assert.match(sent.query, /^\s*mutation/);
  assert.equal(sent.variables.repositoryId, "R_repo1");
  assert.equal(sent.variables.title, b.title);
  assert.equal(sent.variables.body, b.body);
  assert.deepEqual([...(sent.variables.labelIds as string[])].sort(), ["LA_lane:fast", "LA_type:bug"]);
  assert.equal(sent.variables.milestoneId, "MI_2");
  assert.equal(isMutation(gh.log[0] as GhCall), false); // a fresh read came first
});

test("AC5 milestone null sends milestoneId null; an empty description is allowed", async () => {
  const gh = script();
  const res = await post(make(gh).app, valid({ milestone: null, body: "" }));
  assert.equal(res.status, 200);
  const v = stdinOf(gh.mutations[0]).variables;
  assert.equal(v.milestoneId, null);
  assert.equal(v.body, "");
});

test("AC12 markdown, mentions and shell characters reach GitHub unchanged, only inside stdin JSON", async () => {
  const nasty = "`$(whoami)` ; & | \" ' \\ %PATH% @user @file **md** <b>x</b> $HOME -f query=x";
  const gh = script();
  const res = await post(make(gh).app, valid({ title: nasty, body: `${nasty}\n${nasty}\r\n  indented  ` }));
  assert.equal(res.status, 200);
  const m = gh.mutations[0] as GhCall;
  assert.deepEqual(m.args, ["api", "graphql", "--input", "-"]);
  const v = stdinOf(m).variables;
  assert.equal(v.title, nasty);
  assert.equal(v.body, `${nasty}\n${nasty}\r\n  indented  `);
  for (const call of gh.log) assert.doesNotMatch(call.args.join(" "), /whoami|@user|PATH/);
});

test("AC12 title and body are not trimmed", async () => {
  const gh = script();
  await post(make(gh).app, valid({ title: "  spaced title  ", body: "\n\nbody\n\n" }));
  const v = stdinOf(gh.mutations[0]).variables;
  assert.equal(v.title, "  spaced title  ");
  assert.equal(v.body, "\n\nbody\n\n");
});

test("AC11 a 60,000 character body is accepted and arrives byte-identical in stdin", async () => {
  const body = "é✓日".repeat(20_000);
  assert.equal(body.length, 60_000);
  const gh = script();
  const res = await post(make(gh).app, valid({ body }));
  assert.equal(res.status, 200);
  assert.equal(stdinOf(gh.mutations[0]).variables.body, body);
});

test("AC9 a missing project folder does not disable the write (GitHub does not need it)", async () => {
  const gh = script();
  const res = await post(make(gh, { reg: registry(false) }).app, valid());
  assert.equal(res.status, 200);
  assert.equal(gh.mutations.length, 1);
});

test("AC5 an invalid registry answers 200 with ok:false and does nothing", async () => {
  const file = path.join(tmpBase, "bad-reg.json");
  fs.writeFileSync(file, "{ not json");
  const gh = script();
  const res = await post(make(gh, { reg: createRegistry(file) }).app, valid());
  assert.equal(res.status, 200);
  const j = await bodyOf(res);
  assert.equal(j.ok, false);
  assert.ok(Array.isArray(j.problems));
  assert.equal(gh.log.length, 0);
});

// ---------- AC10: labels / issues ----------

test("AC10 no type labels: 409 missing-labels naming only type: and no mutation", async () => {
  const gh = script({ options: () => done(optionsJson({ types: [] })) });
  const res = await post(make(gh).app, valid());
  assert.equal(res.status, 409);
  const j = await bodyOf(res);
  assert.equal(j.code, "missing-labels");
  assert.match(String(j.message), /type:/);
  assert.doesNotMatch(String(j.message), /lane:/);
  assert.match(String(j.message), /Headquarters does not create labels/);
  assert.equal(gh.mutations.length, 0);
});

test("lane optional: a repo with no lane: labels is not missing anything; the issue gets only the type label", async () => {
  const gh = script({ options: () => done(optionsJson({ lanes: [] })) });
  const res = await post(make(gh).app, valid({ lane: "" }));
  assert.equal(res.status, 200);
  assert.equal(gh.mutations.length, 1);
  assert.deepEqual(stdinOf(gh.mutations[0]).variables.labelIds, ["LA_type:bug"]);
});

test("lane optional: a repo with no type: and no lane: labels names only type:", async () => {
  const gh = script({ options: () => done(optionsJson({ types: [], lanes: [] })) });
  const j = await bodyOf(await post(make(gh).app, valid({ lane: "" })));
  assert.equal(j.code, "missing-labels");
  assert.doesNotMatch(String(j.message), /lane:/);
  assert.equal(gh.mutations.length, 0);
});

test("lane optional: with only lane:fast, an empty lane is accepted and adds no lane label", async () => {
  const gh = script({ options: () => done(optionsJson({ lanes: ["lane:fast"] })) });
  const res = await post(make(gh).app, valid({ lane: "" }));
  assert.equal(res.status, 200);
  assert.deepEqual(stdinOf(gh.mutations[0]).variables.labelIds, ["LA_type:bug"]);
});

test("lane optional: with only lane:fast, choosing lane:fast adds both labels", async () => {
  const gh = script({ options: () => done(optionsJson({ lanes: ["lane:fast"] })) });
  const res = await post(make(gh).app, valid({ lane: "lane:fast" }));
  assert.equal(res.status, 200);
  assert.deepEqual([...(stdinOf(gh.mutations[0]).variables.labelIds as string[])].sort(), [
    "LA_lane:fast",
    "LA_type:bug",
  ]);
});

test("lane optional: a chosen lane that the repo does not have is 409 choice-gone, no mutation", async () => {
  const gh = script({ options: () => done(optionsJson({ lanes: [] })) });
  const res = await post(make(gh).app, valid({ lane: "lane:fast" }));
  assert.equal(res.status, 409);
  assert.equal((await bodyOf(res)).code, "choice-gone");
  assert.equal(gh.mutations.length, 0);
});

test("lane optional: the lane key is still required, an empty type is still invalid, and null lane is invalid", async () => {
  const gh = script();
  const { app } = make(gh);
  const noLane = valid() as Record<string, unknown>;
  delete noLane.lane;
  assert.equal((await post(app, noLane)).status, 400);
  assert.equal((await post(app, valid({ lane: null }))).status, 400);
  assert.equal((await post(app, valid({ type: "" }))).status, 400);
  assert.equal((await post(app, valid({ lane: "needs:decision" }))).status, 400);
  assert.equal(gh.log.length, 0);
});

test("lane optional: an empty lane and lane:fast are different content for the same confirmation id (409 mismatch)", async () => {
  const gh = script();
  const { app } = make(gh);
  const b = valid({ lane: "" });
  assert.equal((await post(app, b)).status, 200);
  const res = await post(app, { ...b, lane: "lane:fast" });
  assert.equal(res.status, 409);
  assert.equal((await bodyOf(res)).code, "mismatch");
  assert.equal(gh.mutations.length, 1);
});

test("lane optional: the same id with an empty lane twice is replayed, not written twice", async () => {
  const gh = script();
  const { app } = make(gh);
  const b = valid({ lane: "" });
  await post(app, b);
  const again = await bodyOf(await post(app, b));
  assert.equal(again.repeated, true);
  assert.equal(gh.mutations.length, 1);
});

test("lane optional: after a timeout an empty-lane retry looks up first and a second write needs the look-up", async () => {
  let m = 0;
  const gh = script({ mutation: () => (m++ === 0 ? { kind: "timeout" } : done(createdJson(68))) });
  const { app } = make(gh);
  const b = valid({ lane: "" });
  assert.equal((await post(app, b)).status, 504);
  assert.equal((await post(app, b)).status, 200);
  assert.ok(gh.log.some(isLookup));
  assert.equal(gh.mutations.length, 2);
});

test("AC8 issues turned off: 409 issues-disabled and no mutation", async () => {
  const gh = script({ options: () => done(optionsJson({ issuesEnabled: false })) });
  const res = await post(make(gh).app, valid());
  assert.equal(res.status, 409);
  assert.equal((await bodyOf(res)).code, "issues-disabled");
  assert.equal(gh.mutations.length, 0);
});

test("AC14 every call of a successful create is a read or the one allowlisted mutation", async () => {
  const gh = script();
  await post(make(gh).app, valid());
  for (const c of gh.log) {
    if (!isMutation(c)) assert.doesNotMatch(c.args.join(" "), /mutation/);
  }
  assert.equal(gh.mutations.length, 1);
  const q = stdinOf(gh.mutations[0]).query;
  assert.match(q, /createIssue/);
  assert.doesNotMatch(q, /createLabel|createMilestone|addComment|closeIssue|updateIssue/);
});

// ---------- Other labels ----------

const OTHERS = ["area:ui", "area:server", "bug", "needs:decision", "needs:owner", "owner-approved"];
const withOthers = () => done(optionsJson({ others: OTHERS }));
const labelIdsOf = (gh: ReturnType<typeof script>) =>
  [...(stdinOf(gh.mutations[0]).variables.labelIds as string[])].sort();

test("other labels: the options list the remaining labels, sorted, without ids, type:, lane: and forbidden ones", async () => {
  const gh = script({ options: withOthers });
  const j = await bodyOf(await make(gh).app.request("/api/projects/story/issue-options", { headers: H }));
  assert.deepEqual(j.labels, ["area:server", "area:ui", "bug"]);
  assert.doesNotMatch(JSON.stringify(j), /LA_|needs:|owner-approved/);
  assert.deepEqual(j.types, ["type:bug", "type:chore", "type:feature"]);
  assert.equal(gh.mutations.length, 0);
});

test("other labels: a repo with no other labels gives an empty list", async () => {
  const j = await bodyOf(await make(script()).app.request("/api/projects/story/issue-options", { headers: H }));
  assert.deepEqual(j.labels, []);
});

test("other labels: the chosen labels join type and lane in labelIds (order does not matter)", async () => {
  const gh = script({ options: withOthers });
  const res = await post(make(gh).app, valid({ labels: ["bug", "area:ui"] }));
  assert.equal(res.status, 200);
  assert.deepEqual(labelIdsOf(gh), ["LA_area:ui", "LA_bug", "LA_lane:fast", "LA_type:bug"]);
});

test("other labels: with an empty lane the labels are type plus the others", async () => {
  const gh = script({ options: withOthers });
  const res = await post(make(gh).app, valid({ lane: "", labels: ["area:ui"] }));
  assert.equal(res.status, 200);
  assert.deepEqual(labelIdsOf(gh), ["LA_area:ui", "LA_type:bug"]);
});

test("other labels: forbidden, type:, lane:, non-string and malformed entries are 400 with no gh call and no log line", async () => {
  const gh = script({ options: withOthers });
  const { app, log } = make(gh);
  const bad: unknown[] = [
    ["needs:decision"],
    ["needs:owner"],
    ["owner-approved"],
    ["area:ui", "needs:owner"],
    ["type:bug"],
    ["lane:fast"],
    [5],
    [null],
    "area:ui",
    null,
    { 0: "area:ui" },
    [""],
    ["a".repeat(51)],
    ["bad\nname"],
  ];
  for (const labels of bad) assert.equal((await post(app, valid({ labels }))).status, 400, JSON.stringify(labels));
  assert.equal(gh.log.length, 0);
  assert.equal(log.entries.length, 0);
});

test("other labels: a label that is not in the fresh read is refused with no mutation", async () => {
  const gh = script({ options: withOthers });
  const res = await post(make(gh).app, valid({ labels: ["area:gone"] }));
  assert.ok([400, 409].includes(res.status));
  assert.notEqual(res.status, 200);
  assert.equal(gh.mutations.length, 0);
});

test("other labels: a label deleted between review and send is 409 choice-gone with fresh options", async () => {
  const gh = script({ options: () => done(optionsJson({ others: ["area:ui"] })) });
  const res = await post(make(gh).app, valid({ labels: ["area:ui", "area:server"] }));
  assert.equal(res.status, 409);
  const j = await bodyOf(res);
  assert.equal(j.code, "choice-gone");
  assert.deepEqual((j.options as Record<string, unknown>).labels, ["area:ui"]);
  assert.equal(gh.mutations.length, 0);
});

test("other labels: the same set in a different order is the same content (replayed, one mutation)", async () => {
  const gh = script({ options: withOthers });
  const { app } = make(gh);
  const b = valid({ labels: ["bug", "area:ui"] });
  assert.equal((await post(app, b)).status, 200);
  const again = await post(app, { ...b, labels: ["area:ui", "bug"] });
  assert.equal(again.status, 200);
  assert.equal((await bodyOf(again)).repeated, true);
  assert.equal(gh.mutations.length, 1);
});

test("other labels: a different set for the same id is 409 mismatch (added, removed or swapped)", async () => {
  const gh = script({ options: withOthers });
  const { app } = make(gh);
  const b = valid({ labels: ["bug"] });
  assert.equal((await post(app, b)).status, 200);
  for (const labels of [["bug", "area:ui"], [], ["area:ui"]]) {
    const res = await post(app, { ...b, labels });
    assert.equal(res.status, 409, JSON.stringify(labels));
    assert.equal((await bodyOf(res)).code, "mismatch");
  }
  assert.equal(gh.mutations.length, 1);
});

test("other labels: after a timeout a reordered retry still looks up first and sends at most one more mutation", async () => {
  let m = 0;
  const gh = script({
    options: withOthers,
    mutation: () => (m++ === 0 ? { kind: "timeout" } : done(createdJson(69))),
  });
  const { app } = make(gh);
  const b = valid({ labels: ["bug", "area:ui"] });
  assert.equal((await post(app, b)).status, 504);
  const retry = await post(app, { ...b, labels: ["area:ui", "bug"] });
  assert.equal(retry.status, 200);
  assert.ok(gh.log.some(isLookup));
  assert.equal(gh.mutations.length, 2);
});

test("other labels: the log never holds the description even with labels", async () => {
  const { app, log } = make(script({ options: withOthers }));
  await post(app, valid({ labels: ["bug"], body: "SECRET-BODY-TEXT" }));
  assert.ok(log.entries.length >= 2);
  assert.doesNotMatch(JSON.stringify(log.entries), /SECRET-BODY-TEXT/);
});
