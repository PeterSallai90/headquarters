// #48 AC3-AC10, AC12: the run manager with the harmless fake command (real processes) and a fake spawn.
// Run: node --test tests/server/run-manager.test.ts
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { after, test } from "node:test";
import { createRunManager } from "../../src/server/run/manager.ts";

const FAKE = path.resolve(import.meta.dirname, "..", "helpers", "fake-command.ts");
const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "hq-run-")));
const managers: ReturnType<typeof createRunManager>[] = [];
after(async () => {
  for (const m of managers) await m.stopAll({ force: true });
});

const spec = (...args: string[]) => ({ command: [process.execPath, FAKE, ...args], cwd: tmp, opens: "web" as const });
// A fake child has an invented pid (9000, 9001, ...). The real tree killer must never get it: on Windows
// taskkill would end whatever real process owns that pid, together with everything it started.
const harmlessKiller = { stop: async () => {}, force: async () => {}, forceSync: () => {} };
function make(over: Record<string, unknown> = {}) {
  const m = createRunManager({
    ...(over.spawnFn && !over.treeKiller ? { treeKiller: harmlessKiller } : {}),
    graceMs: 300,
    spawnTimeoutMs: 3000,
    addressNoteMs: 400,
    probeEveryMs: 50,
    probe: async () => true,
    log: () => {},
    ...over,
  } as never);
  managers.push(m);
  return m;
}
async function until<T>(f: () => T | Promise<T>, ms = 8000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await f();
    if (v) return v as NonNullable<T>;
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 25));
  }
}
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const readPid = (file: string) =>
  fs.existsSync(file) && fs.readFileSync(file, "utf8") ? Number(fs.readFileSync(file, "utf8")) : 0;

/** A fake child: emits spawn/exit by hand. */
function fakeSpawn() {
  const children: (EventEmitter & { file: string; args: string[]; options: Record<string, unknown> })[] = [];
  const spawnFn = (file: string, args: string[], options: Record<string, unknown>) => {
    const c = Object.assign(new EventEmitter(), {
      pid: 9000 + children.length,
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      file,
      args,
      options,
    });
    children.push(c);
    return c;
  };
  return { spawnFn, children };
}

test("AC1/AC5 a never-started project is stopped with empty output; stop while stopped does nothing", async () => {
  let killerCalls = 0;
  const m = make({
    treeKiller: {
      stop: async () => void killerCalls++,
      force: async () => void killerCalls++,
      forceSync: () => void killerCalls++,
    },
  });
  const s = m.status("p");
  assert.equal(s.state, "stopped");
  assert.deepEqual(s.lines, []);
  const r = await m.stop("p");
  assert.equal(r.state, "stopped");
  assert.equal(killerCalls, 0);
});

test("AC2 start spawns exactly the argument array with shell false and the given folder", async () => {
  const { spawnFn, children } = fakeSpawn();
  const m = make({ spawnFn, platform: "linux" });
  const p = m.start("p", { command: ["npm", "run", "dev"], cwd: tmp, opens: "web" as const });
  children[0].emit("spawn");
  const s = await p;
  assert.equal(s.state, "running");
  assert.equal(children.length, 1);
  assert.equal(children[0].file, "npm");
  assert.deepEqual(children[0].args, ["run", "dev"]);
  const o = children[0].options as Record<string, unknown>;
  assert.equal(o.shell, false);
  assert.equal(o.cwd, tmp);
  assert.deepEqual(o.stdio, ["ignore", "pipe", "pipe"]);
});

test("AC5 two parallel starts and a start while running spawn one process", async () => {
  const { spawnFn, children } = fakeSpawn();
  const m = make({ spawnFn });
  const a = m.start("p", spec("quiet"));
  const b = m.start("p", spec("quiet"));
  assert.equal(children.length, 1);
  children[0].emit("spawn");
  const [ra, rb] = await Promise.all([a, b]);
  assert.ok(["starting", "running"].includes(ra.state) && ["starting", "running"].includes(rb.state));
  const c = await m.start("p", spec("quiet"));
  assert.equal(c.state, "running");
  assert.equal(children.length, 1);
});

test("AC5 stop during starting stops the child right after spawn", async () => {
  const { spawnFn, children } = fakeSpawn();
  const stops: number[] = [];
  const m = make({
    spawnFn,
    treeKiller: {
      stop: async (pid: number) => {
        stops.push(pid);
        queueMicrotask(() => children[0].emit("exit", null, "SIGTERM"));
      },
      force: async () => {},
      forceSync: () => {},
    },
  });
  const started = m.start("p", spec("quiet"));
  const stopped = m.stop("p");
  children[0].emit("spawn");
  await started;
  await stopped;
  await until(() => m.status("p").state === "stopped");
  assert.deepEqual(stops, [9000]);
});

test("AC6 a missing program gives failed/not-found and Running never appears", async () => {
  const states: string[] = [];
  const m = make();
  const watch = setInterval(() => states.push(m.status("p").state), 1);
  const r = await m.start("p", { command: ["hq-no-such-program-48"], cwd: tmp, opens: "web" as const });
  clearInterval(watch);
  assert.equal(r.state, "failed");
  assert.equal(r.failure?.code, "not-found");
  assert.match(r.failure?.message ?? "", /hq-no-such-program-48/);
  assert.ok(!states.includes("running"));
  assert.doesNotMatch(JSON.stringify(r), new RegExp(tmp.replaceAll("\\", "\\\\")));
});

test("AC6 EACCES gives no-permission; other codes give failed; a silent spawn times out with a kill", async () => {
  for (const [code, want] of [
    ["EACCES", "no-permission"],
    ["EPERM", "no-permission"],
    ["EMFILE", "failed"],
  ]) {
    const { spawnFn, children } = fakeSpawn();
    const m = make({ spawnFn });
    const p = m.start("p", spec("quiet"));
    children[0].emit("error", Object.assign(new Error("x"), { code }));
    const r = await p;
    assert.equal(r.state, "failed");
    assert.equal(r.failure?.code, want, code);
  }
  const { spawnFn } = fakeSpawn();
  let forced = 0;
  const m = make({
    spawnFn,
    spawnTimeoutMs: 100,
    treeKiller: { stop: async () => {}, force: async () => void forced++, forceSync: () => {} },
  });
  const r = await m.start("p", spec("quiet"));
  assert.equal(r.state, "failed");
  assert.equal(r.failure?.code, "start-timeout");
  assert.equal(forced >= 1, true);
});

test("AC3 print 100000 and long 1 MB keep at most 200 lines of at most 2,000 characters", async () => {
  const m = make();
  await m.start("a", spec("print", "100000"));
  await until(() => m.status("a").lines.some((l) => l.text === "done"), 30000);
  const a = m.status("a");
  assert.ok(a.lines.length <= 200);
  assert.ok(a.droppedLines > 99000);
  assert.ok(JSON.stringify(a).length < 1_000_000);
  await m.stop("a");
  await m.start("b", spec("long", String(1024 * 1024)));
  await until(() => m.status("b").lines.some((l) => l.text === "end-of-long"), 15000);
  const b = m.status("b");
  assert.ok(b.lines.every((l) => l.text.length <= 2000));
  assert.ok(b.lines.some((l) => l.cut));
  assert.ok(JSON.stringify(b).length < 1_000_000);
});

test("AC3 stdout and stderr lines arrive tagged and in order", async () => {
  const m = make();
  await m.start("p", spec("mixed"));
  await until(() => m.status("p").lines.length >= 6);
  const l = m.status("p").lines;
  assert.deepEqual(
    l
      .slice(0, 6)
      .map((x) => `${x.stream}:${x.text}`)
      .sort(),
    ["err:err 2", "err:err 4", "err:err 6", "out:out 1", "out:out 3", "out:out 5"],
  );
});

test("AC4 stop ends the command and its grandchild; state stopped, byStop true", async () => {
  const pidfile = path.join(tmp, "grandchild.pid");
  const m = make();
  const s = await m.start("p", spec("tree", pidfile));
  assert.equal(s.state, "running");
  const grand = await until(() => readPid(pidfile));
  await m.stop("p");
  const done = await until(() => (m.status("p").state === "stopped" ? m.status("p") : null));
  assert.equal(done.exit?.byStop, true);
  await until(() => !alive(grand), 5000);
});

test("AC4 a command that ignores the stop request is force-ended after the grace time", {
  skip: process.platform === "win32",
}, async () => {
  const delays: number[] = [];
  const m = make({
    setTimer: (fn: () => void, ms: number) => {
      delays.push(ms);
      return setTimeout(fn, ms === 5000 ? 300 : ms);
    },
    clearTimer: (h: NodeJS.Timeout) => clearTimeout(h),
    graceMs: 5000,
  });
  await m.start("p", spec("ignore-term"));
  await until(() => m.status("p").lines.some((l) => l.text === "ignoring-term"));
  await m.stop("p");
  const done = await until(() => (m.status("p").state === "stopped" ? m.status("p") : null));
  assert.equal(done.exit?.forced, true);
  assert.ok(delays.includes(5000));
});

test("AC7 exit 3 is stopped with code 3 and the output stays until the next start", async () => {
  const m = make();
  await m.start("p", spec("exit", "3"));
  const s = await until(() => (m.status("p").state === "stopped" ? m.status("p") : null));
  assert.equal(s.exit?.code, 3);
  assert.equal(s.exit?.byStop, false);
  await until(() => m.status("p").lines.some((l) => l.text === "about to exit"));
  const again = await m.start("p", spec("exit", "0"));
  assert.ok(again.runId !== s.runId);
  const s2 = await until(() => (m.status("p").state === "stopped" ? m.status("p") : null));
  assert.equal(s2.exit?.code, 0);
});

test("AC8 a port held by another program: output visible, state stopped, the other server is untouched", async () => {
  const net = await import("node:net");
  const server = net.createServer((c) => c.end());
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as import("node:net").AddressInfo).port;
  const m = make();
  await m.start("p", spec("listen", String(port)));
  const s = await until(() => (m.status("p").state === "stopped" ? m.status("p") : null));
  assert.notEqual(s.exit?.code, 0);
  await until(() => m.status("p").lines.some((l) => /EADDRINUSE/.test(l.text)));
  const still = await new Promise<boolean>((r) => {
    const c = net.connect(port, "127.0.0.1", () => {
      c.destroy();
      r(true);
    });
    c.on("error", () => r(false));
  });
  assert.equal(still, true);
  server.close();
});

test("AC9 serve: the address is found through escape codes and answers; probe only sees loopback", async () => {
  const urls: string[] = [];
  const m = make({
    probe: async (u: string) => {
      urls.push(u);
      return true;
    },
  });
  await m.start("p", spec("serve"));
  const s = await until(() => (m.status("p").address?.answers ? m.status("p") : null));
  assert.match(s.address?.url ?? "", /^http:\/\/127\.0\.0\.1:\d+\/$/);
  assert.ok(urls.length >= 1);
  assert.ok(urls.every((u) => /^http:\/\/(localhost|127\.0\.0\.1):\d+\/$/.test(u)));
});

test("AC9 quiet: after the note time the note is none-yet and the state is still running", async () => {
  const m = make({ addressNoteMs: 150 });
  await m.start("p", spec("quiet"));
  assert.equal(m.status("p").addressNote, null);
  const s = await until(() => (m.status("p").addressNote ? m.status("p") : null));
  assert.equal(s.addressNote, "none-yet");
  assert.equal(s.state, "running");
  assert.equal(s.address, null);
});

test("AC9 an address that does not answer yet is reported with answers false", async () => {
  const m = make({ probe: async () => false });
  await m.start("p", spec("serve"));
  const s = await until(() => m.status("p").address);
  assert.equal(s.answers, false);
});

test("AC10 stopAll ends two projects' runs; a fresh manager reports stopped for everything", async () => {
  const f1 = path.join(tmp, "g1.pid");
  const f2 = path.join(tmp, "g2.pid");
  const m = make();
  await m.start("a", spec("tree", f1));
  await m.start("b", spec("tree", f2));
  const g1 = await until(() => readPid(f1));
  const g2 = await until(() => readPid(f2));
  await m.stopAll({ force: true });
  await until(() => !alive(g1) && !alive(g2), 5000);
  assert.equal(m.status("a").state, "stopped");
  assert.equal(make().status("a").state, "stopped");
});

test("AC10 killAllSync force-ends every live run through the tree killer", async () => {
  const { spawnFn, children } = fakeSpawn();
  const synced: number[] = [];
  const m = make({
    spawnFn,
    treeKiller: { stop: async () => {}, force: async () => {}, forceSync: (pid: number) => void synced.push(pid) },
  });
  const a = m.start("a", spec("quiet"));
  const b = m.start("b", spec("quiet"));
  for (const c of children) c.emit("spawn");
  await Promise.all([a, b]);
  m.killAllSync();
  assert.deepEqual(synced.sort(), [9000, 9001]);
});

test("AC10 after exit the pid is never passed to the tree killer again (pid reuse)", async () => {
  const { spawnFn, children } = fakeSpawn();
  const calls: string[] = [];
  const m = make({
    spawnFn,
    platform: "win32",
    treeKiller: {
      stop: async () => void calls.push("stop"),
      force: async () => void calls.push("force"),
      forceSync: () => void calls.push("sync"),
    },
  });
  const p = m.start("p", spec("quiet"));
  children[0].emit("spawn");
  await p;
  children[0].emit("exit", 0, null);
  await m.stop("p");
  m.killAllSync();
  assert.deepEqual(calls, []);
});

test("AC4 on POSIX the process group is force-ended after every exit, also after a requested stop", async () => {
  const { spawnFn, children } = fakeSpawn();
  const forced: number[] = [];
  const m = make({
    spawnFn,
    platform: "linux",
    treeKiller: {
      stop: async () => void queueMicrotask(() => children[0].emit("exit", null, "SIGTERM")),
      force: async (pid: number) => void forced.push(pid),
      forceSync: () => {},
    },
  });
  const p = m.start("p", spec("quiet"));
  children[0].emit("spawn");
  await p;
  await m.stop("p");
  assert.ok(forced.includes(9000));
});

test("AC12 two projects run at once with their own output; stopping one leaves the other", async () => {
  const m = make();
  await m.start("a", spec("print", "3"));
  await m.start("b", spec("serve"));
  await until(() => m.status("a").lines.some((l) => l.text === "line 3"));
  await until(() => m.status("b").address);
  assert.ok(!m.status("a").lines.some((l) => /Local:/.test(l.text)));
  assert.ok(!m.status("b").lines.some((l) => l.text === "line 3"));
  await m.stop("a");
  assert.equal(m.status("b").state, "running");
});

test("AC12 the environment is cleaned: npm_*, HQ_*, NODE_OPTIONS dropped, NO_COLOR set, PATH kept", async () => {
  const m = make({
    env: {
      PATH: process.env.PATH ?? "",
      Path: process.env.Path ?? "",
      npm_lifecycle_event: "x",
      HQ_PORT: "1",
      NODE_OPTIONS: "--max-old-space-size=64",
      SECRET_TOKEN: "s3cret",
    },
  });
  await m.start("p", spec("env"));
  await until(() => m.status("p").lines.length >= 5);
  const text = m.status("p").lines.map((l) => l.text);
  assert.ok(text.includes("npm_lifecycle_event=absent"));
  assert.ok(text.includes("HQ_PORT=absent"));
  assert.ok(text.includes("NODE_OPTIONS=absent"));
  assert.ok(text.includes("NO_COLOR=1"));
  assert.ok(text.includes("PATH=present"));
});

test("AC12 logs hold the project id and state only: no output, command or folder", async () => {
  const logged: string[] = [];
  const m = make({ log: (...a: unknown[]) => void logged.push(a.map(String).join(" ")) });
  await m.start("p", spec("print", "2"));
  await until(() => m.status("p").lines.some((l) => l.text === "line 2"));
  await m.stop("p");
  const all = logged.join("\n");
  assert.doesNotMatch(all, /line 2|fake-command|hq-run-/);
});

test("AC10 stopAll leaves no pending timer: stopped runs have no live handles", async () => {
  const live = new Set<unknown>();
  const m = make({
    setTimer: (fn: () => void, ms: number) => {
      const h = setTimeout(() => {
        live.delete(h);
        fn();
      }, ms);
      live.add(h);
      return h;
    },
    clearTimer: (h: NodeJS.Timeout) => {
      live.delete(h);
      clearTimeout(h);
    },
    graceMs: 5000,
    addressNoteMs: 60000,
  });
  await m.start("p", spec("quiet"));
  await m.stopAll({ force: true });
  await until(() => m.status("p").state === "stopped");
  await until(() => live.size === 0, 3000);
});

test("AC3 the page stays responsive while 100,000 lines arrive: the event loop is never blocked long and status is fast", async () => {
  const m = make();
  await m.start("busy", spec("print", "100000"));
  let worstGap = 0;
  let worstStatusMs = 0;
  let last = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    worstGap = Math.max(worstGap, now - last);
    last = now;
    const t0 = performance.now();
    const s = m.status("busy");
    worstStatusMs = Math.max(worstStatusMs, performance.now() - t0);
    assert.ok(s.lines.length <= 200);
  }, 20);
  try {
    await until(() => m.status("busy").lines.some((l) => l.text === "done"), 30000);
  } finally {
    clearInterval(timer);
  }
  assert.ok(worstGap < 1000, `the event loop was blocked for ${Math.round(worstGap)} ms`);
  assert.ok(worstStatusMs < 100, `status took ${Math.round(worstStatusMs)} ms`);
  const s = m.status("busy");
  assert.ok(JSON.stringify(s).length < 1_000_000);
  assert.ok(s.droppedLines >= 99_000);
});

// Addendum 1 (programs that open their own window): AC-W2, AC-W3, AC-W4.
async function startFake(
  over: Record<string, unknown>,
  opens: "web" | "window" | undefined,
  platform: NodeJS.Platform,
) {
  const { spawnFn, children } = fakeSpawn();
  const m = make({ spawnFn, platform, ...over });
  const spec = { command: ["godot", "--path", "game"], cwd: tmp, ...(opens ? { opens } : {}) };
  const p = m.start("p", spec as never);
  children[0].emit("spawn");
  const s = await p;
  return { m, s, child: children[0] as (typeof children)[0] & { stdout: PassThrough } };
}

for (const platform of ["win32", "linux", "darwin"] as const) {
  test(`AC-W2 ${platform}: window starts with windowsHide false, web with true, all other options equal`, async () => {
    const w = await startFake({}, "window", platform);
    const b = await startFake({}, "web", platform);
    const ow = w.child.options;
    const ob = b.child.options;
    assert.equal(ow.windowsHide, false);
    assert.equal(ob.windowsHide, true);
    assert.deepEqual({ ...ow, windowsHide: true }, ob);
    assert.equal(ow.shell, false);
    assert.equal(ow.windowsVerbatimArguments, false);
    assert.equal(ow.detached, platform !== "win32");
    assert.equal(ob.detached, platform !== "win32");
  });
}

test("AC-W2 without opens (old callers) the child is hidden like web", async () => {
  const a = await startFake({}, undefined, "win32");
  assert.equal(a.child.options.windowsHide, true);
});

test("AC-W3 window: no address search, no probe, no address note, even with http://localhost:5173 in the output", async () => {
  let probes = 0;
  const w = await startFake(
    {
      addressNoteMs: 100,
      probeEveryMs: 20,
      probe: async () => {
        probes++;
        return true;
      },
    },
    "window",
    "win32",
  );
  w.child.stdout.write("Local: http://localhost:5173/\n");
  await until(() => w.m.status("p").lines.some((l) => l.text.includes("5173")));
  await new Promise((r) => setTimeout(r, 400));
  const s = w.m.status("p");
  assert.equal(probes, 0);
  assert.equal(s.address, null);
  assert.equal(s.addressNote, null);
  assert.equal(s.state, "running");
  assert.ok(s.lines.some((l) => l.text.includes("http://localhost:5173/")));
});

test("AC-W3 control: web with the same output does find the address", async () => {
  const w = await startFake({ addressNoteMs: 100, probeEveryMs: 20 }, "web", "win32");
  w.child.stdout.write("Local: http://localhost:5173/\n");
  const s = await until(() => w.m.status("p").address);
  assert.equal(s.url, "http://localhost:5173/");
});

test("AC-W3 window: the note timer is never set (no timer of addressNoteMs length)", async () => {
  const delays: number[] = [];
  await startFake(
    {
      addressNoteMs: 60000,
      setTimer: (fn: () => void, ms: number) => {
        delays.push(ms);
        return setTimeout(fn, ms);
      },
    },
    "window",
    "win32",
  );
  assert.ok(!delays.includes(60000), JSON.stringify(delays));
});

test("AC-W4 the snapshot carries opens: empty is web, a run keeps its own value", async () => {
  const m = make();
  assert.equal((m.status("none") as { opens?: string }).opens, "web");
  const w = await startFake({}, "window", "win32");
  assert.equal((w.s as { opens?: string }).opens, "window");
  assert.equal((w.m.status("p") as { opens?: string }).opens, "window");
  const b = await startFake({}, "web", "win32");
  assert.equal((b.m.status("p") as { opens?: string }).opens, "web");
});
