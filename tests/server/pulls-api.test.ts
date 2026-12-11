// #39 AC1-AC6, AC10: pull request endpoints with a fake gh. Run: node --test tests/server/pulls-api.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createApp } from "../../src/server/app.ts";
import type { GhRunner } from "../../src/server/github/gh.ts";
import { createRegistry } from "../../src/server/registry.ts";
import { done, noGh } from "../helpers/gh.ts";
import {
  checkRun,
  detailJson,
  detailNode,
  detailNotFoundJson,
  listJson,
  prNode,
  pullsGh,
  repoNotFoundJson,
  statusCtx,
  withRollup,
} from "../helpers/pulls.ts";

const P = 5193;
const H = { Host: `127.0.0.1:${P}` };
const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "hq-pulls-")));
const REPO = "example-owner/example-repo";

function registry(folderExists = true) {
  const folder = path.join(base, `folder-${Math.random().toString(36).slice(2)}`);
  if (folderExists) fs.mkdirSync(folder);
  const file = path.join(base, `reg-${Math.random().toString(36).slice(2)}.json`);
  fs.writeFileSync(
    file,
    JSON.stringify([
      {
        id: "story",
        name: "Story",
        folder,
        repo: REPO,
        defaultBranch: "main",
        run: { url: "https://x.example/" },
        translations: "none",
      },
    ]),
  );
  return createRegistry(file);
}
const make = (gh: GhRunner, reg = registry()) =>
  createApp({ port: () => P, ui: async (c) => c.html("<h1>Headquarters</h1>"), registry: reg, gh });
const get = (app: ReturnType<typeof make>, p: string) => app.request(p, { headers: H });

type Pull = Record<string, unknown> & { number: number };
type Answer = { ok: true; pulls: Pull[]; hasMore: boolean };
const list = async (gh: GhRunner) => (await (await get(make(gh), "/api/projects/story/pulls")).json()) as Answer;
const listOf = (open: unknown[], merged: unknown[] = [], total = open.length) =>
  pullsGh(done(listJson(open, merged, total)));
const merged = (n: number, at: string) =>
  prNode({ number: n, state: "MERGED", mergedAt: at, updatedAt: at, url: `https://github.com/${REPO}/pull/${n}` });

test("AC2 maps every field of an open pull request", async () => {
  const gh = listOf([
    prNode({
      number: 7,
      title: "Hello",
      headRefName: "7-hello",
      labels: { nodes: [{ name: "needs:owner" }] },
      reviewDecision: "APPROVED",
      ...withRollup({ state: "SUCCESS" }),
      url: `https://github.com/${REPO}/pull/7`,
    }),
  ]);
  const res = await get(make(gh), "/api/projects/story/pulls");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const j = (await res.json()) as Answer;
  assert.equal(j.ok, true);
  assert.equal(j.hasMore, false);
  assert.deepEqual(j.pulls[0], {
    number: 7,
    title: "Hello",
    headBranch: "7-hello",
    author: "example-user",
    state: "open",
    createdAt: "2026-12-01T09:00:00Z",
    updatedAt: "2026-12-02T09:00:00Z",
    mergedAt: null,
    labels: ["needs:owner"],
    checks: "passing",
    review: "approved",
    url: `https://github.com/${REPO}/pull/7`,
  });
});

test("AC2 a draft is state draft, a merged one is state merged with its merge time", async () => {
  const j = await list(listOf([prNode({ number: 1, isDraft: true })], [merged(2, "2026-12-05T00:00:00Z")]));
  assert.equal(j.pulls.find((p) => p.number === 1)?.state, "draft");
  const m = j.pulls.find((p) => p.number === 2);
  assert.equal(m?.state, "merged");
  assert.equal(m?.mergedAt, "2026-12-05T00:00:00Z");
});

test("AC2 open first newest updated first, then merged newest merged first", async () => {
  const j = await list(
    listOf(
      [
        prNode({ number: 1, updatedAt: "2026-12-01T00:00:00Z" }),
        prNode({ number: 2, updatedAt: "2026-12-09T00:00:00Z" }),
        prNode({ number: 3, updatedAt: "2026-12-05T00:00:00Z" }),
      ],
      [merged(10, "2026-12-02T00:00:00Z"), merged(11, "2026-12-08T00:00:00Z")],
    ),
  );
  assert.deepEqual(
    j.pulls.map((p) => p.number),
    [2, 3, 1, 11, 10],
  );
});

test("AC2 review states: changes requested, review required, none", async () => {
  const j = await list(
    listOf([
      prNode({ number: 1, reviewDecision: "CHANGES_REQUESTED" }),
      prNode({ number: 2, reviewDecision: "REVIEW_REQUIRED" }),
      prNode({ number: 3, reviewDecision: null }),
    ]),
  );
  const by = (n: number) => j.pulls.find((p) => p.number === n)?.review;
  assert.equal(by(1), "changes-requested");
  assert.equal(by(2), "review-required");
  assert.equal(by(3), "none");
});

test("AC2 hasMore is true when more than 100 are open, false otherwise", async () => {
  const hundred = Array.from({ length: 100 }, (_, i) => prNode({ number: i + 1 }));
  const more = await list(listOf(hundred, [], 130));
  assert.equal(more.pulls.length, 100);
  assert.equal(more.hasMore, true);
  assert.equal((await list(listOf(hundred, [], 100))).hasMore, false);
});

test("AC2 the query asks for 100 open and 20 merged, never closed-unmerged, and nothing is listed beyond 20 merged", async () => {
  const gh = listOf([]);
  await get(make(gh), "/api/projects/story/pulls");
  const q = gh.log[0]?.args.join(" ") ?? "";
  assert.match(q, /first: ?100/);
  assert.match(q, /first: ?50/);
  assert.doesNotMatch(q, /first: ?20\b/);
  assert.match(q, /OPEN/);
  assert.match(q, /MERGED/);
  assert.doesNotMatch(q, /CLOSED/);
  const many = Array.from({ length: 25 }, (_, i) =>
    merged(i + 1, `2026-11-${String(i + 1).padStart(2, "0")}T00:00:00Z`),
  );
  assert.equal((await list(listOf([], many))).pulls.length, 20);
});

test("AC2 with more than 20 merged in non-merge order the 20 latest by mergedAt are returned, newest first", async () => {
  // 40 merged, numbers 1..40, merge day = a scrambled permutation of 1..40 (updated order differs from merge order)
  const day = (n: number) => ((n * 17) % 40) + 1;
  const all = Array.from({ length: 40 }, (_, i) => {
    const n = i + 1;
    const at = `2026-11-${String(day(n) <= 30 ? day(n) : day(n) - 30).padStart(2, "0")}T${day(n) <= 30 ? "00" : "12"}:00:00Z`;
    return merged(n, at);
  });
  const expected = [...all]
    .sort((a, b) => String(b.mergedAt).localeCompare(String(a.mergedAt)))
    .slice(0, 20)
    .map((p) => p.number);
  const j = await list(listOf([], all));
  assert.equal(j.pulls.length, 20);
  assert.deepEqual(
    j.pulls.map((p) => p.number),
    expected,
  );
});

test("AC2 an empty repository gives an empty list; a null author becomes ghost", async () => {
  assert.deepEqual(await list(listOf([])), { ok: true, pulls: [], hasMore: false });
  const j = await list(listOf([prNode({ author: null })]));
  assert.equal(j.pulls[0]?.author, "ghost");
});

// AC3: one test per outcome of the checks state.
const checksOf = async (rollup: unknown) =>
  (await list(listOf([prNode({ ...withRollup(rollup as never) })]))).pulls[0]?.checks;
const ctx = (...nodes: unknown[]) => ({ nodes });
test("AC3 any failing check gives failing", async () =>
  assert.equal(
    await checksOf({
      state: "FAILURE",
      contexts: ctx(checkRun("a", "SUCCESS"), checkRun("b", "FAILURE"), statusCtx("c", "PENDING")),
    }),
    "failing",
  ));
test("AC3 no failing but a pending check gives pending", async () =>
  assert.equal(
    await checksOf({ state: "PENDING", contexts: ctx(checkRun("a", "SUCCESS"), checkRun("b", null, "IN_PROGRESS")) }),
    "pending",
  ));
test("AC3 all passing gives passing", async () =>
  assert.equal(
    await checksOf({ state: "SUCCESS", contexts: ctx(checkRun("a", "SUCCESS"), statusCtx("c", "SUCCESS")) }),
    "passing",
  ));
test("AC3 a rollup with no checks gives none", async () =>
  assert.equal(await checksOf({ state: "EXPECTED", contexts: ctx() }), "none"));
test("AC3 a null rollup gives none", async () => assert.equal(await checksOf(null), "none"));
test("AC3 a missing rollup (no commit nodes) gives none", async () => {
  const j = await list(listOf([prNode({ commits: { nodes: [] } })]));
  assert.equal(j.pulls[0]?.checks, "none");
});

test("AC1 gh gets api graphql with -f values from the registry, ?repo= is ignored, nothing writes", async () => {
  const gh = listOf([]);
  await get(make(gh), "/api/projects/story/pulls?repo=evil/x");
  assert.equal(gh.log.length, 1);
  const a = gh.log[0]?.args as string[];
  assert.deepEqual(a.slice(0, 3), ["api", "graphql", "-f"]);
  assert.ok(a.includes("owner=example-owner") && a.includes("name=example-repo"));
  assert.ok(!a.join(" ").includes("evil"));
  assert.doesNotMatch(a.join(" "), /-X|--method|mutation/);
  assert.equal(gh.mutations.length, 0);
});

// ---- detail (AC4)
const detailGh = (pr: unknown | null) => pullsGh(done(listJson([])), done(detailJson(pr)));
type Detail = Pull & Record<string, unknown>;
const getDetail = async (pr: unknown) =>
  (await (await get(make(detailGh(pr)), "/api/projects/story/pulls/7")).json()) as { ok: true; pull: Detail };

test("AC4 detail has the list fields plus body, base branch, counts and each check", async () => {
  const j = await getDetail(
    detailNode({
      reviewDecision: "REVIEW_REQUIRED",
      ...withRollup({
        state: "FAILURE",
        contexts: ctx(checkRun("build", "SUCCESS"), checkRun("lint", "FAILURE"), statusCtx("ci", "PENDING")),
      }),
    }),
  );
  const p = j.pull;
  assert.equal(j.ok, true);
  assert.equal(p.number, 7);
  assert.equal(p.headBranch, "1-feature");
  assert.equal(p.baseBranch, "develop");
  assert.equal(p.body, "Body text");
  assert.equal(p.truncated, false);
  assert.equal(p.changedFiles, 3);
  assert.equal(p.additions, 10);
  assert.equal(p.deletions, 2);
  assert.equal(p.checks, "failing");
  assert.equal(p.review, "review-required");
  const checks = p.checkRuns as { name: string; result: string; url: string }[];
  assert.deepEqual(
    checks.map((c) => [c.name, c.result]),
    [
      ["build", "passing"],
      ["lint", "failing"],
      ["ci", "pending"],
    ],
  );
  assert.match(checks[1]?.url ?? "", /^https:\/\/github\.com\//);
});

test("AC4 a null body becomes an empty string", async () => {
  assert.equal((await getDetail(detailNode({ body: null }))).pull.body, "");
});

test("AC4 the number must be a positive integer, otherwise 400 without calling gh", async () => {
  const app = make(noGh);
  for (const n of ["0", "-1", "abc", "1.5", "1e3", "007x", "99999999999999999999"]) {
    assert.equal((await get(app, `/api/projects/story/pulls/${n}`)).status, 400, n);
  }
});

test("AC4 a pull request that does not exist (real GitHub NOT_FOUND shape) gives 404 with a plain message", async () => {
  const res = await get(
    make(pullsGh(done(listJson([])), done(detailNotFoundJson()))),
    "/api/projects/story/pulls/99999",
  );
  assert.equal(res.status, 404);
  const t = await res.text();
  assert.ok(t.length > 0 && !t.includes("example-owner") && !t.includes("graphql") && !t.includes("Could not resolve"));
});

test("AC4 a pull request answered as plain null data also gives 404", async () => {
  assert.equal((await get(make(detailGh(null)), "/api/projects/story/pulls/999")).status, 404);
});

test("AC4 when the repository itself is NOT_FOUND the answer stays 502 repo-not-found", async () => {
  const res = await get(make(pullsGh(done(listJson([])), done(repoNotFoundJson()))), "/api/projects/story/pulls/7");
  assert.equal(res.status, 502);
  assert.deepEqual(JSON.parse(await res.text()), { ok: false, code: "repo-not-found", message: M.notFound });
});

test("AC4 the detail query inlines the validated integer and passes no number variable through -f", async () => {
  const gh = detailGh(detailNode());
  await get(make(gh), "/api/projects/story/pulls/7");
  const a = gh.log[0]?.args as string[];
  assert.ok(isArgs(a));
  assert.ok(!a.some((x) => x.startsWith("number=")), "number must not be sent as a -f variable");
  assert.ok(a.includes("owner=example-owner") && a.includes("name=example-repo"));
  assert.ok(
    a.some((x) => /pullRequest\(number: 7\)/.test(x)),
    "query text must contain pullRequest(number: 7)",
  );
  assert.ok(!a.some((x) => /\$number/.test(x)), "query must not declare a $number variable");
});
function isArgs(a: string[]) {
  return a[0] === "api" && a[1] === "graphql";
}

// ---- failures (AC5), same words as #38
const WINPATH = ["C:", "Users", "someone"].join("\\");
const LEAK = `SENTINEL-ghp_x ${WINPATH} example-owner/example-repo`;
const M = {
  missing: "The GitHub CLI (gh) is not installed. Install it from https://cli.github.com, then try again.",
  login: "The GitHub CLI is not logged in. Run gh auth login in a terminal, then try again.",
  offline:
    "GitHub could not be reached (offline, or no answer within 30 seconds). Check the connection, then try again.",
  notFound: "The repository was not found on GitHub, or this GitHub account has no access to it.",
  rate: "GitHub's rate limit was reached. Wait a few minutes, then try again.",
  bad: "GitHub's answer could not be read (unexpected or too large).",
  failed: "GitHub could not be read. Try again later.",
};
const cases: [string, Parameters<typeof pullsGh>[0], number, string, string][] = [
  ["gh missing", { kind: "missing" }, 503, "gh-missing", M.missing],
  ["not logged in", done("", LEAK, 4), 503, "not-logged-in", M.login],
  ["timeout", { kind: "timeout" }, 504, "offline", M.offline],
  ["offline text", done("", `dial tcp: no such host ${LEAK}`, 1), 504, "offline", M.offline],
  ["repo not found", done("", `Could not resolve to a Repository ${LEAK}`, 1), 502, "repo-not-found", M.notFound],
  ["rate limit", done("", `API rate limit exceeded ${LEAK}`, 1), 503, "rate-limited", M.rate],
  ["not json", done(`not json ${LEAK}`), 502, "bad-output", M.bad],
  [
    "wrong shape",
    done(JSON.stringify({ data: { repository: { open: { totalCount: 1, nodes: [{ number: "x" }] } } } })),
    502,
    "bad-output",
    M.bad,
  ],
  ["too large", { kind: "too-large" }, 502, "bad-output", M.bad],
  ["other", done("", `boom ${LEAK}`, 1), 502, "failed", M.failed],
];
for (const [name, outcome, status, code, message] of cases) {
  for (const url of ["/api/projects/story/pulls", "/api/projects/story/pulls/7"]) {
    test(`AC5 ${name}: ${status} ${code} (${url.endsWith("7") ? "detail" : "list"})`, async () => {
      const res = await get(make(pullsGh(outcome, outcome)), url);
      assert.equal(res.status, status);
      const text = await res.text();
      assert.deepEqual(JSON.parse(text), { ok: false, code, message });
      for (const bad of ["SENTINEL", "ghp_", "Users", "example-owner", "example-repo", "graphql"]) {
        assert.ok(!text.includes(bad), `leaks ${bad}`);
      }
    });
  }
}

test("AC5 an unknown or invalid project id gives 404 and gh is not called", async () => {
  const app = make(noGh);
  for (const u of ["/api/projects/nope/pulls", "/api/projects/Bad_Id/pulls", "/api/projects/nope/pulls/1"]) {
    assert.equal((await get(app, u)).status, 404, u);
  }
});

test("AC5 a project whose folder is missing still works", async () => {
  const res = await get(make(listOf([prNode({ number: 9 })]), registry(false)), "/api/projects/story/pulls");
  assert.equal(res.status, 200);
  assert.equal(((await res.json()) as Answer).pulls[0]?.number, 9);
});

// ---- AC6
test("AC6 a 200,000 character description is cut at 50,000 with truncated true", async () => {
  const p = (await getDetail(detailNode({ body: "x".repeat(200_000) }))).pull;
  assert.equal((p.body as string).length, 50_000);
  assert.equal(p.truncated, true);
});
test("AC6 a description of exactly 50,000 characters is not cut", async () => {
  const p = (await getDetail(detailNode({ body: "y".repeat(50_000) }))).pull;
  assert.equal((p.body as string).length, 50_000);
  assert.equal(p.truncated, false);
});
test("AC6 output over the size cap gives the unparseable or too large message, no crash", async () => {
  const res = await get(make(pullsGh({ kind: "too-large" }, { kind: "too-large" })), "/api/projects/story/pulls/7");
  assert.equal(res.status, 502);
  assert.equal(((await res.json()) as { message: string }).message, M.bad);
});

// ---- AC10
test("AC10 PUT, PATCH, DELETE and POST give no success; a foreign Origin gives 403; gh is never called for them", async () => {
  const gh = listOf([]);
  const app = make(gh);
  for (const url of ["/api/projects/story/pulls", "/api/projects/story/pulls/7"]) {
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const res = await app.request(url, { method, headers: { ...H, Origin: `http://${H.Host}` } });
      assert.ok(res.status >= 400, `${method} ${url}`);
    }
    const foreign = await app.request(url, { headers: { ...H, Origin: "https://evil.example" } });
    assert.equal(foreign.status, 403);
  }
  assert.equal(gh.log.length, 0);
});
test("AC10 a request with a wrong Host is refused by the guard", async () => {
  const res = await make(noGh).request("/api/projects/story/pulls", { headers: { Host: "evil.example" } });
  assert.ok(res.status >= 400);
});
