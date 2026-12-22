// #140: shutdown signal of `relay listen`. Run: node --test tests/tools/channel-shutdown.test.ts
// Every relay run here is a temporary copy of tools/channel and the night guard with its own
// config/local/night-guard.json, a temporary store and a fixed start time (NIGHT_GUARD_NOW): this PC's
// settings, the real clock and the real store play no part.
import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, before, describe, test } from "node:test";
import { pathToFileURL } from "node:url";
import { isolateChannelHome } from "./helpers/temp-home.ts";
import { isolatedEnv, REPO } from "./helpers/temp-root.ts";

const SKILL = path.join(REPO, "tools", "channel", "skill", "listen", "SKILL.md");
const RULES = path.join(REPO, "docs", "channel-rules.md");
const SHUTDOWN = path.join(REPO, "tools", "channel", "shutdown.ts");

// Monday 2027-03-08 is followed by a work day; the default wrap-up time is 23:15.
const EVENING = "2027-03-08T22:30";
const JUST_BEFORE = "2027-03-08T23:14:50";
const AFTER = "2027-03-08T23:30";
const WARNING = "warning: the night guard cannot be checked; this listener gets no shutdown signal";
const signalLine = (shutdown = "23:55"): string =>
  `{"signal":"shutdown","shutdown":"${shutdown}","text":"PC shuts down soon, leave a resumable state"}\n`;
const SIGNAL_TEXT = "PC shuts down soon, leave a resumable state";

let root: string;
let counter = 0;
const children = new Set<ChildProcess>();
before(() => {
  root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "hq-shutdown-")));
  isolateChannelHome(root);
});
afterEach(async () => {
  await Promise.all(
    [...children].map(
      (c) =>
        new Promise<void>((res) => {
          if (c.exitCode !== null || c.signalCode !== null) return res();
          c.once("close", () => res());
          c.kill("SIGKILL");
        }),
    ),
  );
  children.clear();
});
after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(what: string, cond: () => boolean, ms = 30_000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) assert.fail(`timed out after ${ms} ms: ${what}`);
    await sleep(50);
  }
}

interface Copy {
  dir: string;
  cli: string;
  guard: string;
  store: string;
  config: string;
}
// A temporary checkout: the channel tools and, unless left out, the night guard.
function copy(opts: { config?: string; guard?: "copy" | "missing" | "broken" } = {}): Copy {
  counter += 1;
  const dir = path.join(root, `c${counter}`);
  const channel = path.join(dir, "tools", "channel");
  fs.mkdirSync(channel, { recursive: true });
  fs.writeFileSync(path.join(dir, "package.json"), '{"type":"module"}\n');
  const source = path.join(REPO, "tools", "channel");
  for (const name of fs.readdirSync(source).filter((n) => n.endsWith(".ts")))
    fs.copyFileSync(path.join(source, name), path.join(channel, name));
  const guard = path.join(dir, "tools", "night-guard", "night-guard.ts");
  const mode = opts.guard ?? "copy";
  if (mode !== "missing") {
    fs.mkdirSync(path.dirname(guard), { recursive: true });
    if (mode === "copy") fs.copyFileSync(path.join(REPO, "tools", "night-guard", "night-guard.ts"), guard);
    else fs.writeFileSync(guard, "this is not TypeScript (\n");
  }
  const c = {
    dir,
    guard,
    cli: path.join(channel, "relay.ts"),
    store: path.join(dir, "data", "store.jsonl"),
    config: path.join(dir, "config", "local", "night-guard.json"),
  };
  if (opts.config !== undefined) writeConfig(c, opts.config);
  return c;
}
function writeConfig(c: Copy, text: string): void {
  fs.mkdirSync(path.dirname(c.config), { recursive: true });
  fs.writeFileSync(c.config, text);
}

interface Result {
  code: number | null;
  stdout: string;
  stderr: string;
}
function start(c: Copy, args: string[], now: string, extra: Record<string, string> = {}) {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("HQ_CHANNEL_") || k.startsWith("HQ_RELAY_")) delete env[k];
  env.HQ_CHANNEL_STORE = c.store;
  env.NIGHT_GUARD_NOW = now;
  const child = spawn(process.execPath, [c.cli, ...args], {
    env: { ...env, ...extra },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.add(child);
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (d: string) => (stdout += d));
  child.stderr.setEncoding("utf8").on("data", (d: string) => (stderr += d));
  const done = new Promise<Result>((resolve) => child.on("close", (code) => resolve({ code, stdout, stderr })));
  return { child, done };
}
const run = (c: Copy, args: string[], now = EVENING, extra: Record<string, string> = {}) =>
  start(c, args, now, extra).done;
const listen = (session: string, timeout: number) => ["listen", "--session", session, "--timeout", String(timeout)];

async function inbox(c: Copy, text: string, from: "machine" | "phone" = "phone"): Promise<string> {
  const r = await run(c, ["inbox", "--from", from, "--", text], EVENING, { HQ_CHANNEL_TRUST_FROM: "1" });
  assert.equal(r.code, 0, r.stderr);
  return JSON.parse(r.stdout).id as string;
}
const presenceDir = (c: Copy) => path.join(path.dirname(c.store), "presence");
const presenceFiles = (c: Copy): string[] => {
  try {
    return fs.readdirSync(presenceDir(c)).filter((n) => n.endsWith(".json"));
  } catch {
    return [];
  }
};
const listed = async (c: Copy, args: string[] = []) =>
  (await run(c, ["list", ...args])).stdout
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l) as { id: string; text: string; state: string; kind: string; session: string });

function assertSignal(r: Result, shutdown = "23:55"): void {
  assert.equal(r.code, 3, `exit code; stderr: ${r.stderr} stdout: ${r.stdout}`);
  assert.equal(r.stdout, signalLine(shutdown));
  assert.equal(r.stderr, "");
}
function assertNoSignal(r: Result): void {
  assert.equal(r.code, 2, `exit code; stderr: ${r.stderr} stdout: ${r.stdout}`);
  assert.equal(r.stdout, "");
  assert.equal(r.stderr, "");
}

describe("#140 AC1: a listener started before wrap-up ends with exit 3 within 60 seconds of wrap-up", () => {
  test("it waits, then ends at wrap-up with the fixed line and removes its presence", async () => {
    const c = copy();
    const t0 = Date.now();
    const l = start(c, listen("Project C", 40), JUST_BEFORE);
    await until("the presence file", () => presenceFiles(c).length === 1);
    assert.equal(l.child.exitCode, null, "still waiting before wrap-up");
    const r = await l.done;
    assertSignal(r);
    const took = Date.now() - t0;
    assert.ok(took >= 9_000, `the signal came before wrap-up (${took} ms)`);
    assert.ok(took < 70_000, `more than 60 s after wrap-up (${took} ms)`);
    assert.deepEqual(presenceFiles(c), []);
  });
});

describe("#140 AC2: a listener started after wrap-up returns exit 3 at once and takes nothing", () => {
  for (const now of ["2027-03-08T23:15", "2027-03-08T23:50", "2027-03-09T01:00"]) {
    for (const timeout of [20, 0]) {
      test(`at ${now} with --timeout ${timeout}: open tasks stay open, the store is unchanged`, async () => {
        const c = copy();
        await inbox(c, "first task");
        await inbox(c, "second task", "machine");
        const before = fs.readFileSync(c.store);
        assertSignal(await run(c, listen("Project C", timeout), now));
        assert.deepEqual(fs.readFileSync(c.store), before);
        assert.deepEqual(presenceFiles(c), []);
        assert.deepEqual(
          (await listed(c, ["--open"])).map((m) => m.text),
          ["first task", "second task"],
        );
      });
    }
  }

  test("with no store at all: the signal, and no file or folder is created", async () => {
    const c = copy();
    assertSignal(await run(c, listen("Project C", 20), AFTER));
    assert.equal(fs.existsSync(path.dirname(c.store)), false);
  });

  test("without --session and with --account: the signal too", async () => {
    const c = copy();
    assertSignal(await run(c, ["listen", "--account", "C", "--timeout", "20"], AFTER));
  });

  test("old messages the cleanup would remove stay, byte for byte", async () => {
    const c = copy();
    await inbox(c, "template");
    const line = JSON.parse(fs.readFileSync(c.store, "utf8").split("\n")[0] ?? "");
    const old = new Date(Date.now() - 8 * 86_400_000).toISOString();
    fs.appendFileSync(c.store, `${JSON.stringify({ ...line, id: "gone", kind: "notice", created: old })}\n`);
    const before = fs.readFileSync(c.store);
    assertSignal(await run(c, listen("Project C", 20), AFTER));
    assert.deepEqual(fs.readFileSync(c.store), before);
  });

  test("a large store (3000 open tasks): none is taken, the store is unchanged", async () => {
    const c = copy();
    await inbox(c, "template");
    const line = JSON.parse(fs.readFileSync(c.store, "utf8").split("\n")[0] ?? "");
    const bulk = Array.from({ length: 3000 }, (_, i) => `${JSON.stringify({ ...line, id: `bulk-${i}` })}\n`);
    fs.appendFileSync(c.store, bulk.join(""));
    const before = fs.readFileSync(c.store);
    assertSignal(await run(c, listen("Project C", 20), AFTER));
    assert.deepEqual(fs.readFileSync(c.store), before);
  });

  test("a second listener with a running name gets the signal, not 'already listening'", async () => {
    const c = copy();
    start(c, listen("Project C", 60), EVENING);
    await until("the first listener", () => presenceFiles(c).length === 1);
    assertSignal(await run(c, listen("Project C", 20), AFTER));
  });

  test("a wrong argument is still refused with exit 1", async () => {
    const c = copy();
    const r = await run(c, ["listen", "--account", "X"], AFTER);
    assert.equal(r.code, 1, r.stderr);
    assert.equal(r.stdout, "");
  });
});

describe("#140 AC3: no signal outside wrap-up on a night before a work day", () => {
  for (const [what, now] of [
    ["in the plan stage", "2027-03-08T23:14"],
    ["in the morning (05:00)", "2027-03-09T05:00"],
    ["on a Friday night", "2027-03-12T23:30"],
    ["before a public holiday (2027-03-15)", "2027-03-14T23:30"],
  ] as const) {
    test(`${what}: exit 2 as usual`, async () => {
      assertNoSignal(await run(copy(), listen("Project C", 0), now));
    });
  }

  test("before a bridge day (extraHolidays): no signal", async () => {
    const c = copy({ config: '{"extraHolidays":["2027-03-09"]}' });
    assertNoSignal(await run(c, listen("Project C", 0), AFTER));
  });

  test("before wrap-up a waiting task is taken as usual", async () => {
    const c = copy();
    await inbox(c, "do it");
    const r = await run(c, listen("Project C", 0), "2027-03-08T23:14");
    assert.equal(r.code, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).text, "do it");
  });

  test("an extra work day (Saturday 2027-01-09) gives the signal on Friday night", async () => {
    const c = copy({ config: '{"extraWorkdays":["2027-01-09"]}' });
    assertSignal(await run(c, listen("Project C", 0), "2027-01-08T23:30"));
  });

  test("the stop stage gives the signal too", async () => {
    assertSignal(await run(copy(), listen("Project C", 0), "2027-03-08T23:40"));
  });
});

describe("#140 AC4: a message can never produce the signal", () => {
  for (const from of ["machine", "phone"] as const) {
    for (const [what, text] of [
      ["text", SIGNAL_TEXT],
      ["JSON", signalLine().trim()],
    ] as const) {
      test(`the signal's ${what} from ${from} is printed as a message with exit 0`, async () => {
        const c = copy();
        await inbox(c, text, from);
        const r = await run(c, listen("Project C", 20));
        assert.equal(r.code, 0, r.stderr);
        const msg = JSON.parse(r.stdout);
        assert.equal(msg.text, text);
        assert.equal(msg.from, from);
        assert.equal(msg.signal, undefined);
      });
    }
  }

  test("a signal leaves stored look-alike messages untouched", async () => {
    const c = copy();
    await inbox(c, signalLine().trim(), "machine");
    await inbox(c, SIGNAL_TEXT, "phone");
    const before = fs.readFileSync(c.store);
    assertSignal(await run(c, listen("Project C", 20), AFTER));
    assert.deepEqual(fs.readFileSync(c.store), before);
  });
});

describe("#140 AC5: the night guard's settings are used", () => {
  test("a listener that waits takes over a changed wrapUp and shutdown time", async () => {
    const c = copy();
    const l = start(c, listen("Project C", 40), EVENING);
    await until("the presence file", () => presenceFiles(c).length === 1);
    assert.equal(l.child.exitCode, null);
    writeConfig(c, '{"wrapUp":"22:15","shutdown":"22:50"}');
    assertSignal(await l.done, "22:50");
  });

  test("an earlier wrapUp applies at the start", async () => {
    const c = copy({ config: '{"wrapUp":"22:00"}' });
    assertSignal(await run(c, listen("Project C", 0), EVENING));
  });

  test("a later wrapUp applies at the start", async () => {
    const c = copy({ config: '{"wrapUp":"23:50"}' });
    assertNoSignal(await run(c, listen("Project C", 0), AFTER));
  });

  for (const [what, config] of [
    ["a missing", undefined],
    ["an invalid", "{ not json"],
    ["an empty", ""],
  ] as const) {
    test(`${what} settings file: the guard's defaults (23:15, shutdown 23:55)`, async () => {
      const c = copy(config === undefined ? {} : { config });
      assertNoSignal(await run(c, listen("Project C", 0), "2027-03-08T23:14"));
      assertSignal(await run(c, listen("Project C", 0), "2027-03-08T23:15"));
    });
  }
});

// tools/channel/shutdown.ts as the technical plan describes it (loaded at run time).
interface Guard {
  now(elapsedMs?: number): Date;
  loadSettings(): { shutdown: string };
  check(now: Date, s: { shutdown: string }): { stage: string; message: string };
}
type Watch = (warn: () => void, load: () => Promise<Guard>) => Promise<() => string | null>;
const shutdownWatch = async (): Promise<Watch> =>
  ((await import(pathToFileURL(SHUTDOWN).href)) as { shutdownWatch: Watch }).shutdownWatch;

// A night guard that answers the stages in turn (the last one repeats) and records what it was asked.
function fakeGuard(stages: string[]) {
  const seen = { checks: [] as number[], elapsed: [] as number[], loads: 0 };
  const guard: Guard = {
    now(elapsedMs = 0) {
      seen.elapsed.push(elapsedMs);
      return new Date(2027, 2, 8, 23, 15);
    },
    loadSettings() {
      seen.loads += 1;
      return { shutdown: "23:55" };
    },
    check() {
      const stage = stages[Math.min(seen.checks.length, stages.length - 1)] ?? "none";
      seen.checks.push(performance.now());
      return { stage, message: "" };
    },
  };
  return { guard, seen };
}
async function watch(guard: Guard) {
  let warnings = 0;
  const make = await shutdownWatch();
  const due = await make(
    () => {
      warnings += 1;
    },
    async () => guard,
  );
  return { due, warnings: () => warnings };
}

describe("#140 AC1, AC5: the signal is confirmed by a second evaluation (shutdownWatch)", () => {
  for (const stage of ["wrapUp", "stop", "late"]) {
    test(`stage ${stage} twice, 250 ms apart: due, with the shutdown time`, async () => {
      const { guard, seen } = fakeGuard([stage]);
      const w = await watch(guard);
      assert.equal(w.due(), "23:55");
      assert.equal(seen.checks.length, 2);
      assert.ok((seen.checks[1] ?? 0) - (seen.checks[0] ?? 0) >= 200, "no pause before the second evaluation");
      assert.ok(seen.loads >= 2, "the settings are read for every evaluation");
      assert.ok((seen.elapsed[1] ?? 0) > (seen.elapsed[0] ?? 0), "the clock moves on");
      assert.equal(w.warnings(), 0);
    });
  }

  test("due once and then not due gives no signal", async () => {
    const w = await watch(fakeGuard(["wrapUp", "none"]).guard);
    assert.equal(w.due(), null);
    assert.equal(w.warnings(), 0);
  });

  for (const stage of ["none", "plan"]) {
    test(`stage ${stage}: not due`, async () => {
      const w = await watch(fakeGuard([stage]).guard);
      assert.equal(w.due(), null);
    });
  }
});

describe("#140 AC9: a night guard that cannot be evaluated (shutdownWatch)", () => {
  async function failing(load: () => Promise<Guard>): Promise<void> {
    let warnings = 0;
    const make = await shutdownWatch();
    const due = await make(() => {
      warnings += 1;
    }, load);
    assert.equal(due(), null);
    assert.equal(due(), null);
    assert.equal(warnings, 1);
  }
  const broken = (part: Partial<Guard>): (() => Promise<Guard>) => {
    const { guard } = fakeGuard(["wrapUp"]);
    return async () => ({ ...guard, ...part });
  };
  const boom = (): never => {
    throw new Error("boom");
  };

  test("it cannot be loaded: one warning, never a signal", () => failing(async () => boom()));
  test("check throws: one warning, never a signal", () => failing(broken({ check: boom })));
  test("loadSettings throws: one warning, never a signal", () => failing(broken({ loadSettings: boom })));
  test("the time is invalid: one warning, never a signal", () => failing(broken({ now: () => new Date("garbage") })));
});

describe("#140 AC9: listen works normally when the night guard cannot be evaluated", () => {
  for (const [what, guard, now] of [
    ["the night guard is missing", "missing", AFTER],
    ["the night guard is broken", "broken", AFTER],
    ["the time is invalid", "copy", "garbage"],
  ] as const) {
    const warnedOnce = (r: Result): void => {
      assert.equal(r.stderr, `${WARNING}\n`);
    };

    test(`${what}: a task is taken with exit 0 and one warning without a path`, async () => {
      const c = copy({ guard });
      await inbox(c, "still works");
      const r = await run(c, listen("Project C", 20), now);
      assert.equal(r.code, 0, r.stderr);
      assert.equal(JSON.parse(r.stdout).text, "still works");
      warnedOnce(r);
    });

    test(`${what}: a waiting listener warns only once and times out`, async () => {
      const r = await run(copy({ guard }), listen("Project C", 2), now);
      assert.equal(r.code, 2, r.stderr);
      assert.equal(r.stdout, "");
      warnedOnce(r);
    });

    test(`${what}: send, inbox and list work and say nothing about it`, async () => {
      const c = copy({ guard });
      for (const args of [["send", "--notice", "hello", "--session", "a"], ["inbox", "x"], ["list"]]) {
        const r = await run(c, args, now);
        assert.equal(r.code, 0, r.stderr);
        assert.equal(r.stderr, "");
      }
    });
  }
});

describe("#140 AC6: importing the night guard prints nothing and runs no hook", () => {
  const inChild = async (code: string, event: string) => {
    const c = copy();
    const home = path.join(c.dir, "home");
    fs.mkdirSync(home);
    const url = pathToFileURL(c.guard).href;
    const child = spawn(process.execPath, ["--input-type=module", "-e", code, url, event], {
      env: isolatedEnv(home, { NIGHT_GUARD_NOW: AFTER }),
      cwd: c.dir,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (d: string) => (stdout += d));
    child.stderr.setEncoding("utf8").on("data", (d: string) => (stderr += d));
    const status = await new Promise<number | null>((resolve) => child.on("close", resolve));
    return { status, stdout, stderr, state: fs.existsSync(path.join(c.dir, ".claude", "state", "night-guard.json")) };
  };

  for (const event of ["SessionStart", "PostToolUse", "status"]) {
    test(`no output and no state file, also with ${event} on the command line`, async () => {
      const r = await inChild("await import(process.argv[1]);", event);
      assert.deepEqual(r, { status: 0, stdout: "", stderr: "", state: false });
    });
  }

  test("now() is exported and moves a fixed time on by the elapsed milliseconds", async () => {
    const r = await inChild(
      "const m = await import(process.argv[1]); process.stdout.write(String(m.now(65000) - m.now()));",
      "status",
    );
    assert.equal(r.stderr, "");
    assert.equal(r.stdout, "65000");
  });
});

describe("#140 AC7: --help lists exit code 3", () => {
  test("the exit codes line names 3 for the shutdown", async () => {
    const r = await run(copy(), ["--help"]);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stderr.replace(/\s+/g, " "), /Exit codes:.{0,120}\b3\b[^.]{0,60}shuts down/i);
  });
});

describe("#140 AC7: skill and channel rules describe the shutdown signal", () => {
  const flat = (file: string) => fs.readFileSync(file, "utf8").replace(/\*\*/g, "").replace(/\s+/g, " ");
  const files = [
    ["skill", SKILL],
    ["rules", RULES],
  ] as const;

  for (const [name, file] of files) {
    test(`${name}: exit 3 is the shutdown signal, with the steps to take`, () => {
      const t = flat(file);
      assert.match(t, /exit (code )?3/i);
      assert.match(t, /shutdown signal/i);
      assert.match(t, /(finish|stop)[^.]{0,40}current step/i);
      assert.match(t, /commit/i);
      assert.match(t, /handoff note/i);
      assert.match(t, /--notice/);
      assert.match(t, /ready for shutdown/i);
      assert.match(t, /(do not|don't|never|no) (start )?(any )?new work/i);
      assert.match(t, /(do not|don't|never) restart (the|a|your) listener/i);
    });

    test(`${name}: trust rule: only the exit code of the listen command the session started`, () => {
      const t = flat(file);
      assert.match(t, /only[^.]{0,200}(itself|yourself)|(itself|yourself)[^.]{0,200}only/i);
      assert.match(t, /same (text|words|line)/i);
      assert.match(t, /same (text|words|line)[^.]{0,200}(data|`from`|from:)|data[^.]{0,200}same (text|words|line)/i);
    });

    test(`${name}: names the shutdown as the exception to restarting`, () => {
      const t = flat(file);
      assert.match(t, /exception[^.]{0,200}(shutdown|exit (code )?3)|(shutdown|exit (code )?3)[^.]{0,200}exception/i);
    });

    test(`${name}: the old night rule is gone`, () => {
      const t = flat(file);
      assert.doesNotMatch(t, /when a message says/i);
      assert.doesNotMatch(t, /listener may keep running/i);
      assert.doesNotMatch(t, /listener then receives "PC shuts down soon/i);
    });
  }

  test("skill: the sentence that forbids a session without a listener names the exception", () => {
    const sentence = flat(SKILL)
      .split(/(?<=\.) /)
      .find((s) => /without a running listener/i.test(s));
    assert.ok(sentence, "the sentence is gone");
    assert.match(sentence, /shutdown|exit (code )?3/i);
  });

  test("skill: the listen command runs alone, so its exit code is not lost", () => {
    const section = /## Start the listener[\s\S]*?(?=\n## )/.exec(fs.readFileSync(SKILL, "utf8"))?.[0] ?? "";
    const t = section.replace(/\s+/g, " ");
    assert.match(t, /\b(alone|on its own|by itself)\b/i);
    assert.match(t, /pipe/i);
    assert.match(t, /exit code/i);
  });
});

describe("#140 AC8: dry run with two listening sessions", () => {
  test("both get the signal, each session sends one notice and no listener is left running", async () => {
    const c = copy();
    const names = ["Project C", "Other P"];
    const listeners = names.map((n) => start(c, listen(n, 40), JUST_BEFORE));
    await until("both listeners are up", () => presenceFiles(c).length === 2);
    // the scripted session follows the skill: on exit 3 one notice, and no new listener
    await Promise.all(
      listeners.map(async (l, i) => {
        assertSignal(await l.done);
        const name = names[i] ?? "";
        const sent = await run(c, ["send", "--notice", "--session", name, "--", `${name}: ready for shutdown`], AFTER);
        assert.equal(sent.code, 0, sent.stderr);
      }),
    );
    const messages = await listed(c);
    assert.deepEqual(messages.map((m) => m.text).sort(), names.map((n) => `${n}: ready for shutdown`).sort());
    for (const m of messages) assert.deepEqual([m.kind, m.state], ["notice", "closed"]);
    assert.deepEqual(presenceFiles(c), []);
  });
});

describe("#140: tests that start listen from the real checkout do not depend on the clock", () => {
  test("each of them imports helpers/quiet-night.ts", () => {
    const dir = path.join(REPO, "tests", "tools");
    // this file runs temporary copies and sets NIGHT_GUARD_NOW for every run
    const found = fs
      .readdirSync(dir)
      .filter((n) => n.endsWith(".test.ts") && n !== "channel-shutdown.test.ts")
      .filter((n) => {
        const text = fs.readFileSync(path.join(dir, n), "utf8");
        return /"relay\.ts"/.test(text) && /"listen"/.test(text);
      });
    assert.ok(found.length >= 5, `only found ${found.join(", ")}`);
    for (const n of found)
      assert.match(fs.readFileSync(path.join(dir, n), "utf8"), /^import "\.\/helpers\/quiet-night\.ts";$/m, n);
  });
});
