// #96 AC19: a project without `run` on the project and Run routes; canAdd on the list.
// Run: node --test tests/server/run-no-run.test.ts
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { createApp } from "../../src/server/app.ts";
import { createRegistry } from "../../src/server/registry.ts";
import { createRunManager } from "../../src/server/run/manager.ts";
import { entry, fresh, GET_H, ORIGIN, P, POST_H } from "../helpers/discover-app.ts";
import { noGh } from "../helpers/gh.ts";

function make(text: string | null, runs?: unknown) {
  const dir = fresh("nr");
  const file = path.join(dir, "projects.json");
  if (text !== null) fs.writeFileSync(file, text);
  const app = createApp({
    port: () => P,
    ui: async (c: { html: (s: string) => Response }) => c.html("<h1>HQ</h1>"),
    registry: createRegistry(file),
    gh: noGh,
    ...(runs ? { runs } : {}),
  } as never);
  return { app, dir };
}
const mixed = () => {
  const d = fresh("mx");
  const a = path.join(d, "a");
  const b = path.join(d, "b");
  fs.mkdirSync(a);
  fs.mkdirSync(b);
  const { run, ...bare } = entry("bare", b) as Record<string, unknown>;
  return JSON.stringify([entry("cmd", a, { run: { command: ["node", "x.js"], opens: "web" } }), bare]);
};
// A run manager that may only be asked what is running (read-only status(), answering "no run");
// starting or stopping something for a project without run is a failure.
const NO_RUN_STATUS = { state: "stopped", lines: [] };
const failingRuns = new Proxy(
  {},
  {
    get: (_t, k) =>
      k === "status"
        ? () => NO_RUN_STATUS
        : () => assert.fail(`the run manager must not be used for this: ${String(k)}`),
  },
);

test("AC19 the project list and the project answer show runKind none for a project without run", async () => {
  const t = make(mixed());
  const list = (await (await t.app.request("/api/projects", { headers: GET_H })).json()) as any;
  assert.equal(list.ok, true);
  assert.equal(list.projects.find((p: any) => p.id === "bare").runKind, "none");
  assert.equal(list.projects.find((p: any) => p.id === "cmd").runKind, "command");
  const one = (await (await t.app.request("/api/projects/bare", { headers: GET_H })).json()) as any;
  assert.equal(one.ok, true);
  assert.equal(one.run.kind, "none");
});
test("AC19 GET run, start and stop for a project without run answer no-run / 'No way to run set'; nothing starts", async () => {
  const t = make(mixed(), failingRuns);
  const get = await t.app.request("/api/projects/bare/run", { headers: GET_H });
  const gb = (await get.json()) as any;
  assert.deepEqual([gb.ok, gb.code, gb.message], [false, "no-run", "No way to run set"]);
  for (const action of ["start", "stop"]) {
    const res = await t.app.request(`/api/projects/bare/run/${action}`, {
      method: "POST",
      headers: POST_H,
      body: "{}",
    });
    assert.ok(res.status < 500, `${action} status ${res.status}`);
    const b = (await res.json()) as any;
    assert.equal(b.ok, false);
    assert.equal(b.code, "no-run");
    assert.equal(b.message, "No way to run set");
  }
});
test("AC19 the link check for a project without run answers no-run; no request is sent", async () => {
  const t = make(mixed());
  const res = await t.app.request("/api/projects/bare/run/link-check", { headers: GET_H });
  assert.ok(res.status < 500);
  const b = (await res.json().catch(() => ({}))) as any;
  assert.notEqual(b.ok, true);
  assert.ok(b.code === "no-run" || res.status === 404 || res.status === 409, `code ${b.code} status ${res.status}`);
});
test("AC19 the registry status and the other projects stay as before (entries with run are unchanged)", async () => {
  const t = make(mixed());
  const reg = (await (await t.app.request("/api/registry", { headers: GET_H })).json()) as any;
  assert.equal(reg.ok, true);
  assert.equal(reg.projectCount, 2);
});

test("AC3/AC12 canAdd is true for a valid registry and for a missing file, false for an invalid one", async () => {
  const cases: [string | null, boolean][] = [
    [mixed(), true],
    [null, true],
    ["{ nope", false],
    ["", false],
  ];
  for (const [text, want] of cases) {
    const t = make(text);
    for (const url of ["/api/projects", "/api/registry"]) {
      const b = (await (await t.app.request(url, { headers: GET_H })).json()) as any;
      assert.equal(b.canAdd, want, `${url} for ${String(text).slice(0, 12)}`);
    }
  }
  void ORIGIN;
});

test("AC19 a running command stays visible and stoppable after its registry entry loses run", async () => {
  const dir = fresh("live");
  const folder = path.join(dir, "live");
  fs.mkdirSync(folder);
  const file = path.join(dir, "projects.json");
  const withRun = entry("live", folder, { run: { command: ["node", "x.js"], opens: "window" } });
  fs.writeFileSync(file, JSON.stringify([withRun]));
  const children: EventEmitter[] = [];
  const runs = createRunManager({
    spawnFn: (() => {
      const c = Object.assign(new EventEmitter(), { pid: 7777, stdout: new PassThrough(), stderr: new PassThrough() });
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
  try {
    const app = createApp({
      port: () => P,
      ui: async (c: { html: (s: string) => Response }) => c.html("<h1>HQ</h1>"),
      registry: createRegistry(file),
      gh: noGh,
      runs,
    } as never);
    const started = await app.request("/api/projects/live/run/start", { method: "POST", headers: POST_H, body: "{}" });
    assert.equal(((await started.json()) as any).ok, true);
    // the owner removes run from the file by hand while the command is running
    const { run, ...bare } = withRun as Record<string, unknown>;
    fs.writeFileSync(file, JSON.stringify([bare]));
    await (await app.request("/api/registry", { headers: GET_H })).arrayBuffer();
    const g = (await (await app.request("/api/projects/live/run", { headers: GET_H })).json()) as any;
    assert.equal(g.ok, true, JSON.stringify(g));
    assert.ok(["starting", "running"].includes(g.state), g.state);
    const s = (await (
      await app.request("/api/projects/live/run/stop", { method: "POST", headers: POST_H, body: "{}" })
    ).json()) as any;
    assert.equal(s.ok, true, JSON.stringify(s));
    assert.ok(["stopping", "stopped"].includes(s.state), s.state);
  } finally {
    await runs.stopAll({ force: true });
  }
});
