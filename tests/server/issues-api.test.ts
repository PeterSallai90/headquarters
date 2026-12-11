// #38 AC1-AC4, AC9: GET /api/projects/:id/issues with a fake gh. Run: node --test tests/server/issues-api.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createApp } from "../../src/server/app.ts";
import { createRegistry } from "../../src/server/registry.ts";
import { done, type FakeGh, fakeGh, issuesJson, node, noGh } from "../helpers/gh.ts";

const P = 5192;
const H = { Host: `127.0.0.1:${P}` };
const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "hq-issues-")));
const REPO = "example-owner/example-repo";

function registry(over: Record<string, unknown> = {}, folderExists = true) {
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
        ...over,
      },
    ]),
  );
  return createRegistry(file);
}
const make = (gh: FakeGh | typeof noGh, reg = registry()) =>
  createApp({ port: () => P, ui: async (c) => c.html("<h1>Headquarters</h1>"), registry: reg, gh });
const get = (app: ReturnType<typeof make>, p: string) => app.request(p, { headers: H });

type Issue = {
  number: number;
  title: string;
  labels: string[];
  milestone: string | null;
  author: string;
  createdAt: string;
  updatedAt: string;
  url: string;
};
type Answer = { ok: true; issues: Issue[]; hasMore: boolean };

test("AC2 maps the fields, builds the URL from the registry repo and sends no-store", async () => {
  const gh = fakeGh(
    done(issuesJson([node({ number: 7, title: "Hello", labels: { nodes: [{ name: "bug" }, { name: "ui" }] } })])),
  );
  const res = await get(make(gh), "/api/projects/story/issues");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const j = (await res.json()) as Answer;
  assert.deepEqual(j, {
    ok: true,
    hasMore: false,
    issues: [
      {
        number: 7,
        title: "Hello",
        labels: ["bug", "ui"],
        milestone: "M1 Cockpit",
        author: "example-user",
        createdAt: "2026-12-01T09:00:00Z",
        updatedAt: "2026-12-02T09:00:00Z",
        url: `https://github.com/${REPO}/issues/7`,
      },
    ],
  });
});

test("AC2 unsorted input comes back newest updated first", async () => {
  const gh = fakeGh(
    done(
      issuesJson([
        node({ number: 1, updatedAt: "2026-12-01T00:00:00Z" }),
        node({ number: 2, updatedAt: "2026-12-05T00:00:00Z" }),
        node({ number: 3, updatedAt: "2026-12-03T00:00:00Z" }),
      ]),
    ),
  );
  const j = (await (await get(make(gh), "/api/projects/story/issues")).json()) as Answer;
  assert.deepEqual(
    j.issues.map((i) => i.number),
    [2, 3, 1],
  );
});

test("AC2 hasMore is true when totalCount exceeds the issues returned, false otherwise", async () => {
  const hundred = Array.from({ length: 100 }, (_, i) => node({ number: i + 1 }));
  const more = (await (
    await get(make(fakeGh(done(issuesJson(hundred, 150)))), "/api/projects/story/issues")
  ).json()) as Answer;
  assert.equal(more.issues.length, 100);
  assert.equal(more.hasMore, true);
  const three = Array.from({ length: 3 }, (_, i) => node({ number: i + 1 }));
  const same = (await (
    await get(make(fakeGh(done(issuesJson(three, 3)))), "/api/projects/story/issues")
  ).json()) as Answer;
  assert.equal(same.hasMore, false);
});

test("AC2 empty repo gives an empty list", async () => {
  const j = (await (await get(make(fakeGh(done(issuesJson([])))), "/api/projects/story/issues")).json()) as Answer;
  assert.deepEqual(j, { ok: true, issues: [], hasMore: false });
});

test("AC2 null milestone and null author are handled (author becomes ghost)", async () => {
  const gh = fakeGh(done(issuesJson([node({ milestone: null, author: null, labels: { nodes: [] } })])));
  const j = (await (await get(make(gh), "/api/projects/story/issues")).json()) as Answer;
  assert.equal(j.issues[0]?.milestone, null);
  assert.equal(j.issues[0]?.author, "ghost");
  assert.deepEqual(j.issues[0]?.labels, []);
});

test("AC1 gh gets api graphql with -f values, the registry owner and name, and ?repo= is ignored", async () => {
  const gh = fakeGh(done(issuesJson([])));
  await get(make(gh), "/api/projects/story/issues?repo=evil/x");
  assert.equal(gh.calls.length, 1);
  const a = gh.calls[0] as string[];
  assert.deepEqual(a.slice(0, 3), ["api", "graphql", "-f"]);
  assert.match(a[3] as string, /^query=query/);
  assert.deepEqual(a.slice(4), ["-f", "owner=example-owner", "-f", "name=example-repo"]);
  assert.ok(!a.join(" ").includes("evil"));
});

test("AC2 ?label=bug uses the label query and passes label=bug as one -f value", async () => {
  const gh = fakeGh(done(issuesJson([])));
  await get(make(gh), "/api/projects/story/issues?label=bug");
  const a = gh.calls[0] as string[];
  assert.ok(a.includes("label=bug"));
  assert.equal(a[a.indexOf("label=bug") - 1], "-f");
  assert.match(a[3] as string, /\$label/);
});

test("AC2 a label with spaces and shell characters stays one element", async () => {
  const gh = fakeGh(done(issuesJson([])));
  await get(make(gh), `/api/projects/story/issues?label=${encodeURIComponent("good first & x;y")}`);
  assert.ok((gh.calls[0] as string[]).includes("label=good first & x;y"));
});

test("AC2 an empty label means no filter", async () => {
  const gh = fakeGh(done(issuesJson([])));
  await get(make(gh), "/api/projects/story/issues?label=");
  const a = gh.calls[0] as string[];
  assert.ok(!a.some((x) => x.startsWith("label=")));
  assert.doesNotMatch(a[3] as string, /\$label/);
});

test("AC2 a 51-character label and a control character give 400 without calling gh", async () => {
  const app = make(noGh);
  const long = await get(app, `/api/projects/story/issues?label=${"a".repeat(51)}`);
  assert.equal(long.status, 400);
  assert.equal(await long.text(), "Invalid label");
  assert.equal((await get(app, "/api/projects/story/issues?label=a%00b")).status, 400);
  assert.equal((await get(app, "/api/projects/story/issues?label=a%0Ab")).status, 400);
});

test("AC2 a 50-character label is accepted", async () => {
  const gh = fakeGh(done(issuesJson([])));
  assert.equal((await get(make(gh), `/api/projects/story/issues?label=${"a".repeat(50)}`)).status, 200);
});

// AC3: one test per failure; the body never leaks stderr, paths, the repo name or the command.
const WINPATH = ["C:", "Users", "someone"].join("\\");
const LEAK = `SENTINEL-ghp_x ${WINPATH} example-owner/example-repo`;
async function failure(outcome: Parameters<typeof fakeGh>[0], status: number, code: string, message: string) {
  const res = await get(make(fakeGh(outcome)), "/api/projects/story/issues");
  assert.equal(res.status, status);
  const text = await res.text();
  assert.deepEqual(JSON.parse(text), { ok: false, code, message });
  for (const bad of ["SENTINEL", "ghp_", "Users\\\\someone", "example-owner", "example-repo", "graphql"]) {
    assert.ok(!text.includes(bad), `leaks ${bad}`);
  }
}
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

test("AC3 gh not installed: 503 gh-missing", () => failure({ kind: "missing" }, 503, "gh-missing", M.missing));
test("AC3 not logged in (exit code 4): 503 not-logged-in", () =>
  failure(done("", LEAK, 4), 503, "not-logged-in", M.login));
test("AC3 not logged in (HTTP 401 text): 503 not-logged-in", () =>
  failure(done("", `gh: Bad credentials (HTTP 401) ${LEAK}`, 1), 503, "not-logged-in", M.login));
test("AC3 timeout: 504 offline", () => failure({ kind: "timeout" }, 504, "offline", M.offline));
test("AC3 connection error text: 504 offline", () =>
  failure(
    done("", `error connecting to api.github.com: dial tcp: no such host ${LEAK}`, 1),
    504,
    "offline",
    M.offline,
  ));
test("AC3 repo not found with the real gh line: 502 repo-not-found", () =>
  failure(
    done(
      "",
      `gh: Could not resolve to a Repository with the name 'example-owner/example-repo'. SENTINEL-ghp_x ${WINPATH}`,
      1,
    ),
    502,
    "repo-not-found",
    M.notFound,
  ));
test("AC3 rate limit: 503 rate-limited", () =>
  failure(done("", `gh: API rate limit exceeded ${LEAK}`, 1), 503, "rate-limited", M.rate));
test("AC3 GraphQL RATE_LIMITED error with exit 0: 503 rate-limited", () =>
  failure(done(JSON.stringify({ errors: [{ type: "RATE_LIMITED", message: LEAK }] })), 503, "rate-limited", M.rate));
test("AC3 GraphQL NOT_FOUND error with exit 0: 502 repo-not-found", () =>
  failure(done(JSON.stringify({ errors: [{ type: "NOT_FOUND", message: LEAK }] })), 502, "repo-not-found", M.notFound));
test("AC3 output that is not JSON: 502 bad-output", () => failure(done(`not json ${LEAK}`), 502, "bad-output", M.bad));
test("AC3 JSON of the wrong shape: 502 bad-output", () =>
  failure(
    done(JSON.stringify({ data: { repository: { issues: { totalCount: 1, nodes: [{ number: "x" }] } } } })),
    502,
    "bad-output",
    M.bad,
  ));
test("AC3 output over the size cap: 502 bad-output", () => failure({ kind: "too-large" }, 502, "bad-output", M.bad));
test("AC3 anything else: 502 failed", () => failure(done("", `boom ${LEAK}`, 1), 502, "failed", M.failed));
test("AC3 spawn error: 502 failed", () => failure({ kind: "spawn-failed" }, 502, "failed", M.failed));

test("AC3 the server log gets the code only, no stderr", async () => {
  const lines: string[] = [];
  const orig = console.warn;
  console.warn = (...a: unknown[]) => void lines.push(a.join(" "));
  try {
    await get(make(fakeGh(done("", `boom ${LEAK}`, 1))), "/api/projects/story/issues");
  } finally {
    console.warn = orig;
  }
  assert.ok(lines.some((l) => l.includes("failed")));
  assert.ok(!lines.join("\n").includes("SENTINEL"));
});

test("AC4 an unknown id and an invalid id give 404 and gh is not called", async () => {
  const app = make(noGh);
  assert.equal((await get(app, "/api/projects/nope/issues")).status, 404);
  assert.equal((await get(app, "/api/projects/Bad_Id/issues")).status, 404);
});

test("AC4 a project whose folder is missing still lists issues", async () => {
  const gh = fakeGh(done(issuesJson([node({ number: 9 })])));
  const res = await get(make(gh, registry({}, false)), "/api/projects/story/issues");
  assert.equal(res.status, 200);
  assert.equal(((await res.json()) as Answer).issues[0]?.number, 9);
});

test("AC4 a missing registry file answers 200 ok:false with message and problems", async () => {
  const reg = createRegistry(path.join(base, "no-such.json"));
  const res = await get(make(noGh, reg), "/api/projects/story/issues");
  assert.equal(res.status, 200);
  const j = (await res.json()) as { ok: boolean; message: string; problems: string[] };
  assert.equal(j.ok, false);
  assert.equal(typeof j.message, "string");
  assert.ok(Array.isArray(j.problems));
});

test("AC9 PUT, PATCH and DELETE give 404 (POST is the #42 write route: without Origin it is 403), a foreign Origin gives 403, and gh args never write", async () => {
  const gh = fakeGh(done(issuesJson([])));
  const app = make(gh);
  for (const method of ["PUT", "PATCH", "DELETE"]) {
    const res = await app.request("/api/projects/story/issues", {
      method,
      headers: { ...H, Origin: `http://${H.Host}` },
    });
    assert.equal(res.status, 404, method);
  }
  assert.equal((await app.request("/api/projects/story/issues", { method: "POST", headers: H })).status, 403);
  const foreign = await app.request("/api/projects/story/issues", {
    headers: { ...H, Origin: "https://evil.example" },
  });
  assert.equal(foreign.status, 403);
  assert.equal(gh.calls.length, 0);
  await get(app, "/api/projects/story/issues?label=bug");
  const all = gh.calls.flat().join(" ");
  assert.doesNotMatch(all, /-X|--method|mutation/);
});
