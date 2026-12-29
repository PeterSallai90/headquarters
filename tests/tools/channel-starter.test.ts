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
// --start-id (#154) is optional here so that only the tests about it depend on it; they assert it.
const COMMAND =
  /^node "([^"]+)" listen --session "([^"]+)" --account ([CPL])(?: --start-id ([0-9a-f-]{36}))? --timeout (\d+)$/m;
function commandOf(message: string) {
  const m = COMMAND.exec(message);
  assert.ok(m, `the start message has the listen command:\n${message}`);
  return { cli: m[1], session: m[2], account: m[3], startId: m[4] as string | undefined, timeout: m[5] };
}
function listen(w: World, cli: string, args: string[]) {
  return spawnOwned([cli, "listen", ...args], childEnv(w));
}
function listenFromMessage(w: World) {
  const c = commandOf(payload(w).startMessage);
  const startId = c.startId === undefined ? [] : ["--start-id", c.startId];
  return listen(w, c.cli, ["--session", c.session, "--account", c.account, ...startId, "--timeout", "90"]);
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

  // #154: with a session from before the fix; a listener of a newer one ends itself (#154 criterion 13).
  test("a listener of the old session that ends a moment after it does not block the new one", async () => {
    const w = newWorld();
    const r = await startRelay(w);
    const id = await started(r, w);
    startedTheOldWay(w);
    const listener = listenTheOldWay(w);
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

  // #154: was any listener under the old name; now only one of a session from before the fix (criterion 17). A
  // newer one ends itself (criterion 13), or is the fake of criterion 14.
  test("#154 AC17: a session started the old way, its listener outlives it: 409 already listening, stopped true", async () => {
    const w = newWorld();
    const r = await startRelay(w);
    const id = await started(r, w);
    const [pid] = sessionPids(w);
    startedTheOldWay(w);
    // started by the test, so it is not in the session's process tree
    listenTheOldWay(w);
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

// ---- #154: a stop leaves no listener behind ----
// A "tied" listener is run by the test with the command of the start message: it is outside the session's
// process tree, like a listener whose parent shell has already ended.

const STUCK = path.join(import.meta.dirname, "fixtures", "stuck-listener.ts");
const NAME = "Example Story C";
const STOPPED_TEXT = /this session was stopped by the channel starter; do not start its listener again/;
type Proc = ReturnType<typeof spawnOwned>;

const recordPath = (w: World, account = "C") => path.join(starterDir(w), `${account}.json`);
const presenceFolder = (w: World) => path.join(path.dirname(w.store), "presence");
const presenceFiles = (w: World) =>
  (fs.existsSync(presenceFolder(w)) ? fs.readdirSync(presenceFolder(w)) : [])
    .filter((n) => n.endsWith(".json"))
    .map((n) => JSON.parse(fs.readFileSync(path.join(presenceFolder(w), n), "utf8")) as Record<string, unknown>);
const marks = (w: World) => starterFiles(w).filter((n) => n.endsWith(".stopped"));

// Makes the record of account C one from before the fix, and runs its listener without --start-id.
function startedTheOldWay(w: World): void {
  const data = JSON.parse(fs.readFileSync(recordPath(w), "utf8"));
  delete data.tied;
  fs.writeFileSync(recordPath(w), JSON.stringify(data));
}
function listenTheOldWay(w: World): Proc {
  const c = commandOf(payload(w).startMessage);
  return listen(w, c.cli, ["--session", c.session, "--account", c.account, "--timeout", "90"]);
}
const byHand = (w: World, session: string, account: string): Proc =>
  listen(w, tools.cli, ["--session", session, "--account", account, "--timeout", "90"]);
const listens = (w: World, p: Proc) =>
  until("the listener shows", () => presenceFiles(w).some((f) => f.pid === p.child.pid));

async function endsWithin(p: Proc, ms = 5000): Promise<number | null> {
  const none = Symbol("none");
  const code = await Promise.race([p.exited, sleep(ms).then(() => none)]);
  assert.notEqual(code, none, `the listener still runs after ${ms} ms`);
  return code as number | null;
}
async function endedStopped(p: Proc, ms = 5000): Promise<void> {
  assert.equal(await endsWithin(p, ms), 1, p.err());
  assert.match(p.err(), STOPPED_TEXT);
  assert.equal(p.out(), "", "it took and printed nothing");
}
const stillRunning = (p: Proc, what: string) => assert.equal(p.child.exitCode, null, `${what}: ${p.err()}`);

async function send(r: Relay, w: World, text: string, session = NAME, account = "C"): Promise<void> {
  const res = await post(r, w, "/message", { text, session, account });
  assert.equal(res.status, 201, res.text);
}
function messageState(w: World, text: string): string | undefined {
  const res = spawnSync(process.execPath, [tools.cli, "list"], { env: childEnv(w), encoding: "utf8" });
  assert.equal(res.status, 0, res.stderr);
  const all = res.stdout.split("\n").filter(Boolean);
  return all.map((x) => JSON.parse(x) as { text: string; state: string }).find((m) => m.text === text)?.state;
}
async function takes(p: Proc, text: string): Promise<void> {
  assert.equal(await endsWithin(p, 10_000), 0, p.err());
  assert.equal((JSON.parse(p.out()) as { text: string }).text, text);
}
async function nobodyOn(r: Relay, w: World, account = "C"): Promise<void> {
  const p = (await get(r, w, "/presence")).json;
  assert.equal(p.accounts[account], NOBODY, JSON.stringify(p));
  assert.ok(!p.sessions.some((s: { account: string }) => s.account === account), JSON.stringify(p));
}
// A started session with its tied listener listening.
async function withTied(r: Relay, w: World): Promise<{ id: string; pid: number; l: Proc }> {
  const id = await started(r, w);
  const l = listenFromMessage(w);
  await waitState(r, w, id, "listening");
  return { id, pid: sessionPids(w).at(-1) as number, l };
}
async function sessionDies(w: World, pid: number): Promise<void> {
  fs.writeFileSync(path.join(w.control, `quit-${pid}`), "");
  await gone(pid, "the session");
}
function stuck(w: World, startId: string): Proc {
  return spawnOwned([STUCK, presenceFolder(w), NAME, "C", startId], childEnv(w));
}

describe("#154: the start message ties the listener to its start", () => {
  test("the command has --start-id with the id of the start, the message asks for the complete command, the record is tied", async () => {
    const w = newWorld();
    const r = await startRelay(w);
    const id = await started(r, w);
    const message = payload(w).startMessage;
    assert.equal(commandOf(message).startId, id, message);
    assert.match(
      message,
      /^node "[^"]+" listen --session "[^"]+" --account C --start-id [0-9a-f-]{36} --timeout 3600$/m,
    );
    assert.equal(message.match(/--start-id/g)?.length, 2, "the command, and the sentence about every restart");
    assert.equal(JSON.parse(fs.readFileSync(recordPath(w), "utf8")).tied, true);
  });

  test("listen --start-id writes it into the presence file; without the option there is none", async () => {
    const w = newWorld();
    const startId = crypto.randomUUID();
    const tied = listen(w, tools.cli, ["--session", "a", "--start-id", startId, "--timeout", "90"]);
    const plain = byHand(w, "b", "C");
    await listens(w, plain);
    await until("both presence files", () => presenceFiles(w).length === 2 || tied.child.exitCode !== null);
    stillRunning(tied, "the listener with --start-id");
    const of = (p: Proc) => presenceFiles(w).find((f) => f.pid === p.child.pid) as Record<string, unknown>;
    assert.equal(of(tied).startId, startId);
    assert.ok(!("startId" in of(plain)));
  });

  test("listen --start-id with no UUID is refused; other commands ignore the option; the help names it", () => {
    const w = newWorld();
    const run = (...args: string[]) =>
      spawnSync(process.execPath, [tools.cli, ...args], { env: childEnv(w), encoding: "utf8" });
    for (const bad of ["nope", "../x", ""]) {
      const res = run("listen", "--start-id", bad, "--timeout", "0");
      assert.equal(res.status, 1, res.stderr);
      assert.match(res.stderr, /--start-id/);
      assert.doesNotMatch(res.stderr, /unknown option/);
    }
    assert.equal(run("list", "--start-id", "nope").status, 0);
    assert.match(run("--help").stderr, /--start-id/);
  });

  test("the skill and the channel rules say to keep --start-id", () => {
    for (const file of [
      ["tools", "channel", "skill", "listen", "SKILL.md"],
      ["docs", "channel-rules.md"],
    ])
      assert.match(fs.readFileSync(path.join(REPO, ...file), "utf8"), /--start-id/);
  });
});

describe("#154 AC1, AC2: a stopped session's listener ends and takes nothing", () => {
  test("AC1, AC2: stop answers 200, at once nobody listens, the listener ends within 5 s; a task sent then waits for the new session", async () => {
    const w = newWorld();
    const r = await startRelay(w);
    const { id, pid, l } = await withTied(r, w);
    const res = await stopReq(r, w, id);
    assert.deepEqual([res.status, res.json], [200, { id }], res.text);
    const answered = performance.now();
    await send(r, w, "sent right after the 200");
    await nobodyOn(r, w);
    assert.deepEqual(await sessions(r, w), []);
    await endedStopped(l, 5000 - (performance.now() - answered));
    await gone(pid, "the session");
    assert.equal(messageState(w, "sent right after the 200"), "open");
    await started(r, w);
    const next = listenFromMessage(w);
    await takes(next, "sent right after the 200");
  });

  test("AC3: stop and a new start right after one another: the new listener stays, the old one takes nothing", async () => {
    const w = newWorld();
    const r = await startRelay(w);
    const { id, l } = await withTied(r, w);
    assert.equal((await stopReq(r, w, id)).status, 200);
    const nextId = await started(r, w);
    const next = listenFromMessage(w);
    await waitState(r, w, nextId, "listening");
    await endedStopped(l);
    await sleep(600);
    stillRunning(next, "the new listener is not ended by the old stop");
    await send(r, w, "for the new session");
    await takes(next, "for the new session");
  });

  test("AC3: a presence file of a stopped start does not count for a new listener; without the stop it does", async () => {
    const w = newWorld();
    const old = crypto.randomUUID();
    const fake = stuck(w, old);
    await listens(w, fake);
    const args = () => ["--session", NAME, "--account", "C", "--start-id", crypto.randomUUID(), "--timeout", "90"];
    const refusedOne = listen(w, tools.cli, args());
    assert.equal(await endsWithin(refusedOne, 10_000), 1);
    assert.match(refusedOne.err(), /already listening/);
    fs.mkdirSync(starterDir(w), { recursive: true });
    fs.writeFileSync(path.join(starterDir(w), `${old}.stopped`), "");
    const next = listen(w, tools.cli, args());
    await until("the new listener shows", () => next.child.exitCode !== null || presenceFiles(w).length === 2);
    stillRunning(next, "not blocked by the stopped one");
  });

  test("AC3: two starts while a stopped listener is still there start exactly one session", async () => {
    const w = newWorld();
    const r = await startRelay(w);
    const id = await started(r, w);
    const fake = stuck(w, id);
    await listens(w, fake);
    assert.equal((await stopReq(r, w, id)).status, 200);
    const both = Promise.all([startReq(r, w), startReq(r, w)]);
    await sleep(1000);
    await end(fake.child);
    const res = await both;
    assert.deepEqual(res.map((x) => x.status).sort(), [201, 409], res.map((x) => x.text).join(" "));
    assert.equal(calls(w).length, 2, "one more launch");
  });

  test("AC1: a listener started after the stop ends at once, shows nothing and takes nothing", async () => {
    const w = newWorld();
    const r = await startRelay(w);
    const id = await started(r, w);
    assert.equal((await stopReq(r, w, id)).status, 200);
    await send(r, w, "waiting");
    const l = listen(w, tools.cli, ["--session", NAME, "--account", "C", "--start-id", id, "--timeout", "90"]);
    await endedStopped(l);
    assert.deepEqual(presenceFiles(w), []);
    assert.equal(messageState(w, "waiting"), "open");
  });

  test("AC1: a listener that waits for the store lock while its start is stopped takes nothing", async () => {
    const w = newWorld();
    const startId = crypto.randomUUID();
    const l = listen(w, tools.cli, ["--session", NAME, "--account", "C", "--start-id", startId, "--timeout", "90"]);
    await until("the listener shows", () => presenceFiles(w).length === 1 || l.child.exitCode !== null);
    stillRunning(l, "the listener");
    // the task is made in another store and appended while this test holds the lock of the real one
    const other = path.join(w.dir, "other", "store.jsonl");
    const made = spawnSync(process.execPath, [tools.cli, "inbox", "under the lock", "--session", NAME], {
      env: childEnv(w, { HQ_CHANNEL_STORE: other }),
      encoding: "utf8",
    });
    assert.equal(made.status, 0, made.stderr);
    fs.writeFileSync(`${w.store}.lock`, "test", { flag: "wx" });
    try {
      fs.appendFileSync(w.store, fs.readFileSync(other, "utf8"));
      await sleep(1500); // the listener has seen the task and waits for the lock
      fs.mkdirSync(starterDir(w), { recursive: true });
      fs.writeFileSync(path.join(starterDir(w), `${startId}.stopped`), "");
    } finally {
      fs.rmSync(`${w.store}.lock`, { force: true });
    }
    await endedStopped(l);
    assert.equal(messageState(w, "under the lock"), "open");
    assert.deepEqual(presenceFiles(w), []);
  });

  test("AC11: with 5,000 messages and 200 listed projects the listener still ends within 5 s", async () => {
    const w = newWorld();
    const folder = w.settings.projects[0].folder;
    w.settings.projects = [
      w.settings.projects[0],
      ...Array.from({ length: 199 }, (_, i) => ({ id: `project-${i}`, name: `Project number ${i}`, folder })),
    ];
    save(w);
    const made = spawnSync(process.execPath, [tools.cli, "inbox", "filler", "--session", "somebody else"], {
      env: childEnv(w),
      encoding: "utf8",
    });
    assert.equal(made.status, 0, made.stderr);
    const one = JSON.parse(fs.readFileSync(w.store, "utf8")) as Record<string, unknown>;
    fs.appendFileSync(
      w.store,
      Array.from({ length: 4999 }, () => `${JSON.stringify({ ...one, id: crypto.randomUUID() })}\n`).join(""),
    );
    const r = await startRelay(w);
    const { id, l } = await withTied(r, w);
    assert.equal((await stopReq(r, w, id)).status, 200);
    const answered = performance.now();
    await nobodyOn(r, w);
    assert.deepEqual(await sessions(r, w), []);
    await endedStopped(l, 5000 - (performance.now() - answered));
  });
});

describe("#154 AC4: a normal stop, with the listener inside the process tree", () => {
  test("AC4: the account is free at once, window and listener are gone", async () => {
    const w = newWorld();
    setMode(w, "ok-listener");
    const r = await startRelay(w);
    const id = await started(r, w);
    await waitState(r, w, id, "listening");
    const [pid] = sessionPids(w);
    const child = Number(fs.readFileSync(path.join(w.control, `child-${pid}.txt`), "utf8"));
    assert.equal((await stopReq(r, w, id)).status, 200);
    await nobodyOn(r, w);
    await gone(pid, "the session");
    await gone(child, "its listener");
    setMode(w, "ok");
    await started(r, w);
  });
});

describe("#154 AC5, AC15: the session process has already ended and its listener still runs", () => {
  for (const [route, listFirst] of [
    ["/stop", false],
    ["/stop", true],
    ["/start-fresh", false],
    ["/start-fresh", true],
  ] as const) {
    const ac = route === "/stop" ? "AC5" : "AC15";
    test(`${ac}: ${route}${listFirst ? " after a list read dropped the record" : ""}: 404, the listener ends without a task, the account is free`, async () => {
      const w = newWorld();
      const r = await startRelay(w);
      const { id, pid, l } = await withTied(r, w);
      await sessionDies(w, pid);
      if (listFirst) assert.deepEqual(await sessions(r, w), []);
      const res = await post(r, w, route, { id });
      const body = route === "/stop" ? { error: "not found" } : { error: "not found", stopped: false };
      assert.deepEqual([res.status, res.json], [404, body], res.text);
      await send(r, w, "after the 404");
      await nobodyOn(r, w);
      await endedStopped(l);
      assert.equal(messageState(w, "after the 404"), "open");
      assert.equal(calls(w).length, 1, "nothing new is started");
      await started(r, w);
    });
  }
});

describe("#154 AC6, AC16: listeners started by hand and of other accounts", () => {
  test("AC6: a hand-started listener under the same name and account keeps running through a stop and receives", async () => {
    const w = newWorld();
    const r = await startRelay(w);
    const id = await started(r, w);
    const other = await started(r, w, { project: "example-game", account: "P" });
    const tiedOther = listenFromMessage(w);
    const hand = byHand(w, NAME, "C");
    await listens(w, hand);
    await waitState(r, w, other, "listening");
    assert.equal((await stopReq(r, w, id)).status, 200);
    await sleep(1000);
    stillRunning(hand, "the hand-started listener");
    stillRunning(tiedOther, "the listener of the other account");
    assert.equal((await get(r, w, "/presence")).json.accounts.C, "listening");
    await send(r, w, "for the hand-started one");
    await takes(hand, "for the hand-started one");
    await send(r, w, "for the other account", "Example Game P", "P");
    await takes(tiedOther, "for the other account");
  });

  test("AC16: Start fresh with a hand-started listener of the same name: 409 already listening, stopped false", async () => {
    const w = newWorld();
    const r = await startRelay(w);
    const id = await started(r, w);
    const hand = byHand(w, NAME, "C");
    await listens(w, hand);
    freshRefused(await freshReq(r, w, id), 409, { error: "already listening", stopped: false });
    await untouched(r, w, id);
    stillRunning(hand, "the hand-started listener");
    assert.deepEqual(marks(w), []);
  });
});

describe("#154 AC7: a stop that fails or is refused while the session runs leaves the listener", () => {
  test("AC7: the stop fails (500): no stop mark, the listener keeps running", async () => {
    await withFakeProcesses(async (_fake, starter, w, id) => {
      const l = listenFromMessage(w);
      await listens(w, l);
      assert.deepEqual(await starter.stop(id), { status: 500, error: "internal error" });
      await sleep(800);
      stillRunning(l, "the listener");
      assert.deepEqual(marks(w), []);
    });
  });

  test("AC7: a damaged record with a running session (404): the listener keeps running", async () => {
    const w = newWorld();
    const r = await startRelay(w);
    const { id, pid, l } = await withTied(r, w);
    fs.writeFileSync(recordPath(w), "{damaged");
    refused(await stopReq(r, w, id), 404, "not found");
    await sleep(800);
    assert.ok(alive(pid), "the session runs");
    stillRunning(l, "the listener");
    assert.deepEqual(marks(w), []);
  });

  test("AC7: a stop while the launcher still runs, and an unknown id (404): no mark is written", async () => {
    const w = newWorld();
    setMode(w, "ok", { delayMs: 3000 });
    const r = await startRelay(w);
    const first = startReq(r, w);
    await until("the launcher runs", () => calls(w).length === 1);
    const [s] = await sessions(r, w);
    refused(await stopReq(r, w, s.id), 404, "not found");
    refused(await stopReq(r, w, crypto.randomUUID()), 404, "not found");
    assert.equal((await first).status, 201);
    assert.deepEqual(marks(w), []);
    const l = listenFromMessage(w);
    await listens(w, l);
    stillRunning(l, "the listener");
  });
});

describe("#154 AC8: a relay restart between start and stop", () => {
  test("AC8: stop by the new relay: 200, the listener ends without a task", async () => {
    const w = newWorld();
    const first = await startRelay(w);
    const { id, l } = await withTied(first, w);
    await first.stop();
    const second = await startRelay(w);
    assert.equal((await stopReq(second, w, id)).status, 200);
    await nobodyOn(second, w);
    await endedStopped(l);
  });

  test("AC8: the session ended and the record was dropped before the restart: 404, the listener ends", async () => {
    const w = newWorld();
    const first = await startRelay(w);
    const { id, pid, l } = await withTied(first, w);
    await sessionDies(w, pid);
    assert.deepEqual(await sessions(first, w), []);
    await first.stop();
    const second = await startRelay(w);
    refused(await stopReq(second, w, id), 404, "not found");
    await endedStopped(l);
  });
});

describe("#154 AC9, AC14: a left-behind listener that does not end", () => {
  function noPrivate(w: World, id: string): void {
    const log = readLog(w);
    for (const secret of ["zz-private", w.readKey, w.writeCode, w.dir, id, "private message text"])
      assert.ok(!log.includes(secret), `leaked into starter.log: ${secret}`);
  }

  test("AC9: stop answers 200 after the wait, the log says a listener was left, nothing else is ended", async () => {
    const w = newWorld();
    const r = await startRelay(w);
    const id = await started(r, w);
    await started(r, w, { project: "example-game", account: "P" });
    const [, otherPid] = sessionPids(w);
    await send(r, w, "private message text", "somebody else");
    const fake = stuck(w, id);
    await listens(w, fake);
    const t0 = performance.now();
    assert.equal((await stopReq(r, w, id)).status, 200);
    const took = performance.now() - t0;
    assert.ok(took >= 4000 && took < 15_000, `the stop took ${Math.round(took)} ms`);
    assert.match(readLog(w), /stop project=example-story account=C model=- result=listener left$/m);
    noPrivate(w, id);
    stillRunning(fake, "the listener that ignores the stop");
    assert.ok(alive(otherPid), "the other session runs");
    await nobodyOn(r, w); // it is not shown, although it still counts for a new start
    refused(await startReq(r, w), 409, "already listening");
    assert.equal(calls(w).length, 2);
  });

  test("AC14: Start fresh: 409 already listening, stopped true, nothing more started, the log says so", async () => {
    const w = newWorld();
    const r = await startRelay(w);
    const id = await started(r, w);
    const [pid] = sessionPids(w);
    const fake = stuck(w, id);
    await listens(w, fake);
    freshRefused(await freshReq(r, w, id), 409, { error: "already listening", stopped: true });
    await gone(pid, "the old session");
    assert.equal(calls(w).length, 1);
    stillRunning(fake, "the listener that ignores the stop");
    assert.match(readLog(w), /result=listener left$/m);
    noPrivate(w, id);
  });
});

describe("#154 AC13: Start fresh with a left-behind listener", () => {
  test("AC13: 201, one new session; the old listener has ended and took nothing; the new one takes the task", async () => {
    const w = newWorld();
    const r = await startRelay(w);
    const { id, pid, l } = await withTied(r, w);
    const next = await freshOk(await freshReq(r, w, id), id);
    await send(r, w, "waiting for the new session");
    await endedStopped(l, 1000); // Start fresh already waited for it
    await gone(pid, "the old session");
    assert.equal(calls(w).length, 2, "exactly one new session");
    assert.deepEqual(
      (await sessions(r, w)).map((s) => s.id),
      [next],
    );
    const fresh = listenFromMessage(w);
    await takes(fresh, "waiting for the new session");
  });
});

describe("#154 AC17: a session started the old way is stopped as before", () => {
  test("AC17: stop answers 200 at once and its listener keeps running", async () => {
    const w = newWorld();
    const r = await startRelay(w);
    const id = await started(r, w);
    startedTheOldWay(w);
    const l = listenTheOldWay(w);
    await listens(w, l);
    const t0 = performance.now();
    assert.equal((await stopReq(r, w, id)).status, 200);
    assert.ok(performance.now() - t0 < 4000, "no wait for a listener that cannot be told apart");
    await sleep(800);
    stillRunning(l, "the listener");
    assert.equal((await get(r, w, "/presence")).json.accounts.C, "listening");
  });
});

interface Marks {
  isStopped(startId: string | undefined): boolean;
  markStopped(id: string): void;
  markGone(id: string): void;
  wasGone(id: string): boolean;
  wasHeard(id: string): boolean;
  markHeard(session: string, account: string, startId?: string): void;
  writeRecord(record: Record<string, unknown>): void;
  removeOrphans(): void;
}
async function withRecords(script: (m: Marks, w: World) => void | Promise<void>): Promise<void> {
  const w = newWorld();
  const before_ = process.env.HQ_CHANNEL_STORE;
  process.env.HQ_CHANNEL_STORE = w.store;
  try {
    await script(await import(pathToFileURL(path.join(tools.dir, "tools", "channel", "starter-records.ts")).href), w);
  } finally {
    if (before_ === undefined) delete process.env.HQ_CHANNEL_STORE;
    else process.env.HQ_CHANNEL_STORE = before_;
  }
}

describe("#154 AC10: a file that cannot be read never ends a listener", () => {
  test("AC10: isStopped is false for no id, no UUID, a missing folder and a file in place of the folder", async () => {
    await withRecords((m, w) => {
      const id = crypto.randomUUID();
      for (const bad of [undefined, "", "nope", "../x", id]) assert.equal(m.isStopped(bad), false, `${bad}`);
      fs.writeFileSync(starterDir(w), "a file");
      assert.equal(m.isStopped(id), false);
      assert.equal(m.wasGone(id), false);
      assert.doesNotThrow(() => m.markStopped(id));
      assert.doesNotThrow(() => m.markGone(id));
    });
  });

  test("AC10: the marks are made for a UUID only; a stop mark replaces the gone mark", async () => {
    await withRecords((m, w) => {
      for (const bad of ["nope", "../x", "C"]) {
        m.markStopped(bad);
        m.markGone(bad);
      }
      assert.deepEqual(starterFiles(w), []);
      const id = crypto.randomUUID();
      m.markGone(id);
      assert.deepEqual([m.wasGone(id), m.isStopped(id)], [true, false]);
      m.markStopped(id);
      assert.deepEqual([m.wasGone(id), m.isStopped(id)], [false, true]);
      assert.deepEqual(starterFiles(w), [`${id}.stopped`]);
      assert.equal(m.isStopped(crypto.randomUUID()), false, "another start");
    });
  });

  test("the marks stay without a record and go after 7 days, also with a file time in the future", async () => {
    await withRecords((m, w) => {
      const [young, old, ahead, gone_] = [1, 2, 3, 4].map(() => crypto.randomUUID());
      for (const id of [young, old, ahead]) m.markStopped(id);
      m.markGone(gone_);
      const days = (n: number) => new Date(Date.now() + n * 86_400_000);
      fs.utimesSync(path.join(starterDir(w), `${old}.stopped`), days(-8), days(-8));
      fs.utimesSync(path.join(starterDir(w), `${ahead}.stopped`), days(8), days(8));
      m.removeOrphans();
      assert.deepEqual(starterFiles(w).sort(), [`${gone_}.gone`, `${young}.stopped`].sort());
      fs.utimesSync(path.join(starterDir(w), `${gone_}.gone`), days(-8), days(-8));
      m.removeOrphans();
      assert.deepEqual(starterFiles(w), [`${young}.stopped`]);
    });
  });

  test("AC3: a listener of an old start does not mark the new record as heard", async () => {
    await withRecords((m) => {
      const id = crypto.randomUUID();
      const record = { v: 1, id, project: "example-story", session: NAME, account: "C", model: null };
      m.writeRecord({ ...record, createdAt: new Date().toISOString(), pid: null, processStart: null, tied: true });
      m.markHeard(NAME, "C", crypto.randomUUID());
      assert.equal(m.wasHeard(id), false);
      m.markHeard(NAME, "C", id);
      assert.equal(m.wasHeard(id), true);
    });
  });

  for (const [what, damage] of [
    ["a damaged record", (w: World) => fs.writeFileSync(recordPath(w), "{damaged")],
    ["a folder in place of the record", (w: World) => fs.mkdirSync(recordPath(w), { recursive: true })],
    ["a file in place of the starter folder", (w: World) => fs.writeFileSync(starterDir(w), "a file")],
  ] as const) {
    test(`AC10: ${what}: listen starts, keeps listening and takes a task`, async () => {
      const w = newWorld();
      if (!what.startsWith("a file")) fs.mkdirSync(starterDir(w), { recursive: true });
      damage(w);
      const startId = crypto.randomUUID();
      const l = listen(w, tools.cli, ["--session", NAME, "--account", "C", "--start-id", startId, "--timeout", "90"]);
      await until("the listener shows", () => presenceFiles(w).length === 1 || l.child.exitCode !== null);
      await sleep(600);
      stillRunning(l, "the listener");
      const sent = spawnSync(process.execPath, [tools.cli, "inbox", "go", "--session", NAME], {
        env: childEnv(w),
        encoding: "utf8",
      });
      assert.equal(sent.status, 0, sent.stderr);
      await takes(l, "go");
    });
  }
});
