// #66 AC1, AC2, AC5, AC6: the epics part of issue-options and the read-only epics search route (fake gh only).
// Run: node --test tests/server/parent-read.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { type EpicWorld, epicHandler, epicsJson, notFound, searchJson } from "../helpers/epics.ts";
import { done, scriptedGh } from "../helpers/gh.ts";
import { bodyOf, gqlErr, H, make, ORIGIN, REPO } from "../helpers/write-app.ts";

const world = (over: Partial<EpicWorld> = {}): EpicWorld => ({ boards: [], items: [], epics: [], ...over });
function setup(w: EpicWorld) {
  const gh = scriptedGh(epicHandler(w));
  return { gh, w, ...make(gh) };
}
const options = async (w: EpicWorld) => {
  const s = setup(w);
  const res = await s.app.request("/api/projects/story/issue-options", { headers: H });
  return { ...s, res, j: await bodyOf(res) };
};
const search = async (w: EpicWorld, q: string) => {
  const s = setup(w);
  const res = await s.app.request(`/api/projects/story/epics?q=${encodeURIComponent(q)}`, { headers: H });
  return { ...s, res, j: await bodyOf(res) };
};
const qOf = (c: { args: string[] }) => c.args.find((a) => a.startsWith("q="))?.slice(2) ?? "";

// ---------- AC1: issue-options epics part ----------

test("AC1 open epics are listed as number and title, newest first as read, with no id", async () => {
  const { gh, res, j } = await options(
    world({
      epics: [
        { number: 12, title: "Shop" },
        { number: 9, title: "Tank" },
      ],
    }),
  );
  assert.equal(res.status, 200);
  assert.deepEqual(j.epics, {
    state: "ok",
    more: false,
    epics: [
      { number: 12, title: "Shop" },
      { number: 9, title: "Tank" },
    ],
  });
  assert.doesNotMatch(JSON.stringify(j), /E_\d|I_\d/);
  assert.equal(gh.mutations.length, 0);
});

test("AC1 the repository has no type:epic label: an empty list, no error", async () => {
  const { j } = await options(world({ hasLabel: false }));
  assert.deepEqual(j.epics, { state: "ok", more: false, epics: [] });
});

test("AC1 the label exists but no epic is open: an empty list", async () => {
  const { j } = await options(world({ epics: [{ number: 3, open: false }] }));
  assert.deepEqual(j.epics, { state: "ok", more: false, epics: [] });
});

test("AC1 more than 100 open epics: more is true", async () => {
  const epics = Array.from({ length: 100 }, (_, i) => ({ number: i + 1 }));
  const { j } = await options(world({ epics, total: 130 }));
  const part = j.epics as { more: boolean; epics: unknown[] };
  assert.equal(part.more, true);
  assert.equal(part.epics.length, 100);
});

test("AC1 titles are shape-checked: control characters become spaces, 256 characters at most", async () => {
  const { j } = await options(world({ epics: [{ number: 5, title: `a\u0000b\nc${"x".repeat(400)}` }] }));
  const title = (j.epics as { epics: { title: string }[] }).epics[0]?.title ?? "";
  assert.ok(title.length <= 256);
  assert.match(title, /^a b c/);
  assert.ok([...title].every((ch) => ch.charCodeAt(0) >= 32));
});

test("AC1 the epics read uses a constant query with the label as a variable, never a mutation", async () => {
  const { gh } = await options(world({ epics: [{ number: 1 }] }));
  const read = gh.reads.find((c) => c.args.join(" ").includes("labels: [$label]"));
  assert.ok(read);
  assert.match(read.args.join(" "), /query\(/);
  assert.ok(read.args.includes("label=type:epic"));
});

// ---------- AC5: an epics failure never blocks the form ----------

for (const code of ["FORBIDDEN", "RATE_LIMITED"]) {
  test(`AC5 epics read fails (${code}): issue-options is still 200, only the epics part is unavailable`, async () => {
    const { res, j } = await options(world({ epicsRead: () => gqlErr(code) }));
    assert.equal(res.status, 200);
    assert.equal(j.ok, true);
    const part = j.epics as { state: string; code: string; message: string };
    assert.equal(part.state, "unavailable");
    assert.equal(typeof part.code, "string");
    assert.ok(part.message.length > 0);
    assert.deepEqual((j.boards as { state: string }).state, "ok");
    assert.doesNotMatch(JSON.stringify(j), /SENTINEL|ghp_/);
  });
}

for (const [name, out] of [
  ["offline", { kind: "spawn-error" }],
  ["not logged in", done("", "You are not logged into any GitHub hosts", 4)],
  ["garbage output", done("not json")],
] as const) {
  test(`AC5 epics read ${name}: the epics part is unavailable, the rest is unchanged`, async () => {
    const { res, j } = await options(world({ epicsRead: () => out as never }));
    assert.equal(res.status, 200);
    assert.equal((j.epics as { state: string }).state, "unavailable");
    assert.deepEqual(j.types, ["type:bug", "type:chore", "type:feature"]);
  });
}

test("AC5 a bad shape of the epics answer gives bad-output for the epics part only", async () => {
  const { j } = await options(
    world({ epicsRead: () => done(JSON.stringify({ data: { repository: { issues: 5 } } })) }),
  );
  const part = j.epics as { state: string; code: string };
  assert.equal(part.state, "unavailable");
  assert.equal(part.code, "bad-output");
  assert.equal(j.ok, true);
});

// ---------- AC2: the search route ----------

test("AC2 a text search sends one quoted phrase scoped to the registry repository, open, label type:epic", async () => {
  const { gh, res, j } = await search(world({ epics: [{ number: 412, title: "Shop rework" }] }), "shop");
  assert.equal(res.status, 200);
  assert.deepEqual(j, { ok: true, more: false, epics: [{ number: 412, title: "Shop rework" }] });
  const read = gh.reads.find((c) => c.args.join(" ").includes("search("));
  assert.ok(read);
  const q = qOf(read);
  assert.ok(q.includes(`repo:${REPO}`));
  assert.ok(q.includes("is:issue") && q.includes("is:open") && q.includes('label:"type:epic"'));
  assert.ok(q.includes('"shop"'));
  assert.equal(gh.mutations.length, 0);
});

test("AC2 quotes and backslashes in the text are removed so a qualifier cannot escape the phrase", async () => {
  const { gh } = await search(world(), 'x" repo:other/repo \\ label:"a');
  const q = qOf(gh.reads.find((c) => c.args.join(" ").includes("search(")) as { args: string[] });
  assert.ok(q.includes(`repo:${REPO}`));
  assert.equal((q.match(/repo:/g) ?? []).length, 2, "the typed repo: stays inside the phrase");
  const phrase = q.slice(q.indexOf("in:title ") + 9);
  assert.match(phrase, /^"[^"\\]*"$/);
});

test("AC2 hits from another repository, closed ones, ones without the label and non-issues are dropped", async () => {
  const w = world({
    searchRead: () =>
      done(
        searchJson([
          {
            __typename: "Issue",
            number: 1,
            title: "ok",
            state: "OPEN",
            repository: { nameWithOwner: REPO.toUpperCase() },
            labels: { nodes: [{ name: "type:epic" }] },
          },
          {
            __typename: "Issue",
            number: 2,
            title: "other repo",
            state: "OPEN",
            repository: { nameWithOwner: "x/y" },
            labels: { nodes: [{ name: "type:epic" }] },
          },
          {
            __typename: "Issue",
            number: 3,
            title: "closed",
            state: "CLOSED",
            repository: { nameWithOwner: REPO },
            labels: { nodes: [{ name: "type:epic" }] },
          },
          {
            __typename: "Issue",
            number: 4,
            title: "no label",
            state: "OPEN",
            repository: { nameWithOwner: REPO },
            labels: { nodes: [{ name: "type:bug" }] },
          },
          {
            __typename: "PullRequest",
            number: 5,
            title: "pr",
            state: "OPEN",
            repository: { nameWithOwner: REPO },
            labels: { nodes: [{ name: "type:epic" }] },
          },
        ]),
      ),
  });
  const { j } = await search(w, "ok");
  assert.deepEqual(
    (j.epics as { number: number }[]).map((e) => e.number),
    [1],
  );
});

test("AC2 more than 50 matches: more is true", async () => {
  const { j } = await search(world({ searchRead: () => done(searchJson([], 80)) }), "shop");
  assert.equal(j.more, true);
});

for (const text of ["#123", "123"]) {
  test(`AC2 "${text}" uses the direct read of that issue, not the search`, async () => {
    const { gh, j } = await search(world({ epics: [{ number: 123, title: "Direct" }] }), text);
    assert.deepEqual(j.epics, [{ number: 123, title: "Direct" }]);
    assert.ok(!gh.reads.some((c) => c.args.join(" ").includes("search(")));
    assert.ok(gh.reads.some((c) => c.args.join(" ").includes("issue(number: 123)")));
  });
}

test("AC2 a number that is not found, closed or without the label gives no hit", async () => {
  for (const epics of [[], [{ number: 7, open: false }], [{ number: 7, labels: ["type:bug"] }]]) {
    const { res, j } = await search(world({ epics }), "7");
    assert.equal(res.status, 200);
    assert.deepEqual(j.epics, []);
  }
  void notFound;
});

test("AC2 the text is validated: empty, 101 characters and control characters are 400 invalid and gh is not called", async () => {
  for (const q of ["", "   ", "x".repeat(101), "a\u0001b", "a\nb"]) {
    const { gh, res, j } = await search(world(), q);
    assert.equal(res.status, 400, JSON.stringify(q));
    assert.equal(j.code, "invalid");
    assert.equal(gh.log.length, 0);
  }
});

test("AC2 100 characters are accepted", async () => {
  const { res } = await search(world(), "x".repeat(100));
  assert.equal(res.status, 200);
});

test("AC2 the route is read only: POST, PUT and DELETE are 404 and nothing reaches gh", async () => {
  for (const method of ["POST", "PUT", "DELETE"]) {
    const { gh, app } = setup(world());
    const res = await app.request("/api/projects/story/epics?q=x", {
      method,
      headers: { ...H, Origin: ORIGIN, "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(res.status, 404, method);
    assert.equal(gh.log.length, 0);
  }
});

test("AC2 an unknown project is 404, and the answer is not cached", async () => {
  const { app } = setup(world());
  assert.equal((await app.request("/api/projects/nope/epics?q=x", { headers: H })).status, 404);
  const ok = await app.request("/api/projects/story/epics?q=x", { headers: H });
  assert.equal(ok.headers.get("Cache-Control"), "no-store");
});

test("AC2 a GitHub failure goes through the failure table without leaking output", async () => {
  const { res, j } = await search(world({ searchRead: () => gqlErr("FORBIDDEN") }), "shop");
  assert.equal(j.ok, false);
  assert.ok(res.status >= 400);
  assert.doesNotMatch(JSON.stringify(j), /SENTINEL|ghp_/);
});

test("AC2 the epics list read answer helper is a pure read (sanity)", () => {
  assert.match(epicsJson(world()), /issues/);
});
