// #37: GET /api/projects, GET /api/projects/:id and the page paths. Run: node --test tests/server/projects-api.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createApp } from "../../src/server/app.ts";
import { isPagePath } from "../../src/server/pages.ts";
import { createRegistry } from "../../src/server/registry.ts";
import { noGh } from "../helpers/gh.ts";

const P = 5191;
const H = { Host: `127.0.0.1:${P}` };
const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "hq-projects-")));
const make = (file: string) =>
  createApp({
    port: () => P,
    ui: async (c) => c.html("<h1>Headquarters</h1>"),
    registry: createRegistry(file),
    gh: noGh,
  });

function entry(id: string, over: Record<string, unknown> = {}) {
  const folder = path.join(base, id);
  fs.mkdirSync(folder, { recursive: true });
  return {
    id,
    name: `Name ${id}`,
    folder,
    repo: `example-owner/${id}`,
    defaultBranch: "main",
    run: { url: "https://secret-run.example/play/" },
    translations: "none",
    ...over,
  };
}
function registryFile(name: string, entries: unknown[]) {
  const file = path.join(base, `${name}.json`);
  fs.writeFileSync(file, JSON.stringify(entries));
  return file;
}
type Summary = { id: string; name: string; repo: string; runKind: string; folderFound: boolean };
type ListAnswer = {
  ok: boolean;
  message: string;
  problems: string[];
  notices: string[];
  projectCount: number;
  projects: Summary[];
};

test("AC1 /api/projects returns exactly the five keys per project in registry order, nothing else", async () => {
  const file = registryFile("ac1", [
    entry("zeta"),
    entry("alpha", { run: { command: ["node", "secret-cmd-word.js"] } }),
  ]);
  const res = await make(file).request("/api/projects", { headers: H });
  assert.equal(res.status, 200);
  const text = await res.text();
  const j = JSON.parse(text) as ListAnswer;
  assert.deepEqual(Object.keys(j).sort(), [
    "canAdd",
    "message",
    "notices",
    "ok",
    "problems",
    "projectCount",
    "projects",
  ]);
  assert.equal(j.ok, true);
  assert.deepEqual(
    j.projects.map((p) => p.id),
    ["zeta", "alpha"],
  );
  for (const p of j.projects) assert.deepEqual(Object.keys(p).sort(), ["folderFound", "id", "name", "repo", "runKind"]);
  assert.deepEqual(
    j.projects.map((p) => p.runKind),
    ["url", "command"],
  );
  assert.equal(j.projects[0].folderFound, true);
  assert.ok(!text.includes(base), "no local path");
  assert.ok(!text.includes("secret-cmd-word"), "no command");
  assert.ok(!text.includes("secret-run.example"), "no run url");
});

test("AC1 message, problems and notices equal those of /api/registry", async () => {
  const file = registryFile("ac1b", [entry("one"), entry("gone", { folder: path.join(base, "does-not-exist") })]);
  const app = make(file);
  const reg = (await (await app.request("/api/registry", { headers: H })).json()) as ListAnswer;
  const list = (await (await app.request("/api/projects", { headers: H })).json()) as ListAnswer;
  assert.equal(list.message, reg.message);
  assert.deepEqual(list.problems, reg.problems);
  assert.deepEqual(list.notices, reg.notices);
  assert.equal(list.projectCount, reg.projectCount);
});

test("AC2 missing file: same problem lines as /api/registry and an empty list, no path or stack", async () => {
  const app = make(path.join(base, "no-such-file.json"));
  const reg = (await (await app.request("/api/registry", { headers: H })).json()) as ListAnswer;
  const res = await app.request("/api/projects", { headers: H });
  assert.equal(res.status, 200);
  const text = await res.text();
  const j = JSON.parse(text) as ListAnswer;
  assert.equal(j.ok, false);
  assert.equal(j.message, reg.message);
  assert.deepEqual(j.problems, reg.problems);
  assert.deepEqual(j.projects, []);
  assert.ok(!text.includes(base));
  assert.ok(!/\n\s+at /.test(text));
});

test("AC2 invalid file: same problem lines as /api/registry and an empty list, no path or stack", async () => {
  const file = registryFile("ac2", [entry("bad", { repo: "not-a-repo" })]);
  const app = make(file);
  const reg = (await (await app.request("/api/registry", { headers: H })).json()) as ListAnswer;
  const text = await (await app.request("/api/projects", { headers: H })).text();
  const j = JSON.parse(text) as ListAnswer;
  assert.equal(j.ok, false);
  assert.ok(j.problems.length >= 1);
  assert.deepEqual(j.problems, reg.problems);
  assert.equal(j.message, reg.message);
  assert.deepEqual(j.projects, []);
  assert.ok(!text.includes(base));
  assert.ok(!/\n\s+at /.test(text));
});

test("AC3 an empty registry says No projects registered yet.", async () => {
  const file = registryFile("empty", []);
  const j = (await (await make(file).request("/api/projects", { headers: H })).json()) as ListAnswer;
  assert.equal(j.ok, true);
  assert.equal(j.message, "No projects registered yet.");
  assert.deepEqual(j.projects, []);
});

test("AC4 a project with a missing folder is listed as folderFound false and its answer is 200", async () => {
  const file = registryFile("ac4", [entry("here"), entry("lost", { folder: path.join(base, "lost-gone") })]);
  const app = make(file);
  const j = (await (await app.request("/api/projects", { headers: H })).json()) as ListAnswer;
  assert.deepEqual(
    j.projects.map((p) => [p.id, p.folderFound]),
    [
      ["here", true],
      ["lost", false],
    ],
  );
  const one = await app.request("/api/projects/lost", { headers: H });
  assert.equal(one.status, 200);
  const a = (await one.json()) as { ok: boolean; project: Summary };
  assert.equal(a.ok, true);
  assert.equal(a.project.id, "lost");
  assert.equal(a.project.folderFound, false);
});

test("AC5 /api/projects/:id returns the five keys plus run (#47) for a known id", async () => {
  const file = registryFile("ac5", [entry("known")]);
  const res = await make(file).request("/api/projects/known", { headers: H });
  const text = await res.text();
  const a = JSON.parse(text) as { ok: boolean; project: Summary; run: unknown };
  assert.deepEqual(Object.keys(a).sort(), ["ok", "project", "run"]);
  assert.deepEqual(a.run, { kind: "url", url: "https://secret-run.example/play/" });
  assert.deepEqual(Object.keys(a.project).sort(), ["folderFound", "id", "name", "repo", "runKind"]);
  assert.ok(!text.includes(base));
});

for (const id of ["no-such", "Bad..Id", "UPPER", "a%2Fb", "x".repeat(70)]) {
  test(`AC5 unknown or malformed id ${id.slice(0, 12)} gives 404 text/plain Project not found`, async () => {
    const file = registryFile("ac5b", [entry("known")]);
    const res = await make(file).request(`/api/projects/${id}`, { headers: H });
    assert.equal(res.status, 404);
    assert.match(res.headers.get("content-type") ?? "", /^text\/plain/);
    assert.equal(await res.text(), "Project not found");
  });
}

test("AC5 /api/projects/:id with an invalid registry answers ok false with problems", async () => {
  const file = registryFile("ac5c", [entry("bad", { repo: "nope" })]);
  const res = await make(file).request("/api/projects/bad", { headers: H });
  assert.equal(res.status, 200);
  const a = (await res.json()) as { ok: boolean; message: string; problems: string[] };
  assert.equal(a.ok, false);
  assert.ok(a.message.length > 0);
  assert.ok(a.problems.length >= 1);
});

test("AC5 page paths allow-list", () => {
  for (const ok of ["/", "/projects/example-story", "/projects/no-such", "/projects/A_b-1"])
    assert.equal(isPagePath(ok), true, ok);
  for (const no of [
    "/projects",
    "/projects/",
    "/projects/a/b",
    "/projects/a.b",
    "/projects/a%20b",
    "/projects/" + "x".repeat(101),
    "/api/projects",
    "/index.html",
    "/nope",
    "",
  ])
    assert.equal(isPagePath(no), false, no);
  assert.equal(isPagePath(`/projects/${"x".repeat(100)}`), true);
});

test("AC7 the same app shows an edited registry on the next request", async () => {
  const file = registryFile("ac7", [entry("renamed")]);
  const app = make(file);
  const before = (await (await app.request("/api/projects", { headers: H })).json()) as ListAnswer;
  assert.equal(before.projects[0].name, "Name renamed");
  fs.writeFileSync(file, JSON.stringify([entry("renamed", { name: "New Name" })]));
  const after = (await (await app.request("/api/projects", { headers: H })).json()) as ListAnswer;
  assert.equal(after.projects[0].name, "New Name");
  const one = (await (await app.request("/api/projects/renamed", { headers: H })).json()) as { project: Summary };
  assert.equal(one.project.name, "New Name");
});

test("AC8 200 projects are listed in file order", async () => {
  const entries = Array.from({ length: 200 }, (_, i) => entry(`p${String(199 - i).padStart(3, "0")}`));
  const file = registryFile("ac8", entries);
  const res = await make(file).request("/api/projects", { headers: H });
  assert.equal(res.status, 200);
  const j = (await res.json()) as ListAnswer;
  assert.equal(j.ok, true);
  assert.equal(j.projects.length, 200);
  assert.deepEqual(
    j.projects.map((p) => p.id),
    entries.map((e) => e.id),
  );
});

test("AC9 only GET works, foreign Host is refused, no-store is set, the file is never written", async () => {
  const file = registryFile("ac9", [entry("safe")]);
  const bytes = fs.readFileSync(file);
  const mtime = fs.statSync(file).mtimeMs;
  const app = make(file);
  for (const url of ["/api/projects", "/api/projects/safe"]) {
    const ok = await app.request(url, { headers: H });
    assert.equal(ok.status, 200);
    assert.match(ok.headers.get("cache-control") ?? "", /no-store/);
    for (const method of ["POST", "PUT", "DELETE", "PATCH"]) {
      const r = await app.request(url, { method, headers: { ...H, Origin: `http://127.0.0.1:${P}` } });
      assert.ok(r.status >= 400, `${method} ${url} gave ${r.status}`);
    }
    assert.equal((await app.request(url, { headers: { Host: "evil.example" } })).status, 403);
  }
  assert.deepEqual(fs.readFileSync(file), bytes);
  assert.equal(fs.statSync(file).mtimeMs, mtime);
});
