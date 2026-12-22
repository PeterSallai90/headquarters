// #118: listener presence. Run: node --test tests/tools/channel-presence.test.ts
// Every test uses its own temporary store (HQ_CHANNEL_STORE), temporary keys (HQ_RELAY_KEYS) and port 0; the
// real store and the running relay are never touched. Every started process is ended after its test.
//
// Timing: "is it shown as listening" tests use a long stale limit (load must not turn a live listener into a
// dead one); the exact liveness rule is tested on createReader with injected clocks, without any waiting.
import assert from "node:assert/strict";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, afterEach, before, describe, test } from "node:test";
import { pathToFileURL } from "node:url";
import { isolateChannelHome } from "./helpers/temp-home.ts";

const REPO = path.resolve(import.meta.dirname, "..", "..");
const CLI = path.join(REPO, "tools", "channel", "relay.ts");
const SERVER = path.join(REPO, "tools", "channel", "relay-server.ts");
const PRESENCE = path.join(REPO, "tools", "channel", "presence.ts");
const SKILL = path.join(REPO, "tools", "channel", "skill", "listen", "SKILL.md");
const RULES = path.join(REPO, "docs", "channel-rules.md");

const OFF = "stored, nobody listening";
const ON = "listening";
const NOBODY = { sessions: [], accounts: { C: OFF, P: OFF, L: OFF } };

// tools/channel/presence.ts as the technical plan describes it (loaded at run time).
interface Listener {
  session: string;
  account: string;
  pid: number;
}
interface Deps {
  mono(): number;
  wall(): number;
  alive(pid: number): boolean;
}
interface Writer {
  beat(): void;
  tick(): void;
  remove(): void;
}
interface Presence {
  presenceDir(): string;
  heartbeatMs(): number;
  staleMs(): number;
  createReader(staleMs: number, deps?: Partial<Deps>): { live(dir: string): Listener[] };
  createWriter(
    dir: string,
    who: { session: string; account: string },
    heartbeatMs: number,
    onFail: (code: string) => void,
  ): Writer;
  cleanPresence(dir: string, staleMs: number): void;
}
const presence = async () => (await import(pathToFileURL(PRESENCE).href)) as Presence;

let root: string;
let counter = 0;
const children = new Set<ChildProcess>();

before(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "hq-presence-"));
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
after(() => {
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(what: string, cond: () => boolean | Promise<boolean>, ms = 30_000): Promise<void> {
  const t0 = Date.now();
  while (!(await cond())) {
    if (Date.now() - t0 > ms) assert.fail(`timed out after ${ms} ms: ${what}`);
    await sleep(50);
  }
}

function newStore(): string {
  counter += 1;
  const dir = path.join(root, `t${counter}`);
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, "store.jsonl");
}
const presenceOf = (store: string) => path.join(path.dirname(store), "presence");

type Extra = Record<string, string>;
// Fails loudly without a temporary store, so the real one can never be used by accident.
function childEnv(store: string, extra: Extra = {}): NodeJS.ProcessEnv {
  if (!store || !path.resolve(store).startsWith(os.tmpdir())) throw new Error("the store must be in the temp dir");
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("HQ_CHANNEL_") || k.startsWith("HQ_RELAY_")) delete env[k];
  env.HQ_CHANNEL_STORE = store;
  // #120: a started relay keeps its machine file next to the store, never in the real channel folder.
  env.HQ_RELAY_MACHINE = path.join(path.dirname(store), "machine.json");
  return { ...env, ...extra };
}

const timing = (heartbeat: number, stale: number): Extra => ({
  HQ_CHANNEL_HEARTBEAT_SECONDS: String(heartbeat),
  HQ_CHANNEL_STALE_SECONDS: String(stale),
});
const FAST = timing(0.2, 30);

interface Result {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

function start(store: string, args: string[], extra: Extra = {}, nodeArgs: string[] = []) {
  const child = spawn(process.execPath, [...nodeArgs, CLI, ...args], {
    env: childEnv(store, extra),
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.add(child);
  const out: Buffer[] = [];
  let err = "";
  child.stdout.on("data", (d: Buffer) => out.push(d));
  child.stderr.on("data", (d: Buffer) => {
    err += d.toString("utf8");
  });
  const done = new Promise<Result>((resolve) => {
    child.on("close", (code, signal) =>
      resolve({ code, signal, stdout: Buffer.concat(out).toString("utf8"), stderr: err }),
    );
  });
  const running = () => child.exitCode === null && child.signalCode === null;
  return { child, done, running, stderr: () => err };
}
const run = (store: string, args: string[], extra: Extra = {}) => start(store, args, extra).done;

const listenArgs = (session?: string, extra: string[] = [], timeout = 120) => [
  "listen",
  ...(session === undefined ? [] : ["--session", session]),
  ...extra,
  "--timeout",
  String(timeout),
];

interface PFile {
  name: string;
  v: number;
  session: string;
  account: string;
  pid: number;
  beat: number;
  at: string;
}

function files(store: string): PFile[] {
  let names: string[];
  try {
    names = fs.readdirSync(presenceOf(store));
  } catch {
    return [];
  }
  const found: PFile[] = [];
  for (const name of names.filter((n) => n.endsWith(".json"))) {
    try {
      found.push({ name, ...JSON.parse(fs.readFileSync(path.join(presenceOf(store), name), "utf8")) });
    } catch {
      /* corrupt on purpose, or being renamed */
    }
  }
  return found;
}
const allNames = (store: string): string[] => {
  try {
    return fs.readdirSync(presenceOf(store)).sort();
  } catch {
    return [];
  }
};
const fileOf = (store: string, pid: number | undefined) => files(store).find((f) => f.pid === pid);
const present = (store: string, pid: number | undefined) =>
  until(`presence of process ${pid}`, () => fileOf(store, pid) !== undefined);

// Puts a presence file of a fake listener. ageMs: how old its file time is (negative: in the future).
function put(dir: string, content: Partial<Omit<PFile, "name">> | string, ageMs = 0, name?: string): string {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name ?? `${crypto.randomUUID()}.json`);
  const body =
    typeof content === "string"
      ? content
      : JSON.stringify({
          v: 1,
          session: "",
          account: "",
          pid: process.pid,
          beat: 1,
          at: new Date().toISOString(),
          ...content,
        });
  fs.writeFileSync(file, body);
  age(file, ageMs);
  return file;
}
function age(file: string, ageMs: number, now = Date.now()): void {
  const t = new Date(now - ageMs);
  fs.utimesSync(file, t, t);
}
const deadPid = (): number => {
  const r = spawnSync(process.execPath, ["-e", ""]);
  assert.ok(r.pid > 0);
  return r.pid;
};
const DAY = 86_400_000;

// A message for a listener with --account carries that account (one without an account would be taken too, #120).
async function inbox(store: string, text: string, session?: string, account?: string) {
  const to = [...(session === undefined ? [] : ["--session", session]), ...(account ? ["--account", account] : [])];
  const r = await run(store, ["inbox", text, ...to]);
  assert.equal(r.code, 0, r.stderr);
  return JSON.parse(r.stdout).id as string;
}
async function list(store: string) {
  const r = await run(store, ["list"]);
  assert.equal(r.code, 0, r.stderr);
  return r.stdout
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}
const warnings = (stderr: string) => stderr.split("\n").filter((l) => l.startsWith("warning:"));

// ---- the relay ----
interface Relay {
  port: number;
  store: string;
  readKey: string;
  writeCode: string;
  stderr: () => string;
}
const secret = () => crypto.randomBytes(24).toString("base64url");

async function startRelay(store: string, extra: Extra = {}): Promise<Relay> {
  const keysFile = path.join(path.dirname(store), "relay-keys.json");
  const keys = { readKey: secret(), writeCode: secret() };
  fs.writeFileSync(keysFile, JSON.stringify(keys));
  const child = spawn(process.execPath, [SERVER, "--port", "0"], {
    env: childEnv(store, { HQ_RELAY_KEYS: keysFile, ...extra }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.add(child);
  let out = "";
  let err = "";
  child.stderr.on("data", (d: Buffer) => {
    err += d.toString("utf8");
  });
  const port = await new Promise<number>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`no listening line. stderr: ${err}`)), 30_000);
    child.stdout.on("data", (d: Buffer) => {
      out += d.toString("utf8");
      const m = /"listening":"127\.0\.0\.1:(\d+)"/.exec(out);
      if (m) {
        clearTimeout(t);
        resolve(Number(m[1]));
      }
    });
    child.once("close", (c) => {
      clearTimeout(t);
      reject(new Error(`relay exited ${c}: ${err}`));
    });
  });
  return { port, store, ...keys, stderr: () => err };
}

function req(port: number, method: string, url: string, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; text: string }>((resolve, reject) => {
    const r = http.request({ host: "127.0.0.1", port, method, path: url, headers, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (d: Buffer) => chunks.push(d));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8") }));
    });
    r.on("error", reject);
    r.end();
  });
}
const bearer = (key: string) => ({ authorization: `Bearer ${key}` });

interface Answer {
  sessions: { session: string; account: string; state: string }[];
  accounts: Record<string, string>;
}
async function getPresence(r: Relay): Promise<Answer> {
  const res = await req(r.port, "GET", "/presence", bearer(r.readKey));
  assert.equal(res.status, 200, res.text);
  return JSON.parse(res.text) as Answer;
}
const names = (a: Answer) => a.sessions.map((s) => s.session);

// ---------------------------------------------------------------------------------------------------------

describe("#118 AC1: a running listener writes presence and /presence shows it", () => {
  test("the file has session, account, process id, a rising counter and a time; the store is not touched", async () => {
    const store = newStore();
    const l = start(store, listenArgs("  Project C ", ["--account", "C"]), FAST);
    await present(store, l.child.pid);
    const first = fileOf(store, l.child.pid) as PFile;
    assert.equal(first.v, 1);
    assert.equal(first.session, "Project C");
    assert.equal(first.account, "C");
    assert.ok(Number.isInteger(first.beat) && first.beat > 0);
    assert.ok(Number.isFinite(Date.parse(first.at)));
    assert.match(first.name, /^[0-9a-f-]{36}\.json$/);
    await until("the counter rises", () => (fileOf(store, l.child.pid)?.beat ?? 0) >= first.beat + 3);
    assert.equal(files(store).length, 1, "one file per listener");
    assert.ok(!fs.existsSync(store), "a heartbeat must not create or write the store");
    assert.ok(l.running());
  });

  test("a listener without --session and --account writes empty strings", async () => {
    const store = newStore();
    const l = start(store, listenArgs(), FAST);
    await present(store, l.child.pid);
    const f = fileOf(store, l.child.pid) as PFile;
    assert.equal(f.session, "");
    assert.equal(f.account, "");
  });

  test("with the default settings the listener shows as listening within 35 seconds of its start", async () => {
    const store = newStore();
    const relay = await startRelay(store);
    const t0 = Date.now();
    const l = start(store, listenArgs("Project C", ["--account", "C"]));
    await until("listening", async () => (await getPresence(relay)).accounts.C === ON, 35_000);
    assert.ok(Date.now() - t0 < 35_000);
    assert.deepEqual(await getPresence(relay), {
      sessions: [{ session: "Project C", account: "C", state: ON }],
      accounts: { C: ON, P: OFF, L: OFF },
    });
    assert.ok(l.running());
  });

  test("a listener stays listening long after the stale limit, also when the relay was not asked meanwhile", async () => {
    const store = newStore();
    const env = timing(0.2, 5);
    const asked = await startRelay(store, env);
    const idle = await startRelay(store, env);
    const l = start(store, listenArgs("Project C", ["--account", "C"]), env);
    await present(store, l.child.pid);
    assert.equal((await getPresence(idle)).accounts.C, ON);
    const t0 = Date.now();
    while (Date.now() - t0 < 7000) {
      assert.equal((await getPresence(asked)).accounts.C, ON);
      await sleep(500);
    }
    assert.equal((await getPresence(idle)).accounts.C, ON, "relay not asked for longer than the stale limit");
  });

  test("a killed listener shows as not listening although its file stays, and does not block a new one", async () => {
    const store = newStore();
    const relay = await startRelay(store, FAST);
    const l = start(store, listenArgs("Project C", ["--account", "C"]), FAST);
    await present(store, l.child.pid);
    assert.equal((await getPresence(relay)).accounts.C, ON);
    l.child.kill("SIGKILL");
    await l.done;
    assert.equal(allNames(store).filter((n) => n.endsWith(".json")).length, 1, "the crash leftover");
    // the stale limit is 30 s: the gone process alone is enough
    assert.deepEqual(await getPresence(relay), NOBODY);
    const next = start(store, listenArgs("Project C"), FAST);
    await present(store, next.child.pid);
    assert.ok(next.running());
  });

  test("a process that lives but stops beating stops being shown after the stale limit", async () => {
    const store = newStore();
    const relay = await startRelay(store, timing(0.2, 3));
    put(presenceOf(store), { session: "Project C", account: "C" });
    assert.equal((await getPresence(relay)).accounts.C, ON);
    await until("not listening", async () => (await getPresence(relay)).accounts.C === OFF, 20_000);
    assert.deepEqual(await getPresence(relay), NOBODY);
  });

  test("the defaults are 30 and 90 seconds; decimals work", async (t) => {
    const p = await presence();
    const keep = [process.env.HQ_CHANNEL_HEARTBEAT_SECONDS, process.env.HQ_CHANNEL_STALE_SECONDS];
    t.after(() => {
      for (const [i, k] of ["HQ_CHANNEL_HEARTBEAT_SECONDS", "HQ_CHANNEL_STALE_SECONDS"].entries()) {
        if (keep[i] === undefined) delete process.env[k];
        else process.env[k] = keep[i];
      }
    });
    delete process.env.HQ_CHANNEL_HEARTBEAT_SECONDS;
    delete process.env.HQ_CHANNEL_STALE_SECONDS;
    assert.equal(p.heartbeatMs(), 30_000);
    assert.equal(p.staleMs(), 90_000);
    process.env.HQ_CHANNEL_HEARTBEAT_SECONDS = "0.5";
    process.env.HQ_CHANNEL_STALE_SECONDS = "2.5";
    assert.equal(p.heartbeatMs(), 500);
    assert.equal(p.staleMs(), 2500);
  });

  const BAD = ["", "0", "-1", "abc", "86401"];
  for (const name of ["HQ_CHANNEL_HEARTBEAT_SECONDS", "HQ_CHANNEL_STALE_SECONDS"]) {
    test(`an empty or invalid ${name} exits 1 (listen, delete --old, relay)`, async () => {
      const store = newStore();
      const keysFile = path.join(path.dirname(store), "relay-keys.json");
      fs.writeFileSync(keysFile, JSON.stringify({ readKey: secret(), writeCode: secret() }));
      for (const value of BAD) {
        const env = { [name]: value };
        for (const args of [
          ["listen", "--timeout", "1"],
          ["delete", "--old"],
        ]) {
          const r = await run(store, args, env);
          assert.equal(r.code, 1, `${args[0]} with "${value}"`);
          assert.notEqual(r.stderr.trim(), "");
        }
        const s = spawnSync(process.execPath, [SERVER, "--port", "0"], {
          env: childEnv(store, { HQ_RELAY_KEYS: keysFile, ...env }),
          timeout: 10_000,
          killSignal: "SIGKILL",
        });
        assert.equal(s.status, 1, `relay with "${value}"`);
      }
    });
  }

  test("listen refuses a stale limit that is not greater than the heartbeat", async () => {
    const store = newStore();
    for (const [hb, stale] of [
      [5, 5],
      [5, 1],
    ]) {
      const r = await run(store, ["listen", "--timeout", "1"], timing(hb, stale));
      assert.equal(r.code, 1, `${hb}/${stale}`);
    }
    assert.deepEqual(allNames(store), []);
  });
});

describe("#118 AC2 and AC4: the liveness rule (createReader, injected clocks)", () => {
  const STALE = 90_000;
  async function setup() {
    const p = await presence();
    const dir = presenceOf(newStore());
    const clock = { mono: 1_000_000, wall: Date.now() };
    const dead = new Set<number>();
    const reader = p.createReader(STALE, {
      mono: () => clock.mono,
      wall: () => clock.wall,
      alive: (pid) => !dead.has(pid),
    });
    const pass = (ms: number) => {
      clock.mono += ms;
      clock.wall += ms;
    };
    // writes a presence file whose file time is ageMs before the injected wall clock
    const write = (c: Partial<PFile>, ageMs: number, name = "a.json") => age(put(dir, c, 0, name), ageMs, clock.wall);
    const live = () => reader.live(dir);
    return { dir, clock, dead, pass, write, live };
  }

  test("a fresh file is live at first look with session, account and process id", async () => {
    const s = await setup();
    s.write({ session: "Project C", account: "C", pid: 4321 }, 1000);
    const found = s.live();
    assert.equal(found.length, 1);
    assert.equal(found[0].session, "Project C");
    assert.equal(found[0].account, "C");
    assert.equal(found[0].pid, 4321);
  });

  test("a counter that does not move dies after the stale limit, counted from the file time", async () => {
    const s = await setup();
    s.write({}, 60_000);
    assert.equal(s.live().length, 1);
    s.pass(20_000);
    assert.equal(s.live().length, 1);
    s.pass(11_000);
    assert.equal(s.live().length, 0);
  });

  test("a moving counter keeps it live for as long as it moves", async () => {
    const s = await setup();
    for (let beat = 1; beat <= 20; beat++) {
      s.write({ beat }, 0);
      assert.equal(s.live().length, 1, `beat ${beat}`);
      s.pass(30_000);
    }
    s.pass(60_000);
    assert.equal(s.live().length, 0);
  });

  test("an old leftover whose process id was reused is never live", async () => {
    const s = await setup();
    s.write({ pid: process.pid }, DAY);
    for (let i = 0; i < 5; i++) {
      assert.equal(s.live().length, 0);
      s.pass(30_000);
    }
  });

  test("a wrong file time (past or future) with a moving counter is live on the second look", async () => {
    for (const wrong of [DAY, -DAY]) {
      const s = await setup();
      s.write({ beat: 1 }, wrong);
      assert.equal(s.live().length, 0);
      s.pass(1000);
      s.write({ beat: 2 }, wrong);
      assert.equal(s.live().length, 1, `file time off by ${wrong} ms`);
      s.pass(91_000);
      assert.equal(s.live().length, 0);
    }
  });

  test("a counter that moved while nobody looked proves nothing: an old file is not live", async () => {
    const s = await setup();
    s.write({ beat: 1 }, 0);
    assert.equal(s.live().length, 1);
    s.pass(3_600_000);
    s.write({ beat: 50 }, 600_000);
    assert.equal(s.live().length, 0);
  });

  test("a counter that moved while nobody looked, with a fresh file, is live", async () => {
    const s = await setup();
    s.write({ beat: 1 }, 0);
    s.live();
    s.pass(3_600_000);
    s.write({ beat: 120 }, 5000);
    assert.equal(s.live().length, 1);
  });

  test("a wall-clock time in the file far in the future or past changes nothing", async () => {
    for (const at of ["2099-01-01T00:00:00.000Z", "1980-01-01T00:00:00.000Z"]) {
      const s = await setup();
      s.write({ at, beat: 1 }, 0);
      assert.equal(s.live().length, 1, at);
      s.pass(60_000);
      s.write({ at, beat: 2 }, 0);
      assert.equal(s.live().length, 1, at);
      s.pass(91_000);
      assert.equal(s.live().length, 0, at);
    }
  });

  test("a changed wall clock neither kills a beating listener nor revives a dead one", async () => {
    for (const jump of [DAY, -DAY, 3_600_000, -3_600_000]) {
      const s = await setup();
      s.write({ beat: 1 }, 0, "live.json");
      s.write({ beat: 1, session: "gone" }, 2 * DAY, "dead.json");
      assert.equal(s.live().length, 1);
      s.clock.wall += jump;
      s.clock.mono += 30_000;
      s.write({ beat: 2 }, 0, "live.json");
      // the dead one's file time now looks fresh by the new wall clock
      age(path.join(s.dir, "dead.json"), 0, s.clock.wall);
      assert.deepEqual(
        s.live().map((l) => l.session),
        [""],
        `jump ${jump}`,
      );
      s.clock.wall -= jump;
      assert.deepEqual(
        s.live().map((l) => l.session),
        [""],
        `jump back ${jump}`,
      );
    }
  });

  test("a gone process is not live at once, even with a fresh file and a known counter", async () => {
    const s = await setup();
    s.write({ pid: 777 }, 0);
    assert.equal(s.live().length, 1);
    s.dead.add(777);
    assert.equal(s.live().length, 0);
  });

  test("with the real clock and process check: the own process is live, a finished one is not", async () => {
    const p = await presence();
    const dir = presenceOf(newStore());
    put(dir, { session: "mine", pid: process.pid });
    put(dir, { session: "finished", pid: deadPid() });
    assert.deepEqual(
      p
        .createReader(STALE)
        .live(dir)
        .map((l) => l.session),
      ["mine"],
    );
  });

  test("corrupt, oversized, unreadable and temporary files are not listening; the good one still is", async () => {
    const s = await setup();
    const bad: (string | Partial<PFile>)[] = [
      "",
      "{",
      "null",
      "[1]",
      '"text"',
      { pid: 0 },
      { pid: -1 },
      { pid: 1.5 },
      { pid: "12" as unknown as number },
      { beat: 0 },
      { beat: "1" as unknown as number },
      { session: 5 as unknown as string },
      { session: "x".repeat(5000) },
    ];
    bad.forEach((c, i) => {
      put(s.dir, c, 0, `bad${i}.json`);
    });
    put(s.dir, { session: "temporary" }, 0, "half.tmp");
    fs.mkdirSync(path.join(s.dir, "folder.json"));
    s.write({ session: "good" }, 0, "good.json");
    assert.deepEqual(
      s.live().map((l) => l.session),
      ["good"],
    );
  });

  test("a missing folder, and a plain file in its place, give an empty list", async () => {
    const p = await presence();
    const dir = presenceOf(newStore());
    assert.deepEqual(p.createReader(STALE).live(dir), []);
    fs.writeFileSync(dir, "not a folder");
    assert.deepEqual(p.createReader(STALE).live(dir), []);
  });
});

describe("#118 AC4: the writer beats on time passed and on a wall-clock jump", () => {
  test("tick does nothing before the interval, beats at once after the wall clock jumps either way", async (t) => {
    const p = await presence();
    const dir = presenceOf(newStore());
    const fails: string[] = [];
    const w = p.createWriter(dir, { session: "s", account: "P" }, 600_000, (c) => fails.push(c));
    const read = () => {
      const all = fs.readdirSync(dir);
      assert.equal(all.length, 1, `one file, no temporary leftovers: ${all}`);
      return JSON.parse(fs.readFileSync(path.join(dir, all[0]), "utf8")) as PFile;
    };
    w.beat();
    const first = read();
    assert.equal(first.pid, process.pid);
    w.tick();
    assert.equal(read().beat, first.beat);

    const realNow = Date.now;
    let shift = 3_600_000;
    t.mock.method(Date, "now", () => realNow() + shift);
    w.tick();
    const forward = read().beat;
    assert.ok(forward > first.beat, "beat after a forward jump");
    w.tick();
    assert.equal(read().beat, forward, "one beat per jump");
    shift = -3_600_000;
    w.tick();
    assert.ok(read().beat > forward, "beat after a backward jump");

    w.remove();
    assert.deepEqual(fs.readdirSync(dir), []);
    w.remove();
    assert.deepEqual(fails, []);
  });

  test("a failing beat calls onFail with a code without a path and does not throw", async () => {
    const p = await presence();
    const dir = presenceOf(newStore());
    fs.writeFileSync(dir, "not a folder");
    const fails: string[] = [];
    const w = p.createWriter(dir, { session: "s", account: "" }, 100, (c) => fails.push(c));
    w.beat();
    w.beat();
    w.remove();
    assert.ok(fails.length >= 1);
    for (const code of fails) assert.match(code, /^[A-Za-z0-9_]+$/);
  });
});

describe("#118 AC2: clean-up of crash leftovers", () => {
  // Returns the names that must stay.
  function leftovers(store: string): string[] {
    const dir = presenceOf(store);
    put(dir, { pid: deadPid(), session: "crash" }, DAY, "dead-old.json");
    put(dir, { pid: process.pid, session: "reused" }, DAY, "alive-old.json");
    put(dir, "{ half", DAY, "corrupt-old.json");
    put(dir, "half", DAY, "old.tmp");
    put(dir, { pid: process.pid, session: "fresh" }, 0, "fresh.json");
    put(dir, "not ours", DAY, "other.txt");
    return ["fresh.json", "other.txt"];
  }

  test("delete --old removes old presence files, also when there is no message to remove", async () => {
    const store = newStore();
    const keep = leftovers(store);
    const r = await run(store, ["delete", "--old"]);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), { removed: 0 });
    assert.deepEqual(allNames(store), keep);
  });

  test("a listen start removes old presence files too", async () => {
    const store = newStore();
    const keep = leftovers(store);
    const l = start(store, listenArgs("new"), FAST);
    await present(store, l.child.pid);
    const own = fileOf(store, l.child.pid)?.name;
    assert.deepEqual(
      allNames(store).filter((n) => n !== own && !n.endsWith(".lock") && !n.endsWith(".tmp")),
      keep,
    );
    assert.ok(!allNames(store).includes("old.tmp"));
  });

  test("delete --old never removes a running listener's file", async () => {
    const store = newStore();
    const env = timing(0.2, 5);
    const l = start(store, listenArgs("live"), env);
    await present(store, l.child.pid);
    const name = fileOf(store, l.child.pid)?.name;
    await sleep(6000); // older than the stale limit since its start
    assert.equal((await run(store, ["delete", "--old"], env)).code, 0);
    assert.equal(fileOf(store, l.child.pid)?.name, name);
  });

  test("leftovers never show as listening, with or without clean-up; a missing folder is no error", async () => {
    const store = newStore();
    const relay = await startRelay(store);
    const dir = presenceOf(store);
    put(dir, { pid: deadPid(), session: "crash", account: "C" });
    put(dir, { session: "reused", account: "P" }, DAY);
    put(dir, "{ half");
    assert.deepEqual(await getPresence(relay), NOBODY);
    const p = await presence();
    p.cleanPresence(presenceOf(newStore()), 90_000);
  });

  test("a removed presence file or folder is written again by the next beat", async () => {
    const store = newStore();
    const l = start(store, listenArgs("s"), FAST);
    await present(store, l.child.pid);
    fs.rmSync(presenceOf(store), { recursive: true, force: true, maxRetries: 5 });
    await present(store, l.child.pid);
    assert.ok(l.running());
  });
});

describe("#118 AC3: one listener per session", () => {
  test("a second listener for the same session exits 1; the first keeps listening and takes messages", async () => {
    const store = newStore();
    const first = start(store, listenArgs("Project C", ["--account", "C"]), FAST);
    await present(store, first.child.pid);
    for (const name of ["Project C", "  project   c (x)", "PROJECT C"]) {
      const second = await run(store, listenArgs(name, [], 20), FAST);
      assert.equal(second.code, 1, `"${name}": ${second.stderr}`);
      assert.match(second.stderr, /already listening/i);
      assert.ok(second.stderr.includes(String(first.child.pid)), "names the process");
      assert.equal(second.stdout, "");
      assert.ok(!second.stderr.includes(path.dirname(store)));
    }
    assert.ok(first.running());
    assert.equal(files(store).length, 1);
    assert.equal(files(store)[0].pid, first.child.pid);
    assert.deepEqual(
      allNames(store).filter((n) => n.endsWith(".lock")),
      [],
    );
    const beat = files(store)[0].beat;
    await until("the first still beats", () => (files(store)[0]?.beat ?? 0) > beat);
    await inbox(store, "for the first", "Project C", "C");
    const r = await first.done;
    assert.equal(r.code, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).text, "for the first");
  });

  test("the look with --timeout 0 obeys the rule and writes no presence file", async () => {
    const store = newStore();
    const first = start(store, listenArgs("s"), FAST);
    await present(store, first.child.pid);
    const same = await run(store, listenArgs("s", [], 0), FAST);
    assert.equal(same.code, 1, same.stderr);
    assert.match(same.stderr, /already listening/i);
    const other = await run(store, listenArgs("other", [], 0), FAST);
    assert.equal(other.code, 2, other.stderr);
    assert.equal(files(store).length, 1);
    const empty = newStore();
    assert.equal((await run(empty, listenArgs("s", [], 0), FAST)).code, 2);
    assert.ok(!fs.existsSync(presenceOf(empty)));
  });

  test("another session, no session, and names that normalise to nothing are not limited", async () => {
    const store = newStore();
    const all = [];
    for (const session of ["X", "Y", undefined, undefined, "(x)", "(x)"]) {
      const l = start(store, listenArgs(session, ["--account", "C"]), FAST);
      await present(store, l.child.pid);
      all.push(l);
    }
    for (const l of all) assert.ok(l.running(), l.stderr());
    assert.equal(files(store).length, 6);
  });

  test("8 listeners for one session started at the same moment: exactly one stays", async () => {
    for (let round = 0; round < 3; round++) {
      const store = newStore();
      const all = Array.from({ length: 8 }, () => start(store, listenArgs("Project C"), FAST));
      await until("7 of 8 ended", () => all.filter((l) => !l.running()).length >= 7, 60_000);
      await sleep(1000);
      const alive = all.filter((l) => l.running());
      assert.equal(alive.length, 1, `round ${round}`);
      for (const l of all.filter((x) => x !== alive[0])) {
        const r = await l.done;
        assert.equal(r.code, 1, r.stderr);
        assert.match(r.stderr, /already listening/i);
      }
      await present(store, alive[0].child.pid);
      assert.equal(files(store).length, 1);
      await inbox(store, "one", "Project C");
      assert.equal((await alive[0].done).code, 0);
    }
  });

  test("a file of a live process with a fresh time blocks its session", async () => {
    const store = newStore();
    put(presenceOf(store), { session: "Project C" });
    const r = await run(store, listenArgs("project c", [], 10), FAST);
    assert.equal(r.code, 1, r.stderr);
    assert.match(r.stderr, /already listening/i);
  });

  test("a leftover (gone process, old file, corrupt) does not block its session", async () => {
    const store = newStore();
    const dir = presenceOf(store);
    put(dir, { session: "s", pid: deadPid() });
    put(dir, { session: "s" }, DAY);
    put(dir, "{ half");
    fs.mkdirSync(path.join(dir, "unreadable.json"));
    const l = start(store, listenArgs("s"), FAST);
    await present(store, l.child.pid);
    assert.ok(l.running(), l.stderr());
    await inbox(store, "go", "s");
    assert.equal((await l.done).code, 0);
  });

  test("a claim lock left by a crash (old) does not stop listening", async () => {
    const store = newStore();
    put(presenceOf(store), "1", 120_000, "listen.lock");
    const l = start(store, listenArgs("s"), FAST);
    await present(store, l.child.pid);
    assert.ok(l.running(), l.stderr());
  });

  test("a claim lock that stays busy gives one warning and the listener listens anyway", async () => {
    const store = newStore();
    put(presenceOf(store), "1", 0, "listen.lock");
    const l = start(store, listenArgs("s"), FAST);
    await present(store, l.child.pid);
    assert.ok(l.running(), l.stderr());
    await inbox(store, "go", "s");
    const r = await l.done;
    assert.equal(r.code, 0, r.stderr);
    assert.equal(warnings(r.stderr).length, 1, r.stderr);
  });
});

describe("#118 AC5: heartbeats and messages do not disturb each other", () => {
  test("100 messages written while 5 listeners beat all arrive; presence never appears in list", async () => {
    const store = newStore();
    const listeners = Array.from({ length: 5 }, (_, i) => start(store, listenArgs(`busy ${i}`), timing(0.05, 60)));
    for (const l of listeners) await present(store, l.child.pid);
    const sent: string[] = [];
    let next = 0;
    await Promise.all(
      Array.from({ length: 10 }, async () => {
        while (next < 100) sent.push(await inbox(store, `message ${next++}`, "somebody else"));
      }),
    );
    for (const l of listeners) assert.ok(l.running(), l.stderr());
    assert.equal(files(store).length, 5);
    const all = await list(store);
    assert.deepEqual(all.map((m) => m.id).sort(), sent.sort());
    for (const m of all) assert.ok(!("pid" in m) && !("beat" in m));
  });

  test("heartbeats go on while the store lock is held", async () => {
    const store = newStore();
    fs.writeFileSync(`${store}.lock`, "1");
    const l = start(store, listenArgs("s"), FAST);
    await present(store, l.child.pid);
    const beat = fileOf(store, l.child.pid)?.beat ?? 0;
    await until("beats", () => (fileOf(store, l.child.pid)?.beat ?? 0) >= beat + 3, 20_000);
    fs.rmSync(`${store}.lock`, { force: true });
  });

  test("a listener that beats very often still takes a 100 KB message unchanged and exits 0", async () => {
    const store = newStore();
    const l = start(store, listenArgs("s"), timing(0.01, 30));
    await present(store, l.child.pid);
    const text = "ű".repeat(51_200);
    const env = childEnv(store);
    const w = spawnSync(process.execPath, [CLI, "inbox", "--stdin", "--session", "s"], { env, input: text });
    assert.equal(w.status, 0, String(w.stderr));
    const r = await l.done;
    assert.equal(r.code, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).text, text);
  });
});

describe("#118 AC6: the presence file is removed when listen ends", () => {
  test("after a message (exit 0)", async () => {
    const store = newStore();
    const l = start(store, listenArgs("s"), FAST);
    await present(store, l.child.pid);
    await inbox(store, "go", "s");
    const r = await l.done;
    assert.equal(r.code, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).text, "go");
    assert.deepEqual(allNames(store), []);
  });

  test("after the timeout (exit 2, not early)", async () => {
    const store = newStore();
    const t0 = Date.now();
    const l = start(store, listenArgs("s", [], 3), FAST);
    await present(store, l.child.pid);
    const r = await l.done;
    assert.equal(r.code, 2, r.stderr);
    assert.ok(Date.now() - t0 >= 3000);
    assert.equal(r.stdout, "");
    assert.deepEqual(allNames(store), []);
  });

  test("after an error (exit 1)", async () => {
    const store = newStore();
    const l = start(store, listenArgs("s"), FAST);
    await present(store, l.child.pid);
    fs.mkdirSync(store); // the store becomes unreadable
    const r = await l.done;
    assert.equal(r.code, 1, r.stderr);
    assert.deepEqual(allNames(store), []);
  });

  // A real signal can be sent only on POSIX: on Windows child.kill runs no handler. There a preload emits the
  // signal inside the listener as soon as it beats and has a handler (which needs an asynchronous wait loop).
  const emitter = () => {
    const file = path.join(root, "emit-signal.mjs");
    fs.writeFileSync(
      file,
      `import fs from "node:fs";
const sig = process.env.HQ_TEST_SIGNAL;
const t = setInterval(() => {
  let files = [];
  try { files = fs.readdirSync(process.env.HQ_TEST_PRESENCE_DIR).filter((f) => f.endsWith(".json")); } catch {}
  if (files.length > 0 && process.listenerCount(sig) > 0) { clearInterval(t); process.emit(sig, sig); }
}, 50);
t.unref();
`,
    );
    return pathToFileURL(file).href;
  };
  const signals: NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];
  if (process.platform === "win32") signals.push("SIGBREAK");
  for (const sig of signals) {
    test(`${sig}: the file is removed and the exit code is 128 + the signal number`, async () => {
      const store = newStore();
      const env = { ...FAST, HQ_TEST_SIGNAL: sig, HQ_TEST_PRESENCE_DIR: presenceOf(store) };
      const r = await start(store, listenArgs("s", [], 15), env, ["--import", emitter()]).done;
      assert.equal(r.code, 128 + os.constants.signals[sig], r.stderr);
      assert.equal(r.stdout, "");
      assert.deepEqual(allNames(store), []);
    });
  }

  for (const sig of ["SIGINT", "SIGTERM"] as const) {
    test(`a real ${sig} removes the file`, { skip: process.platform === "win32" }, async () => {
      const store = newStore();
      const l = start(store, listenArgs("s"), FAST);
      await present(store, l.child.pid);
      await sleep(500);
      l.child.kill(sig);
      const r = await l.done;
      assert.equal(r.code, 128 + os.constants.signals[sig], r.stderr);
      assert.deepEqual(allNames(store), []);
    });
  }
});

describe("#118 AC6: presence problems never stop listen", () => {
  test("a presence folder that cannot be written: one warning without a path, a message is still taken", async () => {
    const store = newStore();
    fs.writeFileSync(presenceOf(store), "a file where the folder should be");
    const env = timing(0.1, 30);
    const l = start(store, listenArgs("s"), env);
    await until("the warning", () => warnings(l.stderr()).length > 0);
    await sleep(1500); // many more beats
    assert.ok(l.running(), l.stderr());
    const second = start(store, listenArgs("s"), env);
    await until("its warning", () => warnings(second.stderr()).length > 0);
    assert.ok(second.running(), "without presence both listen");
    await inbox(store, "go", "s");
    const results = await Promise.all(
      [l, second].map(async (x) => {
        await until("one took it", () => !l.running() || !second.running());
        if (x.running()) return null;
        return x.done;
      }),
    );
    const r = results.find((x) => x !== null);
    assert.ok(r);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).text, "go");
    assert.equal(warnings(r.stderr).length, 1, r.stderr);
    assert.match(warnings(r.stderr)[0], /presence cannot be written \([A-Z]+\)/);
    assert.ok(!r.stderr.includes(path.dirname(store)), r.stderr);
  });

  test("unreadable and corrupt presence files do not stop listen", async () => {
    const store = newStore();
    const dir = presenceOf(store);
    put(dir, "\u0000\u0001 garbage");
    fs.mkdirSync(path.join(dir, "unreadable.json"));
    const l = start(store, listenArgs("s"), FAST);
    await present(store, l.child.pid);
    await inbox(store, "go", "s");
    const r = await l.done;
    assert.equal(r.code, 0, r.stderr);
  });

  test("wait writes no presence and behaves as before (answer 0, timeout 2)", async () => {
    const store = newStore();
    const sent = await run(store, ["send", "q?", "--session", "s"], FAST);
    const id = JSON.parse(sent.stdout).id as string;
    const t = await run(store, ["wait", id, "--timeout", "1"], FAST);
    assert.equal(t.code, 2, t.stderr);
    assert.equal(t.stdout, "");
    const w = start(store, ["wait", id, "--timeout", "60"], FAST);
    await sleep(500);
    assert.equal((await run(store, ["answer", id, "yes"])).code, 0);
    const r = await w.done;
    assert.equal(r.code, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).answer.text, "yes");
    assert.ok(!fs.existsSync(presenceOf(store)));
  });
});

describe("#118 AC7: GET /presence", () => {
  test("401 without or with a wrong key, 405 for POST, lockout as for the other reads", async () => {
    const relay = await startRelay(newStore());
    assert.equal((await req(relay.port, "GET", "/presence")).status, 401);
    assert.equal((await req(relay.port, "GET", "/presence", { "x-write-code": relay.writeCode })).status, 401);
    assert.equal((await req(relay.port, "GET", `/presence?readKey=${relay.readKey}`)).status, 401);
    assert.equal((await req(relay.port, "POST", "/presence", bearer(relay.readKey))).status, 405);
    for (let i = 0; i < 5; i++)
      assert.equal((await req(relay.port, "GET", "/presence", bearer("wrong-wrong-wrong-key"))).status, 401);
    assert.equal((await req(relay.port, "GET", "/presence", bearer(relay.readKey))).status, 429);
  });

  test("empty case: empty list and three accounts, 200; also with a missing or unusable folder", async () => {
    const store = newStore();
    const relay = await startRelay(store);
    assert.deepEqual(await getPresence(relay), NOBODY);
    assert.ok(!fs.existsSync(presenceOf(store)), "reading creates nothing");
    fs.mkdirSync(presenceOf(store));
    assert.deepEqual(await getPresence(relay), NOBODY);
    fs.rmdirSync(presenceOf(store));
    fs.writeFileSync(presenceOf(store), "not a folder");
    assert.deepEqual(await getPresence(relay), NOBODY);
  });

  test("sessions are sorted and hold only named listeners; a nameless one counts for its account", async () => {
    const store = newStore();
    const relay = await startRelay(store);
    const dir = presenceOf(store);
    put(dir, { session: "beta", account: "C" });
    put(dir, { session: "Alpha", account: "" });
    put(dir, { session: "", account: "L" });
    assert.deepEqual(await getPresence(relay), {
      sessions: [
        { session: "Alpha", account: "", state: ON },
        { session: "beta", account: "C", state: ON },
      ],
      accounts: { C: ON, P: OFF, L: ON },
    });
  });

  test("a time in the file far off changes nothing; a wrong file time with a moving counter is seen", async () => {
    const store = newStore();
    const relay = await startRelay(store);
    const dir = presenceOf(store);
    put(dir, { session: "future", at: "2099-01-01T00:00:00.000Z" });
    put(dir, { session: "past", at: "1980-01-01T00:00:00.000Z" });
    put(dir, { session: "skewed", beat: 1 }, DAY, "skewed.json");
    assert.deepEqual(names(await getPresence(relay)), ["future", "past"]);
    put(dir, { session: "skewed", beat: 2 }, DAY, "skewed.json");
    assert.deepEqual(names(await getPresence(relay)), ["future", "past", "skewed"]);
  });

  test("a listener that ended on its own is gone at once", async () => {
    const store = newStore();
    const relay = await startRelay(store, FAST);
    const l = start(store, listenArgs("s"), FAST);
    await present(store, l.child.pid);
    assert.deepEqual(names(await getPresence(relay)), ["s"]);
    await inbox(store, "go", "s");
    await l.done;
    assert.deepEqual(await getPresence(relay), NOBODY);
  });

  test("200 stale and 50 live files are answered in under 1 second", async () => {
    const store = newStore();
    const relay = await startRelay(store, timing(1, 600));
    const dir = presenceOf(store);
    const gone = deadPid();
    for (let i = 0; i < 100; i++) {
      put(dir, { session: `gone ${i}`, account: "P", pid: gone });
      put(dir, { session: `old ${i}`, account: "L" }, DAY);
    }
    for (let i = 0; i < 50; i++) put(dir, { session: `live ${String(i).padStart(2, "0")}`, account: "C" });
    const t0 = performance.now();
    const answer = await getPresence(relay);
    const took = performance.now() - t0;
    assert.ok(took < 1000, `took ${took} ms`);
    assert.equal(answer.sessions.length, 50);
    assert.deepEqual(answer.accounts, { C: ON, P: OFF, L: OFF });
  });
});

describe("#118 AC8: no message text, key or path leaks", () => {
  test("answer, presence files, listener output and relay log", async () => {
    const store = newStore();
    const relay = await startRelay(store, FAST);
    const text = `SECRET-TEXT-${secret()}`;
    await inbox(store, text, "somebody else");
    const l = start(store, listenArgs("Project C", ["--account", "C"]), FAST);
    await present(store, l.child.pid);
    const res = await req(relay.port, "GET", "/presence", bearer(relay.readKey));
    assert.equal(res.status, 200);
    const onDisk = allNames(store)
      .map((n) => fs.readFileSync(path.join(presenceOf(store), n), "utf8"))
      .join("\n");
    const refused = await run(store, listenArgs("Project C", [], 10), FAST);
    assert.equal(refused.code, 1);
    await inbox(store, "end", "Project C", "C");
    const r = await l.done;
    assert.equal(r.code, 0, r.stderr);
    const haystack = [res.text, onDisk, r.stderr, refused.stderr, relay.stderr()].join("\n");
    for (const needle of [text, relay.readKey, relay.writeCode, path.dirname(store), os.tmpdir()]) {
      assert.ok(!haystack.includes(needle), "a secret, text or path was found");
      assert.ok(!haystack.includes(JSON.stringify(needle).slice(1, -1)), "found JSON-escaped");
    }
    assert.ok(!res.text.includes(String(l.child.pid)) && !res.text.includes('"pid"'), "no process id in the answer");
    assert.match(relay.stderr(), /GET \/presence 200/);
  });
});

describe("#118 AC9 and AC4: help texts, skill and channel rules", () => {
  const help = (file: string) => {
    const r = spawnSync(process.execPath, [file, "--help"], { env: childEnv(newStore()), encoding: "utf8" });
    assert.equal(r.status, 0);
    return `${r.stdout}${r.stderr}`;
  };

  test("relay.ts --help documents heartbeat, states, the one-listener rule, settings and clock changes", () => {
    const text = help(CLI);
    for (const re of [
      /heartbeat/i,
      /presence/i,
      /stored, nobody listening/,
      /already listening|one listener/i,
      /HQ_CHANNEL_HEARTBEAT_SECONDS/,
      /HQ_CHANNEL_STALE_SECONDS/,
      /clock/i,
    ])
      assert.match(text, re);
  });

  test("relay-server.ts --help documents /presence, heartbeat, states and the one-listener rule", () => {
    const text = help(SERVER);
    for (const re of [
      /GET\s+\/presence/,
      /heartbeat/i,
      /stored, nobody listening/,
      /already listening|one listener/i,
      /HQ_CHANNEL_STALE_SECONDS/,
    ])
      assert.match(text, re);
  });

  for (const [label, file] of [
    ["the listen skill", SKILL],
    ["docs/channel-rules.md", RULES],
  ]) {
    test(`${label}: a listener refused as "already listening" is not restarted`, () => {
      const parts = fs
        .readFileSync(file, "utf8")
        .split(/\n\s*\n|\n(?=\s*- )/)
        .filter((p) => /already listening/i.test(p));
      assert.ok(parts.length > 0, 'no paragraph about "already listening"');
      assert.match(parts.join("\n"), /(do not|don't|never)\s+(\*\*)?restart|not\s+(\*\*)?restarted/i);
    });
  }
});
