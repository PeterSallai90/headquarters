// #92 AC5, AC10: the editor launcher with an injected spawn function (ADR 0010 rule 5). Run:
// node --test tests/server/editor-launcher.test.ts
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import * as mod from "../../src/server/editor-launcher.ts";

type Launcher = { supported: boolean; start(e: string, f: string): Promise<{ kind: string }> };
const create = mod.createEditorLauncher as unknown as (o: Record<string, unknown>) => Launcher;

class Child extends EventEmitter {
  unrefCalled = false;
  unref() {
    this.unrefCalled = true;
  }
}
function fake() {
  const calls: { cmd: string; args: string[]; options: Record<string, unknown> }[] = [];
  const children: Child[] = [];
  const spawnFn = (cmd: string, args: string[], options: Record<string, unknown>) => {
    calls.push({ cmd, args, options });
    const c = new Child();
    children.push(c);
    return c;
  };
  return { calls, children, spawnFn };
}
const tick = () => new Promise((r) => setTimeout(r, 10));

test("AC5 spawns exactly (editor, [file]) with the fixed options and a cleaned environment", async () => {
  const f = fake();
  const saved = { ...process.env };
  process.env.ELECTRON_RUN_AS_NODE = "1";
  process.env.NODE_OPTIONS = "--inspect";
  process.env.npm_config_x = "y";
  process.env.Electron_Other = "z";
  process.env.KEEP_ME = "ok";
  process.env.SystemRoot = "C:\\FixtureRoot";
  try {
    const l = create({ platform: "win32", spawnFn: f.spawnFn, timeoutMs: 500 });
    const p = l.start("C:\\Tools\\ed.exe", "C:\\p\\a & b.html");
    await tick();
    f.children[0]?.emit("spawn");
    assert.deepEqual(await p, { kind: "started" });
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
  assert.equal(f.calls.length, 1);
  const c = f.calls[0];
  assert.equal(c?.cmd, "C:\\Tools\\ed.exe");
  assert.deepEqual(c?.args, ["C:\\p\\a & b.html"]);
  assert.equal(c?.options.shell, false);
  assert.equal(c?.options.detached, true);
  assert.equal(c?.options.stdio, "ignore");
  assert.equal(c?.options.windowsHide, false);
  assert.equal(c?.options.windowsVerbatimArguments, false);
  assert.equal(c?.options.cwd, "C:\\FixtureRoot");
  const env = c?.options.env as Record<string, string>;
  for (const k of Object.keys(env)) assert.doesNotMatch(k, /^(electron_|node_|npm_)/i, k);
  assert.equal(env.KEEP_ME, "ok");
  assert.equal(f.children[0]?.unrefCalled, true);
});

test("AC5 an error event is failed; no event within the limit is timeout", async () => {
  const f = fake();
  const l = create({ platform: "win32", spawnFn: f.spawnFn, timeoutMs: 50 });
  const a = l.start("C:\\e.exe", "C:\\a.txt");
  await tick();
  f.children[0]?.emit("error", new Error("ENOENT C:\\secret"));
  assert.deepEqual(await a, { kind: "failed" });
  assert.deepEqual(await l.start("C:\\e.exe", "C:\\a.txt"), { kind: "timeout" });
});

test("AC5 a throwing spawn is failed", async () => {
  const l = create({
    platform: "win32",
    spawnFn: () => {
      throw new Error("boom");
    },
  });
  assert.deepEqual(await l.start("C:\\e.exe", "C:\\a.txt"), { kind: "failed" });
});

test("AC5 a second start while the first is pending is busy; afterwards it works again", async () => {
  const f = fake();
  const l = create({ platform: "win32", spawnFn: f.spawnFn, timeoutMs: 500 });
  const first = l.start("C:\\e.exe", "C:\\a.txt");
  await tick();
  assert.deepEqual(await l.start("C:\\e.exe", "C:\\b.txt"), { kind: "busy" });
  assert.equal(f.calls.length, 1);
  f.children[0]?.emit("spawn");
  await first;
  const second = l.start("C:\\e.exe", "C:\\b.txt");
  await tick();
  f.children[1]?.emit("spawn");
  assert.deepEqual(await second, { kind: "started" });
});

test("AC10 off Windows the launcher is not supported and starts nothing", async () => {
  const f = fake();
  const l = create({ platform: "linux", spawnFn: f.spawnFn });
  assert.equal(l.supported, false);
  assert.equal(create({ platform: "win32", spawnFn: f.spawnFn }).supported, true);
  assert.equal(f.calls.length, 0);
});

test("AC5 real process (Windows): the file path arrives as one exact argument and start does not wait for the child", {
  skip: process.platform !== "win32",
}, async () => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "hq-edl-")));
  const weird = path.join(root, "a b&c^d%e'f");
  fs.mkdirSync(weird);
  const out = path.join(root, "result.txt");
  const file = path.join(weird, "file with space & (x).txt");
  // node runs its one argument as a script: it only runs if the launcher passed exactly this path as one argument.
  fs.writeFileSync(file, `setTimeout(()=>{require("fs").writeFileSync(${JSON.stringify(out)},"ran")},1500)`);
  const l = create({ platform: "win32", timeoutMs: 10_000 });
  const t0 = Date.now();
  const r = await l.start(process.execPath, file);
  assert.deepEqual(r, { kind: "started" });
  assert.ok(Date.now() - t0 < 1400, "start resolved before the child finished");
  for (let i = 0; i < 60 && !fs.existsSync(out); i++) await new Promise((x) => setTimeout(x, 100));
  assert.equal(fs.readFileSync(out, "utf8"), "ran");
});
