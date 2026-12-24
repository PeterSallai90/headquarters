// #119: parts of the channel starter. Run: node --test tests/tools/channel-starter-units.test.ts
// The process tests end only processes started here. The modules are imported at run time, so a missing one
// fails its own tests only.
import assert from "node:assert/strict";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { pathToFileURL } from "node:url";
import { hasEnded } from "./helpers/process-end.ts";
import "./helpers/quiet-night.ts";
import { REPO } from "./helpers/temp-root.ts";

interface ProcessRef {
  start: string;
  startedAtMs: number;
  running(): boolean;
  close(): void;
}
interface Processes {
  openProcess(pid: number): ProcessRef | null;
  endTree(pid: number): Promise<void>;
}
const channel = (name: string): string => pathToFileURL(path.join(REPO, "tools", "channel", name)).href;
const processes = (): Promise<Processes> => import(channel("processes.ts"));

const root = fs.mkdtempSync(path.join(os.tmpdir(), "hq-starter-units-"));
const children = new Set<ChildProcess>();
after(() => {
  for (const c of children) c.kill("SIGKILL");
  // the grandchild ends itself when this folder is gone
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function sleeper(code = "setTimeout(() => {}, 60000)", args: string[] = []) {
  const child = spawn(process.execPath, ["-e", code, ...args], { stdio: "ignore", windowsHide: true });
  children.add(child);
  const exited = new Promise<void>((res) => child.once("close", () => res()));
  return { child, exited, pid: child.pid as number };
}

describe("#119 AC5: a process is known by its id and its start time", () => {
  test("a running process has a start time that stays the same; after its end it is not running", async () => {
    const { openProcess } = await processes();
    const t0 = Date.now();
    const s = sleeper();
    const a = openProcess(s.pid);
    const b = openProcess(s.pid);
    assert.ok(a && b);
    assert.equal(typeof a.start, "string");
    assert.notEqual(a.start, "");
    assert.equal(a.start, b.start);
    assert.ok(Math.abs(a.startedAtMs - t0) < 5000, `started ${a.startedAtMs - t0} ms from the spawn`);
    assert.equal(a.running(), true);
    s.child.kill("SIGKILL");
    await s.exited;
    assert.equal(a.running(), false);
    a.close();
    b.close();
  });

  test("two processes started apart have different start values", async () => {
    const { openProcess } = await processes();
    const first = sleeper();
    await sleep(100);
    const second = sleeper();
    const a = openProcess(first.pid);
    const b = openProcess(second.pid);
    assert.ok(a && b);
    assert.notEqual(a.start, b.start);
    a.close();
    b.close();
  });

  test("an ended or impossible process id gives null", async () => {
    const { openProcess } = await processes();
    const done = spawnSync(process.execPath, ["-e", ""]);
    assert.equal(openProcess(done.pid), null);
    assert.equal(openProcess(2_147_483_000), null);
  });

  // #182. A debugger holds the ending process at its last step, so the few milliseconds in which Windows has set
  // the exit code (process.kill says gone) but has not finished the end (the starter says running) last as long
  // as the test needs.
  const windowsOnly = { skip: process.platform !== "win32" && "Windows only", timeout: 60_000 };
  test("a test waits for the same end as the starter: an ending process has not ended", windowsOnly, async () => {
    const { openProcess } = await processes();
    const k = process.getBuiltinModule("node:ffi").dlopen("kernel32.dll", {
      DebugActiveProcess: { arguments: ["u32"], return: "i32" },
      WaitForDebugEvent: { arguments: ["pointer", "u32"], return: "i32" },
      ContinueDebugEvent: { arguments: ["u32", "u32", "u32"], return: "i32" },
      CloseHandle: { arguments: ["pointer"], return: "i32" },
    }).functions;
    const code = 'process.stdin.once("data", () => process.exit(0)); process.stdout.write("r")';
    const child = spawn(process.execPath, ["-e", code], { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    children.add(child);
    const exited = new Promise<void>((res) => child.once("close", () => res()));
    await new Promise((res) => child.stdout.once("data", res));
    const pid = child.pid as number;
    const ref = openProcess(pid);
    assert.ok(ref);
    assert.ok(k.DebugActiveProcess(pid), "the debugger is attached");

    const event = Buffer.alloc(176); // DEBUG_EVENT on 64 bit: code, process id, thread id, then the details at 16
    const CREATE_PROCESS = 3;
    const EXIT_PROCESS = 5;
    const LOAD_DLL = 6;
    const resume = (): void => {
      const kind = event.readUInt32LE(0);
      if (kind === CREATE_PROCESS || kind === LOAD_DLL) k.CloseHandle(event.readBigUInt64LE(16));
      // an exception other than the debugger's own breakpoint stays the process's
      const handled = kind !== 1 || event.readUInt32LE(16) === 0x80000003;
      k.ContinueDebugEvent(event.readUInt32LE(4), event.readUInt32LE(8), handled ? 0x00010002 : 0x80010001);
    };
    while (k.WaitForDebugEvent(event, 500)) resume(); // the events of attaching

    await new Promise((res) => child.stdin.write("x", res));
    const t0 = Date.now();
    for (;;) {
      assert.ok(Date.now() - t0 < 30_000, "no end of the process");
      if (!k.WaitForDebugEvent(event, 100)) continue;
      if (event.readUInt32LE(0) === EXIT_PROCESS) break; // not resumed yet: the process is held here
      resume();
    }
    try {
      assert.throws(() => process.kill(pid, 0), "signal 0 reads the exit code, which is already set");
      assert.equal(ref.running(), true, "the starter still sees it running");
      const again = openProcess(pid);
      assert.ok(again, "and can still open it");
      again.close();
      assert.equal(hasEnded(pid), false, "so a test must not count it as ended");
    } finally {
      resume();
    }
    await exited;
    assert.equal(ref.running(), false);
    assert.equal(hasEnded(pid), true);
    ref.close();
  });

  test("endTree ends a process and its children", async () => {
    const { endTree } = await processes();
    const file = path.join(root, "grandchild.txt");
    const inner = `setInterval(() => { if (!require("node:fs").existsSync(${JSON.stringify(root)})) process.exit(); }, 100);
      setTimeout(() => process.exit(), 60000)`;
    const outer = `const c = require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(inner)}], { stdio: "ignore" });
      require("node:fs").writeFileSync(process.argv[1], String(c.pid)); setTimeout(() => {}, 60000)`;
    // detached off Windows: the tree is its own process group there
    const child = spawn(process.execPath, ["-e", outer, file], {
      stdio: "ignore",
      detached: process.platform !== "win32",
      windowsHide: true,
    });
    children.add(child);
    const exited = new Promise<void>((res) => child.once("close", () => res()));
    const t0 = Date.now();
    while (!fs.existsSync(file) || fs.readFileSync(file, "utf8") === "") {
      assert.ok(Date.now() - t0 < 10_000, "no grandchild");
      await sleep(50);
    }
    const grandchild = Number(fs.readFileSync(file, "utf8"));
    await endTree(child.pid as number);
    await exited;
    const alive = (): boolean => {
      try {
        process.kill(grandchild, 0);
        return true;
      } catch {
        return false;
      }
    };
    const t1 = Date.now();
    while (alive()) {
      assert.ok(Date.now() - t1 < 10_000, "the grandchild still runs");
      await sleep(50);
    }
  });
});

describe("#119 AC1: the model pattern is fixed in code", () => {
  test("MODEL_RE", async () => {
    const { MODEL_RE } = (await import(channel("starter-settings.ts"))) as { MODEL_RE: RegExp };
    assert.equal(MODEL_RE.source, "^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$");
    assert.equal(MODEL_RE.flags, "");
  });
});

describe("#119 AC11: help, skill, rules, set-up document, example and autostart", () => {
  const read = (...p: string[]): string => fs.readFileSync(path.join(REPO, ...p), "utf8");
  // relay.ts writes its help to stderr, relay-server.ts to stdout
  const help = (script: string): string => {
    const r = spawnSync(process.execPath, [path.join(REPO, "tools", "channel", script), "--help"], {
      encoding: "utf8",
    });
    return r.stdout + r.stderr;
  };

  test("relay-server --help describes the starter", () => {
    const text = help("relay-server.ts");
    for (const part of [/GET\s+\/starter/, /POST\s+\/start\b/, /POST\s+\/stop/, /HQ_RELAY_STARTER/, /--check-starter/])
      assert.match(text, part);
  });
  test("relay --help names the starter", () => assert.match(help("relay.ts"), /starter/i));
  test("the skill and the channel rules say what a started session takes from its start message", () => {
    for (const text of [read("tools", "channel", "skill", "listen", "SKILL.md"), read("docs", "channel-rules.md")])
      assert.match(text, /start message/i);
  });
  test("the set-up document has the check command, the settings file and the launcher contract", () => {
    const text = read("docs", "channel-starter.md");
    for (const part of [/--check-starter/, /starter\.json/, /startMessage/, /"pid"/, /How to check/i])
      assert.match(text, part);
  });
  test("the autostart and second-PC documents name the starter", () => {
    assert.match(read("docs", "channel-autostart.md"), /HQ_RELAY_STARTER/);
    assert.match(read("docs", "channel-second-pc.md"), /channel-starter\.md/);
  });
  test("the example settings file is JSON with the four parts and no real user folder", () => {
    const text = read("tools", "channel", "starter.example.json");
    const example = JSON.parse(text) as Record<string, unknown>;
    for (const key of ["launcher", "accounts", "projects", "models"]) assert.ok(key in example, key);
    assert.doesNotMatch(text, /Users|\/home\//);
  });
  test("autostart install saves HQ_RELAY_STARTER", async () => {
    const { SETTING_NAMES } = (await import(channel("relay-supervisor.ts"))) as { SETTING_NAMES: string[] };
    assert.ok(SETTING_NAMES.includes("HQ_RELAY_STARTER"));
  });
});
