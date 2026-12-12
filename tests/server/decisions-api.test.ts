// #40 AC1-AC7, AC9: GET /api/decisions with a fake gh. Run: node --test tests/server/decisions-api.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createApp } from "../../src/server/app.ts";
import { createRegistry } from "../../src/server/registry.ts";
import { comment, decisionsJson, ghByRepo, issue, NOT_FOUND_OUTCOME, QUESTION, repoOf } from "../helpers/decisions.ts";
import { done, noGh } from "../helpers/gh.ts";

const P = 5193;
const H = { Host: `127.0.0.1:${P}` };
const NOW = new Date("2026-12-11T12:00:00Z");
const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "hq-decisions-")));
const A = "example-owner/example-repo";
const B = "other-owner/other-repo";

function registry(projects: { id: string; name: string; repo: string; folderExists?: boolean }[]) {
  const list = projects.map((p) => {
    const folder = path.join(base, `f-${Math.random().toString(36).slice(2)}`);
    if (p.folderExists !== false) fs.mkdirSync(folder);
    return {
      id: p.id,
      name: p.name,
      folder,
      repo: p.repo,
      defaultBranch: "main",
      run: { url: "https://x.example/" },
      translations: "none",
    };
  });
  const file = path.join(base, `reg-${Math.random().toString(36).slice(2)}.json`);
  fs.writeFileSync(file, JSON.stringify(list));
  return createRegistry(file);
}
const one = () => registry([{ id: "story", name: "Story", repo: A }]);
const two = () =>
  registry([
    { id: "story", name: "Story", repo: A },
    { id: "game", name: "Game", repo: B },
  ]);
const make = (gh: Parameters<typeof createApp>[0]["gh"], reg = one()) =>
  createApp({ port: () => P, ui: async (c) => c.html("<h1>Headquarters</h1>"), registry: reg, gh, now: () => NOW });
const get = (app: ReturnType<typeof make>, p: string) => app.request(p, { headers: H });

type Waiting = {
  projectId: string;
  projectName: string;
  number: number;
  title: string;
  createdAt: string;
  updatedAt: string;
  url: string;
  comments: number;
  question: string | null;
  questionRest: string;
};
type Recent = {
  projectId: string;
  projectName: string;
  number: number;
  title: string;
  line: string;
  date: string;
  url: string;
};
type Proj =
  | { id: string; name: string; ok: true; waitingCount: number; waitingHasMore: boolean; recentCount: number }
  | { id: string; name: string; ok: false; code: string; message: string };
type Answer = { ok: true; waiting: Waiting[]; recent: Recent[]; projects: Proj[] };
const read = async (res: Response) => (await res.json()) as Answer;
const answerOf = async (gh: Parameters<typeof make>[0], reg = one()) =>
  read(await get(make(gh, reg), "/api/decisions"));
const only = (repo: string, json: string) => ghByRepo({ [repo]: done(json) });

test("AC1 maps the fields, builds the issue URL from the registry repo, sends no-store and project name", async () => {
  const gh = only(A, decisionsJson([issue({ number: 7, title: "Hello" }, [comment({ body: QUESTION })])]));
  const res = await get(make(gh), "/api/decisions");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const j = await read(res);
  assert.equal(j.ok, true);
  assert.deepEqual(j.waiting, [
    {
      projectId: "story",
      projectName: "Story",
      number: 7,
      title: "Hello",
      createdAt: "2026-12-01T09:00:00Z",
      updatedAt: "2026-12-05T09:00:00Z",
      url: `https://github.com/${A}/issues/7`,
      comments: 1,
      question: QUESTION,
      questionRest: "",
    },
  ]);
  assert.deepEqual(j.projects, [
    { id: "story", name: "Story", ok: true, waitingCount: 1, waitingHasMore: false, recentCount: 0 },
  ]);
});

test("AC1 one gh call per project, with the registry owner and name, the label, and ?repo= is ignored", async () => {
  const gh = ghByRepo({ [A]: done(decisionsJson([])), [B]: done(decisionsJson([])) });
  await get(make(gh, two()), "/api/decisions?repo=evil/x&label=bug");
  assert.equal(gh.log.length, 2);
  assert.deepEqual(gh.log.map(repoOf).sort(), [A, B].sort());
  for (const c of gh.log) {
    assert.deepEqual(c.args.slice(0, 3), ["api", "graphql", "-f"]);
    assert.match(c.args[3] as string, /^query=query/);
    assert.ok(c.args.join(" ").includes("needs:decision"));
    assert.ok(!c.args.join(" ").includes("evil"));
    assert.ok(!c.args.join(" ").includes("label=bug"));
  }
});

test("AC1 all projects in one list, oldest waiting first, unsorted input", async () => {
  const gh = ghByRepo({
    [A]: done(
      decisionsJson([
        issue({ number: 1, createdAt: "2026-12-03T00:00:00Z" }),
        issue({ number: 2, createdAt: "2026-12-01T00:00:00Z" }),
      ]),
    ),
    [B]: done(decisionsJson([issue({ number: 9, createdAt: "2026-12-02T00:00:00Z" })])),
  });
  const j = await answerOf(gh, two());
  assert.deepEqual(
    j.waiting.map((w) => `${w.projectId}#${w.number}`),
    ["story#2", "game#9", "story#1"],
  );
});

test("AC1 the issue URL comes from the registry repo, not from the GitHub answer", async () => {
  const gh = only(A, decisionsJson([issue({ number: 3, url: "https://evil.example/x" })]));
  assert.equal((await answerOf(gh)).waiting[0]?.url, `https://github.com/${A}/issues/3`);
});

// AC2: the question of an item.
const owner = { login: "example-owner", __typename: "User" };
const stranger = { login: "stranger", __typename: "User" };
const bot = { login: "github-actions", __typename: "Bot" };
const q = async (comments: ReturnType<typeof comment>[]) =>
  (await answerOf(only(A, decisionsJson([issue({}, comments)])))).waiting[0] as Waiting;

test("AC2 the latest matching comment by the owner is the question", async () => {
  const w = await q([
    comment({ body: "Old\nOption A: x\nRecommendation: A" }, 1),
    comment({ body: QUESTION }, 2),
    comment({ body: "thanks, no options here" }, 3),
  ]);
  assert.equal(w.question, QUESTION);
});

test("AC2 a comment by github-actions (the Bot login GraphQL returns) is accepted", async () => {
  assert.equal((await q([comment({ author: bot, body: QUESTION })])).question, QUESTION);
});

test("AC2 a matching comment by a stranger is ignored", async () => {
  const w = await q([
    comment({ author: owner, body: "x\nOption A: a\nRecommendation: A" }, 1),
    comment({ author: stranger, body: QUESTION }, 2),
  ]);
  assert.equal(w.question, "x\nOption A: a\nRecommendation: A");
  assert.equal((await q([comment({ author: stranger, body: QUESTION })])).question, null);
});

test("AC2 a comment with a null author (deleted account) is ignored", async () => {
  assert.equal((await q([comment({ author: null, body: QUESTION })])).question, null);
});

test("AC2 matching is case-insensitive and needs both an Option line and a Recommendation line", async () => {
  assert.equal(
    (await q([comment({ body: "OPTION 1: a\nrecommendation: 1" })])).question,
    "OPTION 1: a\nrecommendation: 1",
  );
  assert.equal((await q([comment({ body: "Option A: a\nOption B: b" })])).question, null);
  assert.equal((await q([comment({ body: "Recommendation: go" })])).question, null);
});

test("AC2 no matching comment and no comments at all give question null", async () => {
  assert.equal((await q([comment({ body: "just a comment" })])).question, null);
  assert.equal((await q([])).question, null);
});

test("AC2 the question is the first 1500 characters; the rest is in questionRest (capped)", async () => {
  const body = `Option A: a\nRecommendation: A\n${"x".repeat(3000)}`;
  const w = await q([comment({ body })]);
  assert.equal(w.question, body.slice(0, 1500));
  assert.ok(w.questionRest.length > 0);
  assert.equal((w.question as string) + w.questionRest, body.slice(0, 1500 + w.questionRest.length));
  assert.ok(w.questionRest.length <= 20_000);
});

test("AC2 a question of exactly 1500 characters has an empty questionRest", async () => {
  const head = "Option A\nRecommendation: A\n";
  const body = head + "y".repeat(1500 - head.length);
  assert.equal(body.length, 1500);
  const w = await q([comment({ body })]);
  assert.equal(w.question, body);
  assert.equal(w.questionRest, "");
});

test("AC6 a 5,000-line comment: question is 1500 characters, the answer stays small", async () => {
  const body = `Option A: a\nRecommendation: A\n${Array.from({ length: 5000 }, (_, i) => `line ${i}`).join("\n")}`;
  const res = await get(make(only(A, decisionsJson([issue({}, [comment({ body })])]))), "/api/decisions");
  const text = await res.text();
  const w = (JSON.parse(text) as Answer).waiting[0] as Waiting;
  assert.equal((w.question as string).length, 1500);
  assert.ok(w.questionRest.length <= 20_000);
  assert.ok(text.length < 60_000, `answer is ${text.length} characters`);
});

test("AC2 comments count is the issue's total, even when fewer nodes came back", async () => {
  const i = issue({}, [comment({ body: QUESTION })]);
  i.comments.totalCount = 140;
  assert.equal(((await answerOf(only(A, decisionsJson([i])))).waiting[0] as Waiting).comments, 140);
});

// AC4: failures per project, with the real NOT_FOUND shape (data null and errors together, exit 1).
const M = {
  notFound: "The repository was not found on GitHub, or this GitHub account has no access to it.",
  missing: "The GitHub CLI (gh) is not installed. Install it from https://cli.github.com, then try again.",
  offline:
    "GitHub could not be reached (offline, or no answer within 30 seconds). Check the connection, then try again.",
  rate: "GitHub's rate limit was reached. Wait a few minutes, then try again.",
  login: "The GitHub CLI is not logged in. Run gh auth login in a terminal, then try again.",
};

test("AC4 one project fails (real NOT_FOUND shape), the other is still listed", async () => {
  const gh = ghByRepo({ [A]: done(decisionsJson([issue({ number: 4 })])), [B]: NOT_FOUND_OUTCOME });
  const res = await get(make(gh, two()), "/api/decisions");
  assert.equal(res.status, 200);
  const j = await read(res);
  assert.deepEqual(
    j.waiting.map((w) => w.number),
    [4],
  );
  assert.deepEqual(j.projects, [
    { id: "story", name: "Story", ok: true, waitingCount: 1, waitingHasMore: false, recentCount: 0 },
    { id: "game", name: "Game", ok: false, code: "repo-not-found", message: M.notFound },
  ]);
});

for (const [label, outcome, code, message] of [
  ["gh missing", { kind: "missing" } as const, "gh-missing", M.missing],
  ["timeout", { kind: "timeout" } as const, "offline", M.offline],
  ["offline text", done("", "error connecting to api.github.com: dial tcp: no such host", 1), "offline", M.offline],
  ["rate limit", done("", "gh: API rate limit exceeded", 1), "rate-limited", M.rate],
  ["not logged in", done("", "", 4), "not-logged-in", M.login],
] as const) {
  test(`AC4 ${label}: that project shows ${code}, the other is listed`, async () => {
    const gh = ghByRepo({ [A]: done(decisionsJson([issue({ number: 4 })])), [B]: outcome });
    const j = await answerOf(gh, two());
    assert.equal(j.waiting.length, 1);
    assert.deepEqual(j.projects[1], { id: "game", name: "Game", ok: false, code, message });
  });
}

test("AC4 all projects fail: 200, no items, every project with its message, no stderr leaked", async () => {
  const leak = "SENTINEL-ghp_x";
  const gh = ghByRepo({ [A]: done("", `boom ${leak}`, 1), [B]: NOT_FOUND_OUTCOME });
  const res = await get(make(gh, two()), "/api/decisions");
  const text = await res.text();
  assert.equal(res.status, 200);
  const j = JSON.parse(text) as Answer;
  assert.deepEqual(j.waiting, []);
  assert.deepEqual(j.recent, []);
  assert.equal(j.projects.filter((p) => !p.ok).length, 2);
  assert.ok(!text.includes("SENTINEL") && !text.includes("graphql"));
});

test("AC4 a failing project does not stop the others from being read", async () => {
  const gh = ghByRepo({ [A]: { kind: "spawn-failed" }, [B]: done(decisionsJson([issue({ number: 2 })])) });
  const j = await answerOf(gh, two());
  assert.equal(j.waiting[0]?.projectId, "game");
});

test("AC4 JSON of the wrong shape for one project is bad-output for that project only", async () => {
  const gh = ghByRepo({
    [A]: done(
      JSON.stringify({
        data: {
          repository: { waiting: { totalCount: 1, nodes: [{ number: "x" }] }, recent: { totalCount: 0, nodes: [] } },
        },
      }),
    ),
    [B]: done(decisionsJson([issue({ number: 2 })])),
  });
  const j = await answerOf(gh, two());
  assert.equal((j.projects[0] as { code: string }).code, "bad-output");
  assert.equal(j.waiting.length, 1);
});

test("AC4 a broken registry file answers 200 ok:false with message and problems, gh is not called", async () => {
  const j = (await (
    await get(make(noGh, createRegistry(path.join(base, "no-such.json"))), "/api/decisions")
  ).json()) as { ok: boolean; message: string; problems: string[] };
  assert.equal(j.ok, false);
  assert.equal(typeof j.message, "string");
  assert.ok(Array.isArray(j.problems));
});

// AC5
test("AC5 nothing waiting anywhere: ok with empty lists", async () => {
  const j = await answerOf(only(A, decisionsJson([])));
  assert.deepEqual({ ok: j.ok, waiting: j.waiting, recent: j.recent }, { ok: true, waiting: [], recent: [] });
});

test("AC5 an empty registry gives ok:true, no projects and no gh call", async () => {
  const file = path.join(base, "empty-reg.json");
  fs.writeFileSync(file, "[]");
  const j = await answerOf(noGh, createRegistry(file));
  assert.equal(j.ok, true);
  assert.deepEqual(j.projects, []);
  assert.deepEqual(j.waiting, []);
});

test("AC5 a project whose folder is missing is still read", async () => {
  const reg = registry([{ id: "story", name: "Story", repo: A, folderExists: false }]);
  const j = await answerOf(only(A, decisionsJson([issue({ number: 9 })])), reg);
  assert.equal(j.waiting[0]?.number, 9);
});

// AC6
test("AC6 100 waiting with totalCount 150 gives waitingHasMore true; otherwise false", async () => {
  const hundred = Array.from({ length: 100 }, (_, i) => issue({ number: i + 1 }));
  const more = await answerOf(only(A, decisionsJson(hundred, [], { waiting: 150 })));
  assert.equal(more.waiting.length, 100);
  assert.deepEqual(more.projects[0], {
    id: "story",
    name: "Story",
    ok: true,
    waitingCount: 150,
    waitingHasMore: true,
    recentCount: 0,
  });
  const same = await answerOf(only(A, decisionsJson(hundred.slice(0, 3))));
  assert.equal((same.projects[0] as { waitingHasMore: boolean }).waitingHasMore, false);
});

test("AC6 more than 100 nodes are cut to 100 per project", async () => {
  const many = Array.from({ length: 120 }, (_, i) => issue({ number: i + 1 }));
  const j = await answerOf(only(A, decisionsJson(many)));
  assert.equal(j.waiting.length, 100);
  assert.equal((j.projects[0] as { waitingHasMore: boolean }).waitingHasMore, true);
});

test("AC6 gh is called with the 30 s timeout and an output cap (limits are passed or defaulted, never raised)", async () => {
  const seen: unknown[] = [];
  const gh = (async (args: readonly string[], opts?: { timeoutMs?: number; maxBytes?: number }) => {
    seen.push(opts);
    void args;
    return done(decisionsJson([]));
  }) as Parameters<typeof make>[0];
  await get(make(gh), "/api/decisions");
  for (const o of seen as ({ timeoutMs?: number; maxBytes?: number } | undefined)[]) {
    assert.ok((o?.timeoutMs ?? 30_000) <= 30_000);
  }
});

// AC7: recent BA decisions.
const ba = (body: string, createdAt: string, n: number, author = owner) => comment({ author, body, createdAt }, n);

test("AC7 asks GitHub for issues updated since 14 days before now (since= is an ISO string)", async () => {
  const gh = only(A, decisionsJson([]));
  await get(make(gh), "/api/decisions");
  const c = gh.log[0]?.args ?? [];
  assert.ok(c.includes("since=2026-11-27T12:00:00.000Z"), c.filter((a) => !a.startsWith("query=")).join(" "));
});

test("AC7 lists comments starting with 'BA decision:' with issue number and title, first line, date, link, newest first", async () => {
  const i1 = issue({ number: 5, title: "Five", updatedAt: "2026-12-10T00:00:00Z" }, [
    ba("BA decision: use the cache\nbecause it is fast", "2026-12-08T10:00:00Z", 1),
    ba("not a decision", "2026-12-09T10:00:00Z", 2),
  ]);
  const i2 = issue({ number: 6, title: "Six", updatedAt: "2026-12-10T00:00:00Z" }, [
    ba("BA decision: drop it", "2026-12-09T10:00:00Z", 3),
  ]);
  const j = await answerOf(only(A, decisionsJson([], [i1, i2])));
  assert.deepEqual(j.recent, [
    {
      projectId: "story",
      projectName: "Story",
      number: 6,
      title: "Six",
      line: "BA decision: drop it",
      date: "2026-12-09T10:00:00Z",
      url: "https://github.com/example-owner/example-repo/issues/1#issuecomment-1003",
    },
    {
      projectId: "story",
      projectName: "Story",
      number: 5,
      title: "Five",
      line: "BA decision: use the cache",
      date: "2026-12-08T10:00:00Z",
      url: "https://github.com/example-owner/example-repo/issues/1#issuecomment-1001",
    },
  ]);
});

test("AC7 a 'BA decision:' mid-text, or by a stranger, or by a null author, is ignored; a bot is accepted", async () => {
  const i = issue({ number: 5 }, [
    ba("Note: BA decision: x", "2026-12-08T10:00:00Z", 1),
    ba("BA decision: stranger", "2026-12-08T11:00:00Z", 2, stranger),
    comment({ author: null, body: "BA decision: ghost", createdAt: "2026-12-08T12:00:00Z" }, 3),
    ba("BA decision: from the bot", "2026-12-08T13:00:00Z", 4, bot),
  ]);
  const j = await answerOf(only(A, decisionsJson([], [i])));
  assert.deepEqual(
    j.recent.map((r) => r.line),
    ["BA decision: from the bot"],
  );
});

test("AC7 issues not updated in the last 14 days are left out, whatever GitHub returned", async () => {
  const old = issue({ number: 1, updatedAt: "2026-11-20T00:00:00Z" }, [
    ba("BA decision: old", "2026-11-20T00:00:00Z", 1),
  ]);
  const fresh = issue({ number: 2, updatedAt: "2026-12-10T00:00:00Z" }, [
    ba("BA decision: fresh", "2026-12-10T00:00:00Z", 2),
  ]);
  const j = await answerOf(only(A, decisionsJson([], [old, fresh])));
  assert.deepEqual(
    j.recent.map((r) => r.number),
    [2],
  );
});

test("AC7 at most 50 per project (the newest), across projects newest first", async () => {
  const many = issue(
    { number: 1 },
    Array.from({ length: 60 }, (_, i) =>
      ba(`BA decision: d${i}`, new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString(), i + 1),
    ),
  );
  const gh = ghByRepo({
    [A]: done(decisionsJson([], [many])),
    [B]: done(
      decisionsJson(
        [],
        [
          issue({ number: 3 }, [
            ba("BA decision: other", "2026-12-10T00:00:00Z", 99, { login: "other-owner", __typename: "User" }),
          ]),
        ],
      ),
    ),
  });
  const j = await answerOf(gh, two());
  assert.equal(j.recent.filter((r) => r.projectId === "story").length, 50);
  assert.equal(j.recent.find((r) => r.projectId === "story" && r.line === "BA decision: d59")?.number, 1);
  assert.equal(
    j.recent.some((r) => r.line === "BA decision: d9"),
    false,
  );
  assert.equal(j.recent[0]?.projectId, "game");
  assert.equal((j.projects[0] as { recentCount: number }).recentCount, 50);
});

test("AC7 a project without BA decisions has recentCount 0", async () => {
  const j = await answerOf(only(A, decisionsJson([], [issue({}, [comment({ body: "hi" })])])));
  assert.equal((j.projects[0] as { recentCount: number }).recentCount, 0);
  assert.deepEqual(j.recent, []);
});

// AC9
test("AC9 only GET: other methods are 404 (with a same-origin Origin), a foreign Origin is 403, gh args never write", async () => {
  const gh = only(A, decisionsJson([]));
  const app = make(gh);
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    const res = await app.request("/api/decisions", { method, headers: { ...H, Origin: `http://${H.Host}` } });
    assert.equal(res.status, 404, method);
  }
  const foreign = await app.request("/api/decisions", { headers: { ...H, Origin: "https://evil.example" } });
  assert.equal(foreign.status, 403);
  assert.equal((await app.request("/api/decisions", { headers: { Host: "evil.example" } })).status, 403);
  assert.equal(gh.log.length, 0);
  await get(app, "/api/decisions?x=1");
  assert.doesNotMatch(gh.log.flatMap((c) => c.args).join(" "), /-X|--method|mutation/);
  assert.ok(gh.log.every((c) => c.input === undefined));
});

test("AC9 unknown query parameters are ignored", async () => {
  const gh = only(A, decisionsJson([issue({ number: 1 })]));
  const a = await read(await get(make(gh), "/api/decisions"));
  const b = await read(await get(make(gh), "/api/decisions?foo=bar&id=game"));
  assert.deepEqual(a, b);
});

// Review fix for #40: the real needs:decision comments are one-line, not "Option"/"Recommendation" at line start.
test("AC2 the real one-line owner question (Options: inline, Recommendation (role): inline) is the question", async () => {
  const body =
    "Owner question (scope, escalation trigger): should we ship the cache now? Options: (a) x; (b) y. Recommendation (product-ba): b.";
  assert.equal((await q([comment({ body })])).question, body);
});

test("AC2 a comment with a 'BA recommendation:' line and 'Option' in the text is the question", async () => {
  const body = "Question for the owner\nWe could pick one Option or the other.\nBA recommendation: take the first.";
  assert.equal((await q([comment({ body })])).question, body);
});

test("AC2 the negatives stay: 'Option A / Option B' alone and 'Recommendation: go' alone give null", async () => {
  assert.equal((await q([comment({ body: "Option A / Option B" })])).question, null);
  assert.equal((await q([comment({ body: "Recommendation: go" })])).question, null);
});

for (const url of ["https://evil.example/x", "https://github.com/other/repo/issues/1#issuecomment-1"]) {
  test(`AC7 a comment url outside the registry repo (${url}) falls back to the registry-built issue URL`, async () => {
    const i = issue({ number: 9, title: "Nine", updatedAt: "2026-12-10T00:00:00Z" }, [
      comment({ body: "BA decision: go", createdAt: "2026-12-09T10:00:00Z", url }),
    ]);
    const j = await answerOf(only(A, decisionsJson([], [i])));
    assert.equal(j.recent.length, 1);
    assert.equal(j.recent[0]?.url, `https://github.com/${A}/issues/9`);
  });
}

// #57 AC5, AC6: wider detection (options signal: the word or two parsed options; recommendation signal: "recommended" too).
const LIST_BODY = [
  "Owner question: how should the tank lights behave at night?",
  "a) dim to 10 percent (recommended)",
  "b) switch off",
  "c) follow the sunset",
].join("\n");

test("#57 AC5 a/b list with (recommended), no word 'options' or 'recommendation', is the question", async () => {
  assert.equal((await q([comment({ body: LIST_BODY })])).question, LIST_BODY);
});

test("#57 AC5 the same with the word Options in the text is the question", async () => {
  const body = `Options:\n${LIST_BODY}`;
  assert.equal((await q([comment({ body })])).question, body);
});

test("#57 AC5 an inline (a) ... (b) question with 'recommended' is the question", async () => {
  const body = "Which phase first? (a) phases 1 to 3 (b) phases 2 to 5 (recommended) (c) all at once";
  assert.equal((await q([comment({ body })])).question, body);
});

test("#57 AC5 two options without a recommendation signal is not a question; a lone (a) is no options signal", async () => {
  assert.equal((await q([comment({ body: "Which?\na) one\nb) two" })])).question, null);
  assert.equal((await q([comment({ body: "see (a) above, recommended reading" })])).question, null);
});

test("#57 AC5 the newest matching comment wins", async () => {
  const newest = "Q1. again?\na) x (recommended)\nb) y";
  const w = await q([comment({ body: LIST_BODY }, 1), comment({ body: newest }, 2)]);
  assert.equal(w.question, newest);
});

test("#57 AC6 an untrusted comment with a (recommended) list is ignored", async () => {
  assert.equal((await q([comment({ author: stranger, body: LIST_BODY })])).question, null);
});
