// #47: GET /api/projects/:id (run field) and GET /api/projects/:id/run/link-check.
// Run: node --test tests/server/run-link-api.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { createApp } from "../../src/server/app.ts";
import { createRegistry } from "../../src/server/registry.ts";
import { createLinkChecker } from "../../src/server/run/link-cache.ts";
import { checkLink } from "../../src/server/run/link-check.ts";
import type { LinkCheck } from "../../src/shared/api.ts";
import { fakeSite, type Site } from "../helpers/fake-site.ts";
import { noGh } from "../helpers/gh.ts";

const P = 5196;
const H = { Host: `127.0.0.1:${P}`, "Sec-Fetch-Site": "same-origin" };
const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "hq-runlink-")));
const sites: Site[] = [];
after(async () => {
  await Promise.all(sites.map((s) => s.close()));
});

function entry(id: string, run: unknown, over: Record<string, unknown> = {}) {
  const folder = path.join(base, id);
  fs.mkdirSync(folder, { recursive: true });
  return {
    id,
    name: `Name ${id}`,
    folder,
    repo: `example-owner/${id}`,
    defaultBranch: "main",
    run,
    translations: "none",
    ...over,
  };
}
function registryFile(name: string, entries: unknown[]) {
  const file = path.join(base, `${name}.json`);
  fs.writeFileSync(file, JSON.stringify(entries));
  return file;
}
type Checker = { get(projectId: string, url: string): Promise<LinkCheck> };
const make = (file: string, linkChecker?: Checker) =>
  createApp({
    port: () => P,
    ui: async (c: { html: (s: string) => Response }) => c.html("<h1>Headquarters</h1>"),
    registry: createRegistry(file),
    gh: noGh,
    linkChecker,
  } as Parameters<typeof createApp>[0]);
const spy = (answer: LinkCheck = { state: "answers" }) => {
  const calls: [string, string][] = [];
  return {
    calls,
    get: async (id: string, url: string) => {
      calls.push([id, url]);
      return answer;
    },
  };
};

test("AC1/AC10 GET /api/projects/:id gives run url for a url project, even when the folder is missing", async () => {
  const file = registryFile("a", [
    entry("gone", { url: "https://example.github.io/cozy/" }, { folder: path.join(base, "no-such") }),
  ]);
  const a = (await (await make(file).request("/api/projects/gone", { headers: H })).json()) as {
    ok: boolean;
    project: Record<string, unknown>;
    run: unknown;
  };
  assert.deepEqual(Object.keys(a).sort(), ["ok", "project", "run"]);
  assert.deepEqual(a.run, { kind: "url", url: "https://example.github.io/cozy/" });
  assert.equal(a.project.folderFound, false);
  assert.deepEqual(Object.keys(a.project).sort(), ["folderFound", "id", "name", "repo", "runKind"]);
});

test("AC9 a command project answers run kind command and never sends the command", async () => {
  const file = registryFile("b", [entry("cmd", { command: ["node", "secret-cmd-word.js"] })]);
  const res = await make(file).request("/api/projects/cmd", { headers: H });
  const text = await res.text();
  assert.deepEqual((JSON.parse(text) as { run: unknown }).run, { kind: "command" });
  assert.ok(!text.includes("secret-cmd-word"));
});

test("AC1 the project list still has no run url", async () => {
  const file = registryFile("c", [entry("one", { url: "https://secret-run.example/" })]);
  const text = await (await make(file).request("/api/projects", { headers: H })).text();
  assert.ok(!text.includes("secret-run.example"));
});

test("AC6 link-check route answers the checker result with no-store, reading the registered url", async () => {
  const file = registryFile("d", [entry("one", { url: "https://example.github.io/x/" })]);
  const fail: LinkCheck = { state: "failed", reason: "http-error", status: 500 };
  const s = spy(fail);
  const res = await make(file, s).request("/api/projects/one/run/link-check", { headers: H });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.deepEqual(await res.json(), { ok: true, check: fail });
  assert.deepEqual(s.calls, [["one", "https://example.github.io/x/"]]);
});

test("AC8 an offline answer is a normal 200, not a 500", async () => {
  const file = registryFile("e", [entry("one", { url: "https://example.github.io/x/" })]);
  const off: LinkCheck = { state: "failed", reason: "offline", status: null };
  const res = await make(file, spy(off)).request("/api/projects/one/run/link-check", { headers: H });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, check: off });
});

test("AC9 a command project, an unknown and a malformed id give 404 text and no check", async () => {
  const file = registryFile("f", [entry("cmd", { command: ["node", "x.js"] })]);
  const s = spy();
  const app = make(file, s);
  for (const id of ["cmd", "no-such", "Bad..Id", "UPPER", "a%2Fb"]) {
    const res = await app.request(`/api/projects/${id}/run/link-check`, { headers: H });
    assert.equal(res.status, 404, id);
    assert.match(res.headers.get("content-type") ?? "", /^text\/plain/);
    assert.equal(await res.text(), "Project not found");
  }
  assert.deepEqual(s.calls, []);
});

test("AC9 an invalid registry answers ok false with problems and makes no check", async () => {
  const file = registryFile("g", [entry("bad", { url: "https://example.com/" }, { repo: "nope" })]);
  const s = spy();
  const res = await make(file, s).request("/api/projects/bad/run/link-check", { headers: H });
  assert.equal(res.status, 200);
  const a = (await res.json()) as { ok: boolean; message: string; problems: string[] };
  assert.equal(a.ok, false);
  assert.ok(a.problems.length >= 1);
  assert.deepEqual(s.calls, []);
});

test("AC2 a cross-site request gets 403 and no outbound check", async () => {
  const file = registryFile("h", [entry("one", { url: "https://example.github.io/x/" })]);
  const s = spy();
  const res = await make(file, s).request("/api/projects/one/run/link-check", {
    headers: { Host: H.Host, "Sec-Fetch-Site": "cross-site" },
  });
  assert.equal(res.status, 403);
  assert.deepEqual(s.calls, []);
  const bad = await make(file, s).request("/api/projects/one/run/link-check", { headers: { Host: "evil.example" } });
  assert.equal(bad.status, 403);
  assert.deepEqual(s.calls, []);
});

test("AC2 the link-check route accepts GET only (no state change, no POST)", async () => {
  const file = registryFile("i", [entry("one", { url: "https://example.github.io/x/" })]);
  const s = spy();
  const res = await make(file, s).request("/api/projects/one/run/link-check", { method: "POST", headers: H });
  assert.notEqual(res.status, 200);
  assert.deepEqual(s.calls, []);
});

test("AC11/AC12 real cache and fake server: two reloads make one request; a failure logs one short line without the address", async () => {
  const fake = await fakeSite((_q, res) => {
    res.writeHead(500);
    res.end();
  });
  sites.push(fake);
  const file = registryFile("j", [entry("one", { url: `${fake.origin}/secret-path?token=abc` })]);
  const lines: string[] = [];
  let t = 5_000;
  const checker = createLinkChecker({
    check: (u: string) => checkLink(u, { hasNetwork: () => true }),
    now: () => t,
    log: (l: string) => lines.push(l),
  });
  const app = make(file, checker);
  const one = (await (await app.request("/api/projects/one/run/link-check", { headers: H })).json()) as {
    check: LinkCheck;
  };
  const two = (await (await app.request("/api/projects/one/run/link-check", { headers: H })).json()) as {
    check: LinkCheck;
  };
  assert.deepEqual(one.check, { state: "failed", reason: "http-error", status: 500 });
  assert.deepEqual(two, one);
  assert.equal(fake.seen.length, 1);
  assert.deepEqual(lines, ["Link check failed: one http-error 500"]);
  t += 30_000;
  await app.request("/api/projects/one/run/link-check", { headers: H });
  assert.equal(fake.seen.length, 2);
  for (const l of lines) assert.doesNotMatch(l, /127\.0\.0\.1|token|secret|:\d{4,5}/);
});

test("AC12 the default checker logs a failure as one console.warn line without the address", async () => {
  const fake = await fakeSite((_q, res) => {
    res.writeHead(404);
    res.end();
  });
  sites.push(fake);
  const file = registryFile("k", [entry("one", { url: `${fake.origin}/secret-path?token=abc` })]);
  const warned: string[] = [];
  const orig = console.warn;
  console.warn = (...a: unknown[]) => void warned.push(a.map(String).join(" "));
  try {
    const res = await make(file).request("/api/projects/one/run/link-check", { headers: H });
    assert.equal(res.status, 200);
  } finally {
    console.warn = orig;
  }
  assert.equal(warned.length, 1);
  assert.match(warned[0], /^Link check failed: [a-z0-9-]+ [a-z-]+( \d{3})?$/);
});
