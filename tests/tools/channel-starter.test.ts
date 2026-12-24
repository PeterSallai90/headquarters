// #119: the channel starter over HTTP. Run: node --test tests/tools/channel-starter.test.ts
// Every relay here runs from a temporary copy of tools/channel and the night guard (so this PC's night guard
// settings play no part), with a temporary store, keys and starter settings, a fixed time (NIGHT_GUARD_NOW)
// and a fake launcher. The owner's launcher and channel folder are never used.
import assert from "node:assert/strict";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, afterEach, before, describe, test } from "node:test";
import { pathToFileURL } from "node:url";
import { hasEnded } from "./helpers/process-end.ts";
import "./helpers/quiet-night.ts";
import { isolateChannelHome } from "./helpers/temp-home.ts";
import { REPO } from "./helpers/temp-root.ts";

const LAUNCHER = path.join(import.meta.dirname, "fixtures", "fake-launcher.ts");
const QUIET = "2000-01-01T12:00";
const NOBODY = "stored, nobody listening";
const STORY = "zz-private-folder-story";
const GAME = "zz-private-folder-game";

let root: string;
let home: string;
let tools: Copy;
let counter = 0;
const worlds: World[] = [];
const relays = new Set<Relay>();
const owned = new Set<ChildProcess>(); // processes this file started and holds a handle of

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(what: string, cond: () => boolean | Promise<boolean>, ms = 30_000): Promise<void> {
  const t0 = Date.now();
  while (!(await cond())) {
    if (Date.now() - t0 > ms) assert.fail(`timed out after ${ms} ms: ${what}`);
    await sleep(50);
  }
}
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const gone = (pid: number, what: string) => until(`${what} (${pid}) has ended`, () => hasEnded(pid), 10_000);

// ---- a temporary checkout ----
interface Copy {
  dir: string;
  server: string;
  cli: string;
}
function copyTools(guard: "copy" | "missing" = "copy", config?: string): Copy {
  counter += 1;
  const dir = path.join(root, `copy${counter}`);
  const channel = path.join(dir, "tools", "channel");
  fs.mkdirSync(channel, { recursive: true });
  fs.writeFileSync(path.join(dir, "package.json"), '{"type":"module"}\n');
  const source = path.join(REPO, "tools", "channel");
  for (const name of fs.readdirSync(source).filter((n) => n.endsWith(".ts")))
    fs.copyFileSync(path.join(source, name), path.join(channel, name));
  if (guard === "copy") {
    fs.mkdirSync(path.join(dir, "tools", "night-guard"), { recursive: true });
    fs.copyFileSync(
      path.join(REPO, "tools", "night-guard", "night-guard.ts"),
      path.join(dir, "tools", "night-guard", "night-guard.ts"),
    );
  }
  if (config !== undefined) {
    fs.mkdirSync(path.join(dir, "config", "local"), { recursive: true });
    fs.writeFileSync(path.join(dir, "config", "local", "night-guard.json"), config);
  }
  return { dir, server: path.join(channel, "relay-server.ts"), cli: path.join(channel, "relay.ts") };
}

// ---- one PC: store, keys, starter settings, project folders ----
interface Project {
  id: string;
  name: string;
  folder: string;
}
interface Settings {
  launcher: { program: string; args: string[] };
  accounts: string[];
  projects: Project[];
  models?: string[];
}
interface World {
  dir: string;
  store: string;
  keysFile: string;
  settingsFile: string;
  control: string;
  readKey: string;
  writeCode: string;
  settings: Settings;
}
function newWorld(): World {
  counter += 1;
  const dir = path.join(root, `w${counter}`);
  const control = path.join(dir, "control");
  const story = path.join(dir, STORY);
  const game = path.join(dir, GAME);
  for (const d of [control, story, game, path.join(dir, "data")]) fs.mkdirSync(d, { recursive: true });
  const w: World = {
    dir,
    control,
    store: path.join(dir, "data", "store.jsonl"),
    keysFile: path.join(dir, "relay-keys.json"),
    settingsFile: path.join(dir, "starter.json"),
    readKey: crypto.randomBytes(24).toString("base64url"),
    writeCode: crypto.randomBytes(24).toString("base64url"),
    settings: {
      launcher: { program: process.execPath, args: [LAUNCHER, control] },
      accounts: ["C", "P"],
      projects: [
        { id: "example-story", name: "Example Story", folder: story },
        { id: "example-game", name: "Example Game", folder: game },
      ],
      models: ["example-model"],
    },
  };
  fs.writeFileSync(w.keysFile, JSON.stringify({ readKey: w.readKey, writeCode: w.writeCode }));
  save(w);
  setMode(w, "ok");
  worlds.push(w);
  return w;
}
const save = (w: World, settings: unknown = w.settings): void =>
  fs.writeFileSync(w.settingsFile, typeof settings === "string" ? settings : JSON.stringify(settings));
const setMode = (w: World, mode: string, extra: { delayMs?: number; pid?: number } = {}): void =>
  fs.writeFileSync(path.join(w.control, "mode.json"), JSON.stringify({ mode, ...extra }));

interface Call {
  argv: string[];
  pid: number;
  env: Record<string, string>;
}
function calls(w: World): Call[] {
  const dir = path.join(w.control, "calls");
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((n) => n.endsWith(".json"))
    .sort()
    .map((n) => JSON.parse(fs.readFileSync(path.join(dir, n), "utf8")) as Call);
}
interface Payload {
  v: number;
  account: string;
  model: string | null;
  folder: string;
  startMessage: string;
}
function payload(w: World, i = -1): Payload {
  const c = calls(w).at(i);
  assert.ok(c, "the launcher was run");
  return JSON.parse(Buffer.from(c.argv.at(-1) as string, "base64").toString("utf8")) as Payload;
}
const sessionPids = (w: World): number[] => {
  const file = path.join(w.control, "pids.txt");
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map(Number) : [];
};
const starterDir = (w: World) => path.join(path.dirname(w.store), "starter");
const starterFiles = (w: World): string[] => (fs.existsSync(starterDir(w)) ? fs.readdirSync(starterDir(w)) : []);
const starterLog = (w: World) => path.join(path.dirname(w.store), "starter.log");
const readLog = (w: World): string => (fs.existsSync(starterLog(w)) ? fs.readFileSync(starterLog(w), "utf8") : "");

// ---- the relay ----
interface Res {
  status: number;
  headers: http.IncomingHttpHeaders;
  text: string;
  // biome-ignore lint/suspicious/noExplicitAny: test helper
  json: any;
}
interface Relay {
  child: ChildProcess;
  port: number;
  output: () => string;
  stop(): Promise<void>;
}
function childEnv(w: World, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("HQ_RELAY_") || k.startsWith("HQ_CHANNEL_")) delete env[k];
  env.HQ_CHANNEL_STORE = w.store;
  env.HQ_RELAY_KEYS = w.keysFile;
  env.HQ_RELAY_MACHINE = path.join(w.dir, "machine.json");
  env.HQ_RELAY_STARTER = w.settingsFile;
  env.NIGHT_GUARD_NOW = QUIET;
  return { ...env, ...extra };
}
function spawnOwned(args: string[], env: NodeJS.ProcessEnv) {
  const child = spawn(process.execPath, args, { env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  owned.add(child);
  let out = "";
  let err = "";
  child.stdout.setEncoding("utf8").on("data", (d: string) => (out += d));
  child.stderr.setEncoding("utf8").on("data", (d: string) => (err += d));
  const exited = new Promise<number | null>((res) => child.on("close", (c) => res(c)));
  return { child, exited, out: () => out, err: () => err };
}
async function end(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const closed = new Promise((res) => child.once("close", res));
  child.kill("SIGKILL");
  await closed;
}
async function startRelay(w: World, extra: Record<string, string> = {}, copy: Copy = tools): Promise<Relay> {
  const s = spawnOwned([copy.server, "--port", "0"], childEnv(w, extra));
  let port = 0;
  await until(
    "the relay listens",
    () => {
      assert.equal(s.child.exitCode, null, `the relay exited: ${s.err()}`);
      port = Number(/"listening":"127\.0\.0\.1:(\d+)"/.exec(s.out())?.[1] ?? 0);
      return port > 0;
    },
    20_000,
  );
  const r: Relay = { child: s.child, port, output: () => s.out() + s.err(), stop: () => end(s.child) };
  relays.add(r);
  return r;
}
function req(r: Relay, method: string, url: string, headers: Record<string, string>, body?: string): Promise<Res> {
  return new Promise((resolve, reject) => {
    const q = http.request(
      { host: "127.0.0.1", port: r.port, method, path: url, headers, agent: false, timeout: 60_000 },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (d: Buffer) => chunks.push(d));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let json: unknown;
          try {
            json = JSON.parse(text);
          } catch {
            json = undefined;
          }
          resolve({ status: res.statusCode ?? 0, headers: res.headers, text, json });
        });
      },
    );
    q.on("timeout", () => q.destroy(new Error(`no answer from ${method} ${url}`)));
    q.on("error", reject);
    if (body !== undefined) q.write(body);
    q.end();
  });
}
const rh = (w: World) => ({ authorization: `Bearer ${w.readKey}` });
const wh = (w: World) => ({ ...rh(w), "x-write-code": w.writeCode, "content-type": "application/json" });
const get = (r: Relay, w: World, url: string) => req(r, "GET", url, rh(w));
const post = (r: Relay, w: World, url: string, body: unknown) =>
  req(r, "POST", url, wh(w), typeof body === "string" ? body : JSON.stringify(body));

const GOOD = { project: "example-story", account: "C" };
const startReq = (r: Relay, w: World, body: unknown = GOOD) => post(r, w, "/start", body);
async function started(r: Relay, w: World, body: unknown = GOOD): Promise<string> {
  const res = await startReq(r, w, body);
  assert.equal(res.status, 201, res.text);
  assert.equal(res.json.state, "starting");
  assert.deepEqual(Object.keys(res.json).sort(), ["id", "state"]);
  assert.match(res.json.id, /^[A-Za-z0-9-]{1,64}$/);
  return res.json.id as string;
}
const stopReq = (r: Relay, w: World, id: unknown) => post(r, w, "/stop", { id });
const freshReq = (r: Relay, w: World, id: unknown) => post(r, w, "/start-fresh", { id });

interface Session {
  id: string;
  project: string;
  account: string;
  state: string;
  started: string;
  session: string;
  model: string | null;
}
async function listing(r: Relay, w: World) {
  const res = await get(r, w, "/starter");
  assert.equal(res.status, 200, res.text);
  return res.json as {
    configured: boolean;
    startFresh: boolean;
    projects: { id: string; name: string }[];
    accounts: string[];
    models: string[];
    sessions: Session[];
  };
}
const sessions = async (r: Relay, w: World) => (await listing(r, w)).sessions;
const stateOf = async (r: Relay, w: World, id: string) => (await sessions(r, w)).find((s) => s.id === id)?.state;
const waitState = (r: Relay, w: World, id: string, state: string | undefined) =>
  until(`state ${state}`, async () => (await stateOf(r, w, id)) === state);

function refused(res: Res, status: number, error: string): void {
  assert.equal(res.status, status, res.text);
  assert.deepEqual(res.json, { error });
}
function nothingLeft(w: World): void {
  assert.deepEqual(
    starterFiles(w).filter((n) => n.endsWith(".json") || n.endsWith(".out")),
    [],
    "no record and no launcher output is left",
  );
}

// ---- the listener a started session would run ----
const COMMAND = /^node "([^"]+)" listen --session "([^"]+)" --account ([CPL]) --timeout (\d+)$/m;
function commandOf(message: string) {
  const m = COMMAND.exec(message);
  assert.ok(m, `the start message has the listen command:\n${message}`);
  return { cli: m[1], session: m[2], account: m[3], timeout: m[4] };
}
function listen(w: World, cli: string, args: string[]) {
  return spawnOwned([cli, "listen", ...args], childEnv(w));
}
function listenFromMessage(w: World) {
  const c = commandOf(payload(w).startMessage);
  return listen(w, c.cli, ["--session", c.session, "--account", c.account, "--timeout", "90"]);
}

interface Stored {
  session: string;
  account: string | null;
  text: string;
  from: string;
  kind: string;
}
async function messages(r: Relay, w: World): Promise<Stored[]> {
  return (await get(r, w, "/messages?limit=500")).json.messages as Stored[];
}

before(() => {
  root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "hq-starter-")));
  home = isolateChannelHome(root);
  tools = copyTools();
});
afterEach(async () => {
  for (const c of owned) await end(c);
  owned.clear();
  relays.clear();
  // the fake sessions end themselves
  for (const w of worlds) {
    fs.writeFileSync(path.join(w.control, "quit-all"), "");
    for (const pid of sessionPids(w)) await gone(pid, "a fake session");
  }
  worlds.length = 0;
});
after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

// ---- the starter itself, with processes that end only when the test says so ----
interface FakeProcesses {
  running: boolean; // what every process says until the test ends it
  looksLeft: number; // how often a session process can still be found
  ended: number[];
  stillRuns?: () => boolean; // instead of "running", for an end that takes a while
}
interface FakedStarter {
  start(body: Record<string, unknown>): Promise<{ status: number; id?: string }>;
  stop(id: string): Promise<unknown>;
  startFresh(id: string): Promise<{ status: number; id?: string }>;
  list(): { sessions: { id: string }[] };
}
async function withFakeProcesses(
  script: (fake: FakeProcesses, starter: FakedStarter, w: World, id: string) => Promise<void>,
): Promise<void> {
  const w = newWorld();
  const fake: FakeProcesses = { running: true, looksLeft: Number.POSITIVE_INFINITY, ended: [] };
  const before_ = process.env.HQ_CHANNEL_STORE;
  process.env.HQ_CHANNEL_STORE = w.store;
  try {
    const file = path.join(tools.dir, "tools", "channel", "starter.ts");
    const { createStarter } = await import(pathToFileURL(file).href);
    const starter = createStarter({
      settingsFile: w.settingsFile,
      live: () => [],
      announce: async () => {},
      log: () => {},
      processes: {
        openProcess: (pid: number) => {
          if (pid !== process.pid && fake.looksLeft-- <= 0) return null;
          return {
            start: "1",
            startedAtMs: Date.now(),
            running: () => fake.stillRuns?.() ?? fake.running,
            close: () => {},
          };
        },
        endTree: async (pid: number) => {
          fake.ended.push(pid);
        },
      },
    }) as FakedStarter;
    const first = await starter.start(GOOD);
    assert.equal(first.status, 201);
    await script(fake, starter, w, first.id as string);
  } finally {
    if (before_ === undefined) delete process.env.HQ_CHANNEL_STORE;
    else process.env.HQ_CHANNEL_STORE = before_;
  }
}

describe("#119 contract: GET /starter and a successful start", () => {
  test("GET /starter lists projects (id and name only), accounts, models and no session", async () => {
    const w = newWorld();
    const r = await startRelay(w);
    assert.deepEqual(await listing(r, w), {
      configured: true,
      startFresh: true,
      projects: [
        { id: "example-story", name: "Example Story" },
        { id: "example-game", name: "Example Game" },
      ],
      accounts: ["C", "P"],
      models: ["example-model"],
      sessions: [],
    });
  });

  test("POST /start runs the launcher once with the settings' values; the session is listed", async () => {
    const w = newWorld();
    const r = await startRelay(w);
    const before_ = Date.now();
    const id = await started(r, w);
    assert.equal(calls(w).length, 1);
    const p = payload(w);
    assert.deepEqual(Object.keys(p).sort(), ["account", "folder", "model", "startMessage", "v"]);
    assert.equal(p.v, 1);
    assert.equal(p.account, "C");
    assert.equal(p.model, null);
    assert.equal(p.folder, w.settings.projects[0].folder);
    const [s, ...more] = await sessions(r, w);
    assert.deepEqual(more, []);
    assert.deepEqual(Object.keys(s).sort(), ["account", "id", "model", "project", "session", "started", "state"]);
    assert.deepEqual([s.id, s.project, s.account, s.state], [id, "example-story", "C", "starting"]);
    assert.ok(Math.abs(Date.parse(s.started) - before_) < 60_000, `started is an ISO time: ${s.started}`);
    assert.ok(alive(sessionPids(w)[0]), "the session runs");
  });

  test("noisy launcher output (other lines, BOM, CRLF, stderr) still gives the pid of the last line", async () => {
    const w = newWorld();
    setMode(w, "noisy");
    const r = await startRelay(w);
    const id = await started(r, w);
    assert.equal(await stateOf(r, w, id), "starting");
  });

  test("the launcher does not get the relay's own settings or the right to write as phone", async () => {
    const w = newWorld();
    const r = await startRelay(w, {
      HQ_CHANNEL_TRUST_FROM: "1",
      CLAUDECODE: "1",
      CLAUDE_CODE_ENTRYPOINT: "cli",
      NODE_OPTIONS: "--no-warnings",
      HQ_RELAY_LOCKOUT_SECONDS: "600",
    });
    await started(r, w);
    assert.deepEqual(calls(w)[0].env, { HQ_CHANNEL_STORE: w.store });
  });

  test("two different accounts can each have a session", async () => {
    const w = newWorld();
    const r = await startRelay(w);
    await started(r, w);
    await started(r, w, { project: "example-game", account: "P" });
    assert.deepEqual((await sessions(r, w)).map((s) => s.account).sort(), ["C", "P"]);
  });
});

describe("#119 AC1: project not listed, account not on this PC or model not matching give 400, launcher not run", () => {
  const cases: [string, unknown, string][] = [
    ["unlisted project", { project: "other", account: "C" }, "project not listed"],
    ["project name instead of id", { project: "Example Story", account: "C" }, "project not listed"],
    ["no project", { account: "C" }, "project not listed"],
    ["project of a wrong type", { project: ["example-story"], account: "C" }, "project not listed"],
    ["project __proto__", { project: "__proto__", account: "C" }, "project not listed"],
    ["correct letter that is not configured", { project: "example-story", account: "L" }, "account not on this PC"],
    ["unknown letter", { project: "example-story", account: "X" }, "account not on this PC"],
    ["lower-case letter", { project: "example-story", account: "c" }, "account not on this PC"],
    ["no account", { project: "example-story" }, "account not on this PC"],
    ["empty model", { ...GOOD, model: "" }, "model not valid"],
    ["model null", { ...GOOD, model: null }, "model not valid"],
    ["model of a wrong type", { ...GOOD, model: 5 }, "model not valid"],
    ["model starting with a dash", { ...GOOD, model: "--dangerously" }, "model not valid"],
    ["model with a space", { ...GOOD, model: "a b" }, "model not valid"],
    ["model with 65 characters", { ...GOOD, model: "a".repeat(65) }, "model not valid"],
    ["model with a line break at the end", { ...GOOD, model: "example-model\n" }, "model not valid"],
  ];
  for (const [name, body, error] of cases) {
    test(name, async () => {
      const w = newWorld();
      const r = await startRelay(w);
      refused(await startReq(r, w, body), 400, error);
      assert.equal(calls(w).length, 0);
      nothingLeft(w);
    });
  }

  test("a body that is no JSON object: 400, launcher not run", async () => {
    const w = newWorld();
    const r = await startRelay(w);
    for (const body of ["", "[]", "null", "{", '"x"']) assert.equal((await startReq(r, w, body)).status, 400, body);
    assert.equal(calls(w).length, 0);
  });

  test("a model that matches the pattern is passed on, also one that is not in the offered list", async () => {
    const w = newWorld();
    const r = await startRelay(w);
    await started(r, w, { ...GOOD, model: `A1._:-${"b".repeat(58)}` });
    assert.equal(payload(w).model, `A1._:-${"b".repeat(58)}`);
  });
});

describe("#119 AC2: no request text reaches the command line or the payload", () => {
  const HOSTILE = ['a"b', "a'b", "a`b", "a;b", "a&calc", "a|b", "%PATH%", "$HOME", "$(calc)", "a\nb", "a\r\nb"];
  for (const field of ["project", "account", "model"]) {
    test(`hostile values in "${field}" are refused and the launcher is not run`, async () => {
      const w = newWorld();
      const r = await startRelay(w);
      for (const value of HOSTILE) {
        const res = await startReq(r, w, { ...GOOD, [field]: value });
        assert.equal(res.status, 400, `${JSON.stringify(value)}: ${res.text}`);
      }
      assert.equal(calls(w).length, 0);
    });
  }

  test("hostile extra fields are ignored: the only added argument is base64 of the five values", async () => {
    const w = newWorld();
    // fixed arguments with shell characters arrive unchanged: no shell is involved
    w.settings.launcher.args = [LAUNCHER, w.control, 'fixed "quoted" & %PATH% $HOME `x` ; |'];
    save(w);
    const r = await startRelay(w);
    const extra = Object.fromEntries(HOSTILE.map((v, i) => [`extra${i}`, `HOSTILE ${v}`]));
    await started(r, w, {
      ...extra,
      ...GOOD,
      text: "HOSTILE; rm -rf",
      folder: "HOSTILE-folder",
      startMessage: "HOSTILE message",
      args: ["HOSTILE-arg"],
      program: "HOSTILE-program",
      "HOSTILE`key": 1,
    });
    const { argv } = calls(w)[0];
    assert.equal(argv.length, 2, "the fixed argument and one more");
    assert.equal(argv[0], w.settings.launcher.args[2]);
    assert.match(argv[1], /^[A-Za-z0-9+/]+={0,2}$/);
    assert.ok(argv[1].length <= 24_000);
    const p = payload(w);
    assert.deepEqual(Object.keys(p).sort(), ["account", "folder", "model", "startMessage", "v"]);
    assert.doesNotMatch(JSON.stringify(p), /HOSTILE|rm -rf/);
  });
});

describe("#119 AC3: one session per account", () => {
  test("a hand-started listener with --account blocks that account only", async () => {
    const w = newWorld();
    const r = await startRelay(w);
    listen(w, tools.cli, ["--session", "Started by hand", "--account", "C", "--timeout", "90"]);
    await until("the listener shows", async () => (await get(r, w, "/presence")).json.accounts.C === "listening");
    refused(await startReq(r, w), 409, "already listening");
    assert.equal(calls(w).length, 0);
    await started(r, w, { project: "example-story", account: "P" });
  });

  test("a listener without an account does not block an account", async () => {
    const w = newWorld();
    const r = await startRelay(w);
    listen(w, tools.cli, ["--session", "Started by hand", "--timeout", "90"]);
    await until("the listener shows", async () => (await get(r, w, "/presence")).json.sessions.length === 1);
    await started(r, w);
  });

  test("a started session that is busy (no listener running) is shown as busy and gives 409", async () => {
    const w = newWorld();
    const r = await startRelay(w);
    const id = await started(r, w);
    const l = listenFromMessage(w);
    await waitState(r, w, id, "listening");
    refused(await startReq(r, w, { project: "example-game", account: "C" }), 409, "already listening");
    const sent = await post(r, w, "/message", { text: "do something", session: "Example Story C", account: "C" });
    assert.equal(sent.status, 201, sent.text);
    assert.equal(await l.exited, 0, l.err());
    await until("nobody listens", async () => (await get(r, w, "/presence")).json.accounts.C === NOBODY);
    assert.equal(await stateOf(r, w, id), "busy");
    refused(await startReq(r, w), 409, "already listening");
    assert.equal(calls(w).length, 1);
  });

  test("a second request while the launcher still runs gets 409 already starting; the list shows starting", async () => {
    const w = newWorld();
    setMode(w, "ok", { delayMs: 3000 });
    const r = await startRelay(w);
    const first = startReq(r, w);
    await until("the launcher runs", () => calls(w).length === 1);
    refused(await startReq(r, w), 409, "already starting");
    assert.deepEqual(
      (await sessions(r, w)).map((s) => s.state),
      ["starting"],
    );
    assert.equal((await first).status, 201);
    refused(await startReq(r, w), 409, "already starting"); // launched, no heartbeat yet
    assert.equal(calls(w).length, 1);
  });

  test("two parallel requests start exactly one session", async () => {
    const w = newWorld();
    setMode(w, "ok", { delayMs: 1000 });
    const r = await startRelay(w);
    const both = await Promise.all([startReq(r, w), startReq(r, w, { project: "example-game", account: "C" })]);
    assert.deepEqual(both.map((x) => x.status).sort(), [201, 409], both.map((x) => x.text).join(" "));
    assert.deepEqual(both.find((x) => x.status === 409)?.json, { error: "already starting" });
    assert.equal(calls(w).length, 1);
    assert.equal(sessionPids(w).length, 1);
  });
});

describe("#119 AC4: the night rule, with injected time", () => {
  // 2027-03-08 is a Monday (work day follows); 2027-03-12 is a Friday (free day follows). Wrap-up 23:15.
  for (const now of ["2027-03-08T23:15", "2027-03-08T23:40", "2027-03-09T01:00"]) {
    test(`work night at ${now}: 409 with the shutdown time, nothing starts`, async () => {
      const w = newWorld();
      const r = await startRelay(w, { NIGHT_GUARD_NOW: now });
      const res = await startReq(r, w);
      assert.equal(res.status, 409, res.text);
      assert.deepEqual(res.json, { error: "after wrap-up time", shutdown: "23:55" });
      assert.equal(calls(w).length, 0);
      nothingLeft(w);
    });
  }
  for (const now of ["2027-03-08T22:30", "2027-03-08T23:10", "2027-03-12T23:30", "2027-03-13T01:00"]) {
    test(`at ${now} (before wrap-up, or before a free day) the start works`, async () => {
      const w = newWorld();
      const r = await startRelay(w, { NIGHT_GUARD_NOW: now });
      await started(r, w);
    });
  }

  test("the night guard's local settings count", async () => {
    const copy = copyTools("copy", '{"wrapUp":"22:00","stop":"22:30","shutdown":"22:45"}');
    const w = newWorld();
    const r = await startRelay(w, { NIGHT_GUARD_NOW: "2027-03-08T22:10" }, copy);
    const res = await startReq(r, w);
    assert.deepEqual([res.status, res.json], [409, { error: "after wrap-up time", shutdown: "22:45" }]);
  });

  test("without a night guard a start is allowed and the relay log says so", async () => {
    const w = newWorld();
    const r = await startRelay(w, { NIGHT_GUARD_NOW: "2027-03-08T23:40" }, copyTools("missing"));
    await started(r, w);
    assert.match(r.output(), /night guard/i);
  });

  test("/stop works after wrap-up time", async () => {
    const w = newWorld();
    const early = await startRelay(w);
    const id = await started(early, w);
    await early.stop();
    const late = await startRelay(w, { NIGHT_GUARD_NOW: "2027-03-08T23:40" });
    assert.equal((await stopReq(late, w, id)).status, 200);
    await gone(sessionPids(w)[0], "the stopped session");
  });
});

describe("#119 AC5: stop ends only a started session with matching process id and start time", () => {
  test("stop ends the session and its child, frees the account and removes the record", async () => {
    const w = newWorld();
    setMode(w, "ok-child");
    const r = await startRelay(w);
    const id = await started(r, w);
    const [pid] = sessionPids(w);
    const childFile = path.join(w.control, `child-${pid}.txt`);
    await until("the session has a child", () => fs.existsSync(childFile));
    const child = Number(fs.readFileSync(childFile, "utf8"));
    const res = await stopReq(r, w, id);
    assert.deepEqual([res.status, res.json], [200, { id }]);
    await gone(pid, "the session");
    await gone(child, "its child");
    assert.deepEqual(await sessions(r, w), []);
    nothingLeft(w);
    await started(r, w);
  });

  // Not over HTTP: there the first request can be over before the second arrives, and 404 is then right.
  test("two stop requests at once both get 200", async () => {
    await withFakeProcesses(async (fake, starter, _w, id) => {
      const both = [starter.stop(id), starter.stop(id)];
      fake.running = false; // the session ends only now, with both stops under way
      assert.deepEqual(await Promise.all(both), [
        { status: 200, id },
        { status: 200, id },
      ]);
      assert.equal(fake.ended.length, 1, "the session was ended once");
    });
  });

  test("unknown id, a second stop and a session that already ended give 404", async () => {
    const w = newWorld();
    const r = await startRelay(w);
    for (const id of [crypto.randomUUID(), "nope", "", "../C", "C"]) refused(await stopReq(r, w, id), 404, "not found");
    const id = await started(r, w);
    assert.equal((await stopReq(r, w, id)).status, 200);
    refused(await stopReq(r, w, id), 404, "not found");
    const next = await started(r, w);
    const pid = sessionPids(w).at(-1) as number;
    fs.writeFileSync(path.join(w.control, `quit-${pid}`), "");
    await gone(pid, "the session");
    refused(await stopReq(r, w, next), 404, "not found");
  });

  test("a session without a process id yet cannot be stopped", async () => {
    const w = newWorld();
    setMode(w, "ok", { delayMs: 3000 });
    const r = await startRelay(w);
    const first = startReq(r, w);
    await until("the launcher runs", () => calls(w).length === 1);
    const [s] = await sessions(r, w);
    refused(await stopReq(r, w, s.id), 404, "not found");
    assert.equal((await first).status, 201);
  });

  const record = (w: World) => path.join(starterDir(w), "C.json");

  test("a reused process id (another process, other start time): 404 and that process lives", async () => {
    const w = newWorld();
    const r = await startRelay(w);
    const id = await started(r, w);
    await sleep(100);
    const other = spawnOwned(["-e", "setTimeout(() => {}, 60000)"], process.env);
    const data = JSON.parse(fs.readFileSync(record(w), "utf8"));
    assert.equal(data.pid, sessionPids(w)[0]);
    fs.writeFileSync(record(w), JSON.stringify({ ...data, pid: other.child.pid }));
    refused(await stopReq(r, w, id), 404, "not found");
    await sleep(500);
    assert.equal(other.child.exitCode, null, "the other process still runs");
    assert.equal(other.child.signalCode, null);
  });

  test("the recorded process id with another start time: 404, nothing is ended, the account is free", async () => {
    const w = newWorld();
    const r = await startRelay(w);
    const id = await started(r, w);
    const [pid] = sessionPids(w);
    const data = JSON.parse(fs.readFileSync(record(w), "utf8"));
    assert.equal(typeof data.processStart, "string");
    fs.writeFileSync(record(w), JSON.stringify({ ...data, processStart: "1" }));
    refused(await stopReq(r, w, id), 404, "not found");
    await sleep(500);
    assert.ok(alive(pid), "nothing was ended");
    assert.deepEqual(await sessions(r, w), []);
    await started(r, w);
  });
});

describe("#119 AC6: every start and stop is in the log and announced as a notice", () => {
  const notices = async (r: Relay, w: World) => (await messages(r, w)).filter((m) => m.kind === "notice");

  test("log lines for start, refusals and stop; notices from machine under the session name", async () => {
    const w = newWorld();
    const r = await startRelay(w);
    const id = await started(r, w, { ...GOOD, model: "example-model" });
    refused(await startReq(r, w), 409, "already starting");
    refused(
      await startReq(r, w, { project: "SECRET-WORD", account: "Z", model: "bad model" }),
      400,
      "project not listed",
    );
    assert.equal((await stopReq(r, w, id)).status, 200);
    const lines = readLog(w).split("\n").filter(Boolean);
    assert.equal(lines.length, 4, readLog(w));
    const time = "\\d{4}-\\d\\d-\\d\\dT[\\d:.]+Z ";
    const who = "project=example-story account=C";
    assert.match(lines[0], new RegExp(`^${time}start ${who} model=example-model result=started$`));
    assert.match(lines[1], new RegExp(`^${time}start ${who} model=- result=refused: already starting$`));
    assert.match(lines[2], new RegExp(`^${time}start project=- account=- model=- result=refused: project not listed$`));
    assert.match(lines[3], new RegExp(`^${time}stop .*result=stopped$`));
    assert.match(lines[3], /account=C/);
    await until("both notices", async () => (await notices(r, w)).length === 2);
    const got = (await notices(r, w))
      .map((m) => [m.from, m.session, m.account, m.text])
      .sort((a, b) => String(a[3]).localeCompare(String(b[3])));
    assert.deepEqual(got, [
      ["machine", "Example Story C", "C", "Channel starter: session started (Example Story, account C)."],
      ["machine", "Example Story C", "C", "Channel starter: session stopped (Example Story, account C)."],
    ]);
  });

  test("a failed start is logged and announces nothing", async () => {
    const w = newWorld();
    setMode(w, "exit1");
    const r = await startRelay(w);
    refused(await startReq(r, w), 502, "launcher failed");
    assert.match(
      readLog(w),
      / start project=example-story account=C model=- result=failed: launcher failed \(exit code\)$/m,
    );
    assert.deepEqual(await notices(r, w), []);
  });

  test("a log that cannot be written does not undo the start or the stop", async () => {
    const w = newWorld();
    fs.mkdirSync(starterLog(w));
    const r = await startRelay(w);
    const id = await started(r, w);
    assert.equal((await stopReq(r, w, id)).status, 200);
  });
});

describe("#119 AC7: no or invalid settings, missing folder and launcher failures", () => {
  async function notConfigured(r: Relay, w: World): Promise<void> {
    const l = await listing(r, w);
    assert.deepEqual(l, { configured: false, startFresh: true, projects: [], accounts: [], models: [], sessions: [] });
    refused(await startReq(r, w), 502, "starter not set up");
    assert.equal(calls(w).length, 0);
  }

  test("no settings file: configured false, /start 502, the other routes work", async () => {
    const w = newWorld();
    fs.rmSync(w.settingsFile);
    const r = await startRelay(w);
    await notConfigured(r, w);
    assert.equal((await get(r, w, "/messages")).status, 200);
    assert.equal((await get(r, w, "/presence")).status, 200);
    assert.equal((await get(r, w, "/info")).status, 200);
    assert.equal((await post(r, w, "/message", { text: "hello" })).status, 201);
  });

  test("invalid settings are refused as a whole; the file is read on every request", async () => {
    const w = newWorld();
    const r = await startRelay(w);
    const s = w.settings;
    const [p, q] = s.projects;
    const launcher = (x: Partial<Settings["launcher"]>) => ({ ...s, launcher: { ...s.launcher, ...x } });
    const project = (x: Record<string, unknown>) => ({ ...s, projects: [{ ...p, ...x }, q] });
    const invalid: [string, unknown][] = [
      ["not JSON", "{"],
      ["not an object", "[]"],
      ["no launcher", { ...s, launcher: undefined }],
      ["relative program", launcher({ program: "node" })],
      [".cmd program", launcher({ program: path.join(w.dir, "run.cmd") })],
      [".BAT program", launcher({ program: path.join(w.dir, "run.BAT") })],
      ["control character in the program", launcher({ program: `${process.execPath}\n` })],
      ["argument that is no string", launcher({ args: [1] as unknown as string[] })],
      ["control character in an argument", launcher({ args: ["a\u0000"] })],
      ["unknown account letter", { ...s, accounts: ["C", "X"] }],
      ["account twice", { ...s, accounts: ["C", "C"] }],
      ["model off the pattern", { ...s, models: ["-x"] }],
      ["no project list", { ...s, projects: undefined }],
      ["id with a space", project({ id: "a b" })],
      ["id twice", project({ id: q.id })],
      ["name of 61 characters", project({ name: "a".repeat(61) })],
      ["empty name", project({ name: "" })],
      ["name with a leading space", project({ name: " Story" })],
      ["name with two spaces", project({ name: "Example  Story" })],
      ["name with a quote", project({ name: 'Ex"ample' })],
      ["two names that are one session name", project({ name: "example game" })],
      ["relative folder", project({ folder: "story" })],
      ["folder of more than 400 characters", project({ folder: path.join(w.dir, "a".repeat(400)) })],
      ["control character in a folder", project({ folder: `${p.folder}\n` })],
      ["larger than 256 KiB", { ...s, note: "x".repeat(270_000) }],
    ];
    for (const [name, value] of invalid) {
      save(w, value);
      const l = await listing(r, w);
      assert.equal(l.configured, false, name);
      assert.deepEqual(l.projects, [], name);
      refused(await startReq(r, w), 502, "starter not set up");
    }
    fs.writeFileSync(w.settingsFile, Buffer.concat([Buffer.from('{"a":"'), Buffer.from([0xff]), Buffer.from('"}')]));
    await notConfigured(r, w);
    assert.equal(calls(w).length, 0);
    nothingLeft(w);
    save(w, { ...s, unknownField: true });
    await started(r, w);
  });

  test("names with 60 characters and accents, empty lists and no model list are valid", async () => {
    const w = newWorld();
    const name = `Zoë's Story. v2_x-1 ${"é".repeat(40)}`;
    assert.equal(name.length, 60);
    w.settings.projects[0].name = name;
    delete w.settings.models;
    save(w);
    const r = await startRelay(w);
    const l = await listing(r, w);
    assert.deepEqual([l.configured, l.projects[0].name, l.models], [true, name, []]);
    save(w, { ...w.settings, accounts: [], projects: [] });
    assert.deepEqual(await listing(r, w), {
      configured: true,
      startFresh: true,
      projects: [],
      accounts: [],
      models: [],
      sessions: [],
    });
  });

  test("a settings file inside the repository is refused", async () => {
    const w = newWorld();
    const inside = path.join(tools.dir, `starter-${counter}.json`);
    fs.copyFileSync(w.settingsFile, inside);
    const r = await startRelay(w, { HQ_RELAY_STARTER: inside });
    await notConfigured(r, w);
  });

  test("without HQ_RELAY_STARTER the file in the channel folder of the user profile is used", async () => {
    const w = newWorld();
    const file = path.join(home, ".headquarters", "channel", "starter.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.copyFileSync(w.settingsFile, file);
    try {
      const env = childEnv(w);
      delete env.HQ_RELAY_STARTER;
      const s = spawnOwned([tools.server, "--port", "0"], env);
      await until("the relay listens", () => /"listening"/.test(s.out()));
      const port = Number(/127\.0\.0\.1:(\d+)/.exec(s.out())?.[1]);
      const r: Relay = { child: s.child, port, output: s.out, stop: () => end(s.child) };
      assert.equal((await listing(r, w)).configured, true);
    } finally {
      fs.rmSync(file, { force: true });
    }
  });

  test("HQ_RELAY_STARTER set but empty stops the relay, like the other settings", () => {
    const w = newWorld();
    const res = spawnSync(process.execPath, [tools.server, "--port", "0"], {
      env: childEnv(w, { HQ_RELAY_STARTER: "" }),
      encoding: "utf8",
      timeout: 15_000,
    });
    assert.equal(res.status, 1, res.stdout);
    assert.match(res.stderr, /HQ_RELAY_STARTER/);
  });

  test("with settings that turned invalid, sessions are still listed and can be stopped", async () => {
    const w = newWorld();
    const r = await startRelay(w);
    const id = await started(r, w);
    save(w, "{");
    const l = await listing(r, w);
    assert.equal(l.configured, false);
    assert.deepEqual(
      l.sessions.map((s) => s.id),
      [id],
    );
    assert.equal((await stopReq(r, w, id)).status, 200);
    await gone(sessionPids(w)[0], "the session");
  });

  test("--check-starter says the counts (exit 0) or the reason without a value (exit 1)", () => {
    const w = newWorld();
    const check = () =>
      spawnSync(process.execPath, [tools.server, "--check-starter"], {
        env: childEnv(w),
        encoding: "utf8",
        timeout: 15_000,
      });
    const ok = check();
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /2/);
    save(w, { ...w.settings, projects: [{ ...w.settings.projects[0], folder: "zz-private-relative" }] });
    const bad = check();
    assert.equal(bad.status, 1, bad.stdout);
    assert.match(bad.stdout + bad.stderr, /folder/);
    assert.doesNotMatch(ok.stdout + bad.stdout + bad.stderr, /zz-private|fake-launcher/);
  });

  test("project folder missing, or a file: 502, launcher not run, account free", async () => {
    const w = newWorld();
    const file = path.join(w.dir, "a-file");
    fs.writeFileSync(file, "");
    const r = await startRelay(w);
    const [story] = w.settings.projects;
    for (const folder of [path.join(w.dir, "nowhere"), file]) {
      save(w, { ...w.settings, projects: [{ ...story, folder }, w.settings.projects[1]] });
      refused(await startReq(r, w), 502, "project folder missing");
      assert.equal(calls(w).length, 0);
      nothingLeft(w);
    }
    await started(r, w, { project: "example-game", account: "C" });
  });

  for (const mode of ["exit1", "no-pid", "silent", "bad-pid", "pid-not-last", "dead-pid"]) {
    test(`launcher ${mode}: 502 launcher failed, no record, account free`, async () => {
      const w = newWorld();
      if (mode === "dead-pid") {
        const done = spawnSync(process.execPath, ["-e", ""]);
        setMode(w, "given-pid", { pid: done.pid });
      } else setMode(w, mode);
      const r = await startRelay(w);
      refused(await startReq(r, w), 502, "launcher failed");
      nothingLeft(w);
      assert.deepEqual(await sessions(r, w), []);
      setMode(w, "ok");
      await started(r, w);
    });
  }

  test("a launcher program that does not exist: 502, no record, account free", async () => {
    const w = newWorld();
    const r = await startRelay(w);
    save(w, { ...w.settings, launcher: { program: path.join(w.dir, "no-such-program"), args: [] } });
    refused(await startReq(r, w), 502, "launcher failed");
    nothingLeft(w);
    save(w);
    await started(r, w);
  });

  test("a pid of a process that ran before the launch is not accepted, and that process is not ended", async () => {
    const w = newWorld();
    const old = spawnOwned(["-e", "setTimeout(() => {}, 90000)"], process.env);
    await sleep(3500);
    setMode(w, "given-pid", { pid: old.child.pid });
    const r = await startRelay(w);
    refused(await startReq(r, w), 502, "launcher failed");
    nothingLeft(w);
    await sleep(500);
    assert.equal(old.child.exitCode, null);
    assert.equal(old.child.signalCode, null);
    assert.match(readLog(w), /process not new/);
  });

  for (const mode of ["hang", "hang-child"]) {
    test(`launcher timeout (${mode}): 502, the launcher and its children are ended, account free`, async () => {
      const w = newWorld();
      setMode(w, mode);
      const r = await startRelay(w, { HQ_RELAY_LAUNCH_SECONDS: "3" });
      refused(await startReq(r, w), 502, "launcher failed");
      await gone(calls(w)[0].pid, "the launcher");
      if (mode === "hang-child")
        await gone(Number(fs.readFileSync(path.join(w.control, "hang-child.txt"), "utf8")), "the launcher's child");
      nothingLeft(w);
      assert.match(readLog(w), /launcher failed \(timeout\)/);
      setMode(w, "ok");
      await started(r, w);
    });
  }
});

describe("#119 AC8: start-up states", () => {
  test("a session that never beats is starting, then started, not listening; the account stays taken", async () => {
    const w = newWorld();
    const r = await startRelay(w, { HQ_RELAY_STARTING_SECONDS: "3" });
    const id = await started(r, w);
    assert.equal(await stateOf(r, w, id), "starting");
    await waitState(r, w, id, "started, not listening");
    refused(await startReq(r, w), 409, "already listening");
    assert.equal((await stopReq(r, w, id)).status, 200);
    await started(r, w);
  });

  test("a session that exits is removed and the account is free", async () => {
    const w = newWorld();
    const r = await startRelay(w);
    const id = await started(r, w);
    const [pid] = sessionPids(w);
    fs.writeFileSync(path.join(w.control, `quit-${pid}`), "");
    await gone(pid, "the session");
    assert.deepEqual(await sessions(r, w), []);
    nothingLeft(w);
    assert.notEqual(await started(r, w), id);
  });

  test("a task that waited before the start: the state is busy after the first listener, not starting", async () => {
    const w = newWorld();
    const r = await startRelay(w);
    const sent = await post(r, w, "/message", { text: "waiting task", session: "Example Story C", account: "C" });
    assert.equal(sent.status, 201, sent.text);
    const id = await started(r, w);
    const l = listenFromMessage(w);
    assert.equal(await l.exited, 0, l.err());
    assert.match(l.out(), /waiting task/);
    await until("nobody listens", async () => (await get(r, w, "/presence")).json.accounts.C === NOBODY);
    assert.equal(await stateOf(r, w, id), "busy");
  });

  test("records and states survive a relay restart and the session keeps running", async () => {
    const w = newWorld();
    const first = await startRelay(w);
    const id = await started(first, w);
    await first.stop();
    assert.ok(alive(sessionPids(w)[0]), "the session runs through the restart");
    const second = await startRelay(w);
    assert.equal(await stateOf(second, w, id), "starting");
    refused(await startReq(second, w), 409, "already starting");
    assert.equal((await stopReq(second, w, id)).status, 200);
    await gone(sessionPids(w)[0], "the session");
  });
});

describe("#119 AC9: keys and lockout as on other routes; nothing private in answers or logs", () => {
  test("401 without or with a wrong read key, 403 without or with a wrong write code, 405", async () => {
    const w = newWorld();
    const r = await startRelay(w);
    const body = JSON.stringify(GOOD);
    assert.equal((await req(r, "GET", "/starter", {})).status, 401);
    assert.equal((await req(r, "GET", "/starter", { authorization: "Bearer wrong-wrong-wrong-key" })).status, 401);
    for (const url of ["/start", "/stop", "/start-fresh"]) {
      assert.equal((await req(r, "POST", url, {}, body)).status, 401, url);
      assert.equal((await req(r, "POST", url, rh(w), body)).status, 403, url);
      assert.equal(
        (await req(r, "POST", url, { ...rh(w), "x-write-code": "wrong-wrong-wrong-code" }, body)).status,
        403,
        url,
      );
      assert.equal((await get(r, w, url)).status, 405, url);
    }
    assert.equal((await post(r, w, "/starter", {})).status, 405);
    assert.equal((await startReq(r, w, "x".repeat(140_000))).status, 413);
    assert.equal(calls(w).length, 0);
  });

  test("five wrong write codes lock the relay: 429 with Retry-After on the three routes", async () => {
    const w = newWorld();
    const r = await startRelay(w);
    for (let i = 0; i < 5; i++)
      assert.equal(
        (await req(r, "POST", "/start", { ...rh(w), "x-write-code": "wrong-wrong-wrong-code" }, "{}")).status,
        403,
      );
    const locked = [
      await get(r, w, "/starter"),
      await startReq(r, w),
      await stopReq(r, w, "x"),
      await freshReq(r, w, "x"),
    ];
    for (const res of locked) {
      assert.equal(res.status, 429, res.text);
      assert.ok(Number(res.headers["retry-after"]) > 0);
    }
    assert.equal(calls(w).length, 0);
  });

  test("no answer, log, notice or record holds a folder, program name, key or the start message", async () => {
    const w = newWorld();
    const r = await startRelay(w);
    const answers: string[] = [];
    const keep = async (p: Promise<Res>) => {
      const res = await p;
      answers.push(res.text);
      return res;
    };
    await keep(get(r, w, "/starter"));
    const ok = await keep(startReq(r, w));
    assert.equal(ok.status, 201, ok.text);
    await keep(startReq(r, w));
    await keep(get(r, w, "/starter"));
    await keep(stopReq(r, w, ok.json.id));
    setMode(w, "exit1");
    await keep(startReq(r, w));
    save(w, { ...w.settings, launcher: { program: path.join(w.dir, "no-such-program"), args: [] } });
    await keep(startReq(r, w));
    save(w, { ...w.settings, projects: [{ ...w.settings.projects[0], folder: path.join(w.dir, `${STORY}-gone`) }] });
    await keep(startReq(r, w));
    save(w, { ...w.settings, projects: [{ ...w.settings.projects[0], folder: "zz-private-relative" }] });
    await keep(startReq(r, w));
    await until("the notices", async () => (await messages(r, w)).length >= 2);
    const all = [...answers, r.output(), readLog(w), fs.readFileSync(w.store, "utf8")].join("\n");
    for (const secret of ["zz-private", "fake-launcher", "no-such-program", w.readKey, w.writeCode, "You were started"])
      assert.ok(!all.includes(secret), `leaked: ${secret}`);
  });
});

describe("#119 AC10: large data", () => {
  test("200 projects and a full log: GET /starter under 1 s; the start message stays within its limits", async () => {
    const w = newWorld();
    const folder = w.settings.projects[0].folder;
    w.settings.projects = Array.from({ length: 200 }, (_, i) => ({
      id: `project-${i}`,
      name: `Project number ${i}`,
      folder,
    }));
    save(w);
    fs.writeFileSync(starterLog(w), `${"x".repeat(127)}\n`.repeat(8192)); // 1 MiB
    const r = await startRelay(w);
    const t0 = performance.now();
    const l = await listing(r, w);
    const took = performance.now() - t0;
    assert.equal(l.projects.length, 200);
    assert.ok(took < 1000, `GET /starter took ${Math.round(took)} ms`);
    await started(r, w, { project: "project-199", account: "C" });
    const message = payload(w).startMessage;
    assert.ok(message.length <= 8000, `${message.length} characters`);
    assert.ok((calls(w)[0].argv.at(-1) as string).length <= 24_000);
    assert.match(message, /^Start project: Project number 199, folder /m);
    assert.match(message, /^- Project number 0: /m);
    const more = /^(\d+) more listed projects are in the "projects" list of /m.exec(message);
    assert.ok(more, "the projects that do not fit are counted");
    const listed = message.split("\n").filter((x) => /^- Project number \d+: /.test(x)).length;
    assert.equal(listed + Number(more[1]), 199);
    assert.ok(fs.existsSync(`${starterLog(w)}.1`), "the full log moved to one old file");
    assert.ok(fs.statSync(starterLog(w)).size < 4096);
  });
});

describe("#119 AC11: the start message and its listen command", () => {
  test("the message says who started it, the session, the rules, the projects and how to work", async () => {
    const w = newWorld();
    const r = await startRelay(w);
    await started(r, w);
    const message = payload(w).startMessage;
    const slash = (p: string) => p.replaceAll("\\", "/");
    const text = slash(message);
    assert.match(message, /channel starter/);
    assert.match(message, /^Account: C$/m);
    assert.match(message, /^Session name: Example Story C$/m);
    assert.ok(text.includes(slash(w.settings.projects[0].folder)), "the start project's folder");
    assert.ok(text.includes(`Example Game: ${slash(w.settings.projects[1].folder)}`), "the other project");
    assert.match(text, /tools\/channel\/skill\/listen\/SKILL\.md/);
    assert.match(text, /docs\/channel-rules\.md/);
    assert.match(message, /CLAUDE\.md/);
    assert.match(message, /branch and pull request/);
    assert.match(message, /ask with choices/);
    assert.ok(message.length <= 8000);
    assert.ok(!message.includes(w.readKey) && !message.includes(w.writeCode));
  });

  test("the command has --account and its listener shows the account as listening", async () => {
    const w = newWorld();
    w.settings.projects[0].name = "Zoë's Story";
    save(w);
    const r = await startRelay(w);
    const id = await started(r, w, { project: "example-story", account: "P" });
    const c = commandOf(payload(w).startMessage);
    assert.equal(c.account, "P");
    assert.equal(c.session, "Zoë's Story P");
    assert.equal(c.cli, tools.cli.replaceAll("\\", "/"));
    listenFromMessage(w);
    await waitState(r, w, id, "listening");
    const p = (await get(r, w, "/presence")).json;
    assert.equal(p.accounts.P, "listening");
    assert.deepEqual(p.sessions, [{ session: "Zoë's Story P", account: "P", state: "listening" }]);
  });
});

// ---- #139: Start fresh ----

const STARTED_WITH_MODEL = { ...GOOD, model: "example-model" };
// 2027-03-08 is a Monday before a work day: after the wrap-up time of 23:15.
const LATE = "2027-03-08T23:40";

// The old session is still the one that runs, and the launcher was run for it only.
async function untouched(r: Relay, w: World, id: string): Promise<void> {
  const [pid] = sessionPids(w);
  await sleep(300);
  assert.ok(alive(pid), "the old session still runs");
  assert.equal(calls(w).length, 1, "the launcher was not run again");
  assert.deepEqual(
    (await sessions(r, w)).map((s) => s.id),
    [id],
  );
}
function freshRefused(res: Res, status: number, body: Record<string, unknown>): void {
  assert.equal(res.status, status, res.text);
  assert.deepEqual(res.json, body);
}
async function freshOk(res: Res, old: string): Promise<string> {
  assert.equal(res.status, 201, res.text);
  assert.deepEqual(res.json, { id: res.json.id, state: "starting", stopped: true });
  assert.match(res.json.id, /^[A-Za-z0-9-]{1,64}$/);
  assert.notEqual(res.json.id, old);
  return res.json.id as string;
}

describe("#139: GET /starter tells the session name, the model and that Start fresh exists", () => {
  test("startFresh is true; each session has its session name and model, null for Default", async () => {
    const w = newWorld();
    const r = await startRelay(w);
    assert.equal((await listing(r, w)).startFresh, true);
    await started(r, w, STARTED_WITH_MODEL);
    await started(r, w, { project: "example-game", account: "P" });
    assert.deepEqual(
      (await sessions(r, w)).map((s) => [s.account, s.session, s.model]),
      [
        ["C", "Example Story C", "example-model"],
        ["P", "Example Game P", null],
      ],
    );
  });

  test("startFresh is true also when starting is not set up", async () => {
    const w = newWorld();
    save(w, "{");
    const r = await startRelay(w);
    const l = await listing(r, w);
    assert.deepEqual([l.configured, l.startFresh], [false, true]);
  });

  test("relay-server --help describes POST /start-fresh", () => {
    const help = spawnSync(process.execPath, [path.join(REPO, "tools", "channel", "relay-server.ts"), "--help"], {
      encoding: "utf8",
    });
    assert.match(help.stdout + help.stderr, /POST\s+\/start-fresh/);
  });
});

describe("#139 AC10: Start fresh ends exactly that session and starts one with the same choice", () => {
  for (const [what, body, model] of [
    ["a model", STARTED_WITH_MODEL, "example-model"],
    ["Default", GOOD, null],
  ] as const) {
    test(`started with ${what}: same project, account and model; the other account keeps running`, async () => {
      const w = newWorld();
      const r = await startRelay(w);
      const id = await started(r, w, body);
      const other = await started(r, w, { project: "example-game", account: "P" });
      const [oldPid, otherPid] = sessionPids(w);
      const next = await freshOk(await freshReq(r, w, id), id);
      await gone(oldPid, "the old session");
      assert.ok(alive(otherPid), "the session of the other account runs");
      assert.equal(calls(w).length, 3, "exactly one start");
      const p = payload(w);
      assert.deepEqual([p.account, p.model, p.folder], ["C", model, w.settings.projects[0].folder]);
      const list = await sessions(r, w);
      assert.deepEqual(list.map((s) => s.id).sort(), [next, other].sort());
      const s = list.find((x) => x.id === next) as Session;
      assert.deepEqual(
        [s.project, s.account, s.session, s.model, s.state],
        ["example-story", "C", "Example Story C", model, "starting"],
      );
      await until("stopped and started notices", async () => {
        const texts = (await messages(r, w)).map((m) => m.text);
        return texts.filter((t) => t.includes("account C")).length >= 3;
      });
    });
  }

  test("a session from before a relay restart is started fresh from the record", async () => {
    const w = newWorld();
    const first = await startRelay(w);
    const id = await started(first, w, STARTED_WITH_MODEL);
    await first.stop();
    const second = await startRelay(w);
    await freshOk(await freshReq(second, w, id), id);
    await gone(sessionPids(w)[0], "the old session");
    assert.equal(payload(w).model, "example-model");
  });

  test("a listener of the old session that ends a moment after it does not block the new one", async () => {
    const w = newWorld();
    const r = await startRelay(w);
    const id = await started(r, w);
    const listener = listenFromMessage(w);
    await waitState(r, w, id, "listening");
    const answer = freshReq(r, w, id);
    await sleep(1500);
    await end(listener.child);
    await freshOk(await answer, id);
    assert.equal(calls(w).length, 2);
  });
});

describe("#139 AC12: a start that would be refused leaves the running session alone", () => {
  test("after wrap-up time: 409 with the shutdown time", async () => {
    const w = newWorld();
    const early = await startRelay(w);
    const id = await started(early, w);
    await early.stop();
    const late = await startRelay(w, { NIGHT_GUARD_NOW: LATE });
    const res = await freshReq(late, w, id);
    freshRefused(res, 409, { error: "after wrap-up time", shutdown: "23:55", stopped: false });
    await untouched(late, w, id);
  });

  const cases: [string, (w: World) => void, number, string][] = [
    ["the settings are invalid", (w) => save(w, "{"), 502, "starter not set up"],
    ["the settings are gone", (w) => fs.rmSync(w.settingsFile), 502, "starter not set up"],
    [
      "the project is no longer listed",
      (w) => save(w, { ...w.settings, projects: [w.settings.projects[1]] }),
      400,
      "project not listed",
    ],
    [
      "the account is no longer offered",
      (w) => save(w, { ...w.settings, accounts: ["P"] }),
      400,
      "account not on this PC",
    ],
    ["the model is no longer offered", (w) => save(w, { ...w.settings, models: [] }), 400, "model not offered"],
    [
      "the project folder is missing",
      (w) => fs.rmSync(w.settings.projects[0].folder, { recursive: true }),
      502,
      "project folder missing",
    ],
  ];
  for (const [what, change, status, error] of cases) {
    test(`${what}: ${status} ${error}, stopped false`, async () => {
      const w = newWorld();
      const r = await startRelay(w);
      const id = await started(r, w, STARTED_WITH_MODEL);
      change(w);
      freshRefused(await freshReq(r, w, id), status, { error, stopped: false });
      await untouched(r, w, id);
      assert.match(readLog(w), new RegExp(`fresh project=.*result=refused: ${error}`));
    });
  }

  test("a listener with another session name has the account: 409 already listening, stopped false", async () => {
    const w = newWorld();
    const r = await startRelay(w);
    const id = await started(r, w);
    listen(w, tools.cli, ["--session", "Work by hand", "--account", "C", "--timeout", "90"]);
    await until("the other listener", async () =>
      (await get(r, w, "/presence")).json.sessions.some((s: { session: string }) => s.session === "Work by hand"),
    );
    freshRefused(await freshReq(r, w, id), 409, { error: "already listening", stopped: false });
    await untouched(r, w, id);
  });
});

describe("#139 AC11, AC13, AC14: nothing is started without an ended session, and nothing twice", () => {
  test("an unknown id, an ended session and a session without a process id: 404, nothing starts", async () => {
    const w = newWorld();
    const r = await startRelay(w);
    const notFound = { error: "not found", stopped: false };
    for (const id of [crypto.randomUUID(), "nope", "", "../C", "C"])
      freshRefused(await freshReq(r, w, id), 404, notFound);
    assert.equal(calls(w).length, 0);
    const id = await started(r, w);
    const [pid] = sessionPids(w);
    fs.writeFileSync(path.join(w.control, `quit-${pid}`), "");
    await gone(pid, "the session");
    freshRefused(await freshReq(r, w, id), 404, notFound);
    assert.equal(calls(w).length, 1);
    setMode(w, "ok", { delayMs: 3000 });
    const first = startReq(r, w);
    await until("the launcher runs", () => calls(w).length === 2);
    const [s] = await sessions(r, w);
    freshRefused(await freshReq(r, w, s.id), 404, notFound);
    assert.equal((await first).status, 201);
    assert.equal(calls(w).length, 2);
  });

  test("a body without a text id: 400, nothing is ended", async () => {
    const w = newWorld();
    const r = await startRelay(w);
    const id = await started(r, w);
    for (const body of [{}, { id: 5 }, "[]"]) assert.equal((await post(r, w, "/start-fresh", body)).status, 400);
    await untouched(r, w, id);
  });

  // Not over HTTP, for the same reason as "two stop requests at once".
  test("two requests at once: one stop, one start, the same answer; the old id gives 404 after it", async () => {
    await withFakeProcesses(async (fake, starter, w, id) => {
      const both = [starter.startFresh(id), starter.startFresh(id)];
      fake.running = false;
      const [one, two] = await Promise.all(both);
      assert.equal(one.status, 201, JSON.stringify(one));
      assert.notEqual(one.id, id);
      assert.deepEqual(two, one);
      assert.equal(fake.ended.length, 1, "one stop");
      assert.equal(calls(w).length, 2, "one start");
      assert.deepEqual(await starter.startFresh(id), { status: 404, error: "not found", stopped: false });
      assert.equal(calls(w).length, 2);
      assert.deepEqual(
        starter.list().sessions.map((x) => x.id),
        [one.id],
      );
    });
  });

  test("the launcher fails after the stop: 502 with stopped true, the account is free, no retry", async () => {
    const w = newWorld();
    const r = await startRelay(w);
    const id = await started(r, w);
    const [pid] = sessionPids(w);
    setMode(w, "exit1");
    freshRefused(await freshReq(r, w, id), 502, { error: "launcher failed", stopped: true });
    await gone(pid, "the old session");
    assert.equal(calls(w).length, 2);
    assert.deepEqual(await sessions(r, w), []);
    setMode(w, "ok");
    await started(r, w);
  });

  test("a listener of the old session name outlives it: 409 already listening, stopped true", async () => {
    const w = newWorld();
    const r = await startRelay(w);
    const id = await started(r, w);
    const [pid] = sessionPids(w);
    // started by the test, so it is not in the session's process tree
    listenFromMessage(w);
    await waitState(r, w, id, "listening");
    const t0 = Date.now();
    freshRefused(await freshReq(r, w, id), 409, { error: "already listening", stopped: true });
    assert.ok(Date.now() - t0 >= 4000, "the relay waits for the listener to go");
    assert.ok(Date.now() - t0 < 20_000, "but not for long");
    await gone(pid, "the old session");
    assert.equal(calls(w).length, 1);
  });

  test("the stop fails: 500 not stopped, stopped false, nothing is started, the session stays", async () => {
    await withFakeProcesses(async (fake, starter, w, id) => {
      assert.deepEqual(await starter.startFresh(id), { status: 500, error: "not stopped", stopped: false });
      assert.equal(fake.ended.length, 1);
      assert.equal(calls(w).length, 1);
      assert.deepEqual(
        starter.list().sessions.map((s) => s.id),
        [id],
      );
    });
  });

  // #182: between asking for the end and the end there is a moment in which the process still counts as running.
  test("the new session starts only when the ended one is really gone", async () => {
    await withFakeProcesses(async (fake, starter, w, id) => {
      let looks = 3;
      const launchedMeanwhile: number[] = [];
      fake.stillRuns = () => {
        if (looks === 0) return false;
        looks -= 1;
        launchedMeanwhile.push(calls(w).length);
        return true;
      };
      const res = await starter.startFresh(id);
      assert.equal(res.status, 201, JSON.stringify(res));
      assert.deepEqual(launchedMeanwhile, [1, 1, 1], "only the old session's launch, while it still runs");
      assert.equal(fake.ended.length, 1);
      assert.equal(calls(w).length, 2);
    });
  });

  test("the session goes between the checks and the stop: 404, stopped false, nothing is started", async () => {
    await withFakeProcesses(async (fake, starter, w, id) => {
      fake.looksLeft = 1;
      assert.deepEqual(await starter.startFresh(id), { status: 404, error: "not found", stopped: false });
      assert.deepEqual(fake.ended, []);
      assert.equal(calls(w).length, 1);
    });
  });
});
