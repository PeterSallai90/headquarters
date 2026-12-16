// #48 AC1/AC2/AC5/AC11/AC13: GET /api/projects/:id/run and POST .../run/start|stop.
// Run: node --test tests/server/run-api.test.ts
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { after, test } from "node:test";
import { createApp } from "../../src/server/app.ts";
import { createRegistry } from "../../src/server/registry.ts";
import { createRunManager } from "../../src/server/run/manager.ts";
import { noGh } from "../helpers/gh.ts";

const P = 5198;
const ORIGIN = `http://127.0.0.1:${P}`;
const GET_H = { Host: `127.0.0.1:${P}`, "Sec-Fetch-Site": "same-origin" };
const POST_H = { ...GET_H, Origin: ORIGIN, "Content-Type": "application/json" };
const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "hq-runapi-")));
const managers: ReturnType<typeof createRunManager>[] = [];
after(async () => {
  for (const m of managers) await m.stopAll({ force: true });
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
function setup(entries: unknown[], name: string) {
  const file = path.join(base, `${name}.json`);
  fs.writeFileSync(file, JSON.stringify(entries));
  const spawned: { file: string; args: string[]; options: Record<string, unknown> }[] = [];
  const children: EventEmitter[] = [];
  const runs = createRunManager({
    spawnFn: ((f: string, a: string[], o: Record<string, unknown>) => {
      spawned.push({ file: f, args: a, options: o });
      const c = Object.assign(new EventEmitter(), {
        pid: 7000 + spawned.length,
        stdout: new PassThrough(),
        stderr: new PassThrough(),
      });
      children.push(c);
      queueMicrotask(() => c.emit("spawn"));
      return c;
    }) as never,
    treeKiller: {
      stop: async () => {
        for (const c of children) c.emit("exit", null, "SIGTERM");
      },
      force: async () => {},
      forceSync: () => {},
    },
    probe: async () => false,
    platform: "linux",
    log: () => {},
  } as never);
  managers.push(runs);
  const app = createApp({
    port: () => P,
    ui: async (c: { html: (s: string) => Response }) => c.html("<h1>HQ</h1>"),
    registry: createRegistry(file),
    gh: noGh,
    runs,
  } as Parameters<typeof createApp>[0]);
  const post = (id: string, action: "start" | "stop", body: unknown = {}, headers: Record<string, string> = POST_H) =>
    app.request(`/api/projects/${id}/run/${action}`, {
      method: "POST",
      headers,
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  const get = (id: string) => app.request(`/api/projects/${id}/run`, { headers: GET_H });
  return { app, spawned, runs, post, get, file };
}
const CMD = ["node", "server.js", "--flag"];

test("AC1 GET for a command project gives stopped, the command words and no output; it never spawns", async () => {
  const t = setup([entry("cmd", { command: CMD })], "a");
  const res = await t.get("cmd");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const a = (await res.json()) as Record<string, unknown>;
  assert.equal(a.ok, true);
  assert.equal(a.state, "stopped");
  assert.deepEqual(a.command, CMD);
  assert.deepEqual(a.lines, []);
  assert.equal(t.spawned.length, 0);
});

test("AC1 GET for a url project gives not-command", async () => {
  const t = setup([entry("u", { url: "https://example.github.io/x/" })], "b");
  for (const id of ["u"]) {
    const a = (await (await t.get(id)).json()) as { ok: boolean; code: string };
    assert.equal(a.ok, false);
    assert.equal(a.code, "not-command", id);
  }
});

test("AC2 start spawns the registry command with the project folder; the answer has no folder path", async () => {
  const t = setup([entry("cmd", { command: CMD })], "c");
  const res = await t.post("cmd", "start");
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.equal((JSON.parse(text) as { state: string }).state, "running");
  assert.equal(t.spawned.length, 1);
  assert.equal(t.spawned[0].file, "node");
  assert.deepEqual(t.spawned[0].args, ["server.js", "--flag"]);
  assert.equal(t.spawned[0].options.shell, false);
  assert.equal(fs.realpathSync.native(String(t.spawned[0].options.cwd)), path.join(base, "cmd"));
  assert.ok(!text.includes(base));
});

test("AC2 a body with any content is refused with 400 invalid and nothing starts", async () => {
  const t = setup([entry("cmd", { command: CMD })], "d");
  for (const body of [{ command: ["evil"] }, { cwd: "C:\\" }, { id: "x" }, [], "x", null, 5]) {
    const res = await t.post("cmd", "start", body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal(((await res.json()) as { code: string }).code, "invalid");
  }
  const bad = await t.post("cmd", "start", "{not json");
  assert.equal(bad.status, 400);
  assert.equal(t.spawned.length, 0);
});

test("AC2 unknown or malformed id is 404 text; invalid registry is 200 registry; missing folder is 409; none spawn", async () => {
  const t = setup(
    [entry("cmd", { command: CMD }), entry("gone", { command: CMD }, { folder: path.join(base, "no-such-folder") })],
    "e",
  );
  for (const id of ["no-such", "Bad..Id", "UPPER", "a%2Fb"]) {
    const res = await t.post(id, "start");
    assert.equal(res.status, 404, id);
    assert.equal(await res.text(), "Project not found");
  }
  const miss = await t.post("gone", "start");
  assert.equal(miss.status, 409);
  const m = (await miss.json()) as { code: string; message: string };
  assert.equal(m.code, "folder-missing");
  assert.ok(!m.message.includes(base));
  assert.equal(t.spawned.length, 0);
  const bad = setup([entry("bad", { command: CMD }, { repo: "nope" })], "f");
  const r = await bad.post("bad", "start");
  const a = (await r.json()) as { ok: boolean; code: string; problems: string[] };
  assert.equal(a.ok, false);
  assert.equal(a.code, "registry");
  assert.ok(a.problems.length >= 1);
  assert.equal(bad.spawned.length, 0);
});

test("AC2 start for a url project is refused (not-command) and spawns nothing", async () => {
  const t = setup([entry("u", { url: "https://example.github.io/x/" })], "g");
  const a = (await (await t.post("u", "start")).json()) as { ok: boolean; code: string };
  assert.equal(a.ok, false);
  assert.equal(a.code, "not-command");
  assert.equal(t.spawned.length, 0);
});

test("AC5 two parallel POST starts spawn once and both answer running or starting", async () => {
  const t = setup([entry("cmd", { command: CMD })], "h");
  const [a, b] = await Promise.all([t.post("cmd", "start"), t.post("cmd", "start")]);
  assert.equal(t.spawned.length, 1);
  for (const r of [a, b]) {
    assert.equal(r.status, 200);
    assert.ok(["starting", "running"].includes(((await r.json()) as { state: string }).state));
  }
});

test("AC5 stop while stopped is 200 stopped; stop of a running one answers stopping or stopped", async () => {
  const t = setup([entry("cmd", { command: CMD })], "i");
  const idle = await t.post("cmd", "stop");
  assert.equal(idle.status, 200);
  assert.equal(((await idle.json()) as { state: string }).state, "stopped");
  await t.post("cmd", "start");
  const s = await t.post("cmd", "stop");
  assert.ok(["stopping", "stopped"].includes(((await s.json()) as { state: string }).state));
});

test("AC2/AC1 stop and GET still work for a live run after the project vanished from the registry", async () => {
  const t = setup([entry("cmd", { command: CMD })], "j");
  await t.post("cmd", "start");
  fs.writeFileSync(t.file, "[]");
  const g = await t.get("cmd");
  assert.equal(g.status, 200);
  assert.equal(((await g.json()) as { state: string }).state, "running");
  const s = await t.post("cmd", "stop");
  assert.equal(s.status, 200);
});

test("AC11 the registry file is unchanged by start and stop", async () => {
  const t = setup([entry("cmd", { command: CMD })], "k");
  const before = fs.statSync(t.file);
  const bytes = fs.readFileSync(t.file);
  await t.post("cmd", "start");
  await t.post("cmd", "stop");
  const after = fs.statSync(t.file);
  assert.equal(after.mtimeMs, before.mtimeMs);
  assert.deepEqual(fs.readFileSync(t.file), bytes);
});

test("AC13 foreign, missing, null Origin, cross-site, wrong content type are refused and start nothing", async () => {
  const t = setup([entry("cmd", { command: CMD })], "l");
  const cases: [string, Record<string, string>, number][] = [
    ["foreign Origin", { ...POST_H, Origin: "http://evil.example" }, 403],
    ["no Origin", { Host: POST_H.Host, "Sec-Fetch-Site": "same-origin", "Content-Type": "application/json" }, 403],
    ["null Origin", { ...POST_H, Origin: "null" }, 403],
    ["cross-site", { ...POST_H, "Sec-Fetch-Site": "cross-site" }, 403],
    ["text/plain", { ...POST_H, "Content-Type": "text/plain" }, 415],
    ["wrong Host", { ...POST_H, Host: "evil.example" }, 403],
  ];
  for (const [name, headers, status] of cases) {
    for (const action of ["start", "stop"] as const) {
      const res = await t.post("cmd", action, {}, headers);
      assert.equal(res.status, status, `${name} ${action}`);
    }
  }
  assert.equal(t.spawned.length, 0);
});

test("AC13 PUT and DELETE on the run routes are not routes; GET never starts or stops", async () => {
  const t = setup([entry("cmd", { command: CMD })], "m");
  for (const method of ["PUT", "DELETE", "PATCH"]) {
    const res = await t.app.request("/api/projects/cmd/run/start", { method, headers: POST_H, body: "{}" });
    assert.equal(res.status, 404, method);
  }
  const g = await t.app.request("/api/projects/cmd/run/start", { headers: GET_H });
  assert.equal(g.status, 404);
  await t.get("cmd");
  assert.equal(t.spawned.length, 0);
});

test("AC13 a cross-site GET of the status is refused", async () => {
  const t = setup([entry("cmd", { command: CMD })], "n");
  const res = await t.app.request("/api/projects/cmd/run", {
    headers: { Host: GET_H.Host, "Sec-Fetch-Site": "cross-site" },
  });
  assert.equal(res.status, 403);
});

// Addendum 1 (programs that open their own window): AC-W2, AC-W4 through the registry.
const WIN = ["godot", "--path", "game"];
test("AC-W4 GET without a run answers opens from the registry (web by default)", async () => {
  const t = setup(
    [
      entry("w", { command: WIN, opens: "window" }),
      entry("d", { command: CMD }),
      entry("e", { command: CMD, opens: "web" }),
    ],
    "w1",
  );
  const get = async (id: string) => (await (await t.get(id)).json()) as { opens?: string };
  assert.equal((await get("w")).opens, "window");
  assert.equal((await get("d")).opens, "web");
  assert.equal((await get("e")).opens, "web");
  assert.equal(t.spawned.length, 0);
});

test("AC-W2 start passes opens from the registry: window shows the window, absent hides it", async () => {
  const t = setup([entry("w", { command: WIN, opens: "window" }), entry("d", { command: CMD })], "w2");
  const a = (await (await t.post("w", "start")).json()) as { opens?: string };
  assert.equal(a.opens, "window");
  assert.equal(t.spawned[0].options.windowsHide, false);
  const b = (await (await t.post("d", "start")).json()) as { opens?: string };
  assert.equal(b.opens, "web");
  assert.equal(t.spawned[1].options.windowsHide, true);
});

test("AC-W4 a registry change while running does not change the running status's opens", async () => {
  const t = setup([entry("w", { command: WIN, opens: "window" })], "w3");
  await t.post("w", "start");
  fs.writeFileSync(t.file, JSON.stringify([entry("w", { command: WIN })]));
  assert.equal(((await (await t.get("w")).json()) as { opens?: string }).opens, "window");
  fs.writeFileSync(t.file, "[]");
  assert.equal(((await (await t.get("w")).json()) as { opens?: string }).opens, "window");
});

test("AC-W4 after the run ends the finished status keeps its opens until the registry is read again", async () => {
  const t = setup([entry("w", { command: WIN, opens: "window" })], "w4");
  await t.post("w", "start");
  await t.post("w", "stop");
  await new Promise((r) => setTimeout(r, 100));
  const g = (await (await t.get("w")).json()) as { opens?: string; state: string };
  assert.equal(g.opens, "window");
});
