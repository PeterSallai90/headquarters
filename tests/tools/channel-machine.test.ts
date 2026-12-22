// #120: PC identity (machine.json, GET /info), the listener account rule, the skill and the documents.
// Run: node --test tests/tools/channel-machine.test.ts
// Everything runs in temporary folders (home, store, keys, machine file) with port 0; the owner's relay and
// channel folder are never touched. Every started process is ended at the latest when the file ends.
import assert from "node:assert/strict";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { pathToFileURL } from "node:url";
import "./helpers/quiet-night.ts";
import { isolateChannelHome } from "./helpers/temp-home.ts";
import { REPO } from "./helpers/temp-root.ts";

const SERVER = path.join(REPO, "tools", "channel", "relay-server.ts");
const CLI = path.join(REPO, "tools", "channel", "relay.ts");
const MACHINE = path.join(REPO, "tools", "channel", "machine.ts");
const SKILL = path.join(REPO, "tools", "channel", "skill", "listen", "SKILL.md");
const RULES = path.join(REPO, "docs", "channel-rules.md");
const SECOND_PC = path.join(REPO, "docs", "channel-second-pc.md");

const UUID4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ID = "3f0c9a52-6c1e-4b7a-9d2f-0a1b2c3d4e5f";
const MARK = "CONTENTMARK";

let root: string;
let home: string;
let counter = 0;
const children = new Set<ChildProcess>();

before(() => {
  root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "hq-machine-")));
  home = isolateChannelHome(root);
});
const ended = (c: ChildProcess) =>
  new Promise<void>((res) => {
    if (c.exitCode !== null || c.signalCode !== null) return res();
    c.once("close", () => res());
    c.kill("SIGKILL");
  });
after(async () => {
  await Promise.all([...children].map(ended));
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
const secret = () => crypto.randomBytes(24).toString("base64url");

interface World {
  dir: string;
  store: string;
  keysFile: string;
  machineFile: string;
  readKey: string;
  writeCode: string;
}
function world(keys = true): World {
  counter += 1;
  const dir = path.join(root, `t${counter}`);
  fs.mkdirSync(dir, { recursive: true });
  const w: World = {
    dir,
    store: path.join(dir, "store.jsonl"),
    keysFile: path.join(dir, "relay-keys.json"),
    machineFile: path.join(dir, "machine.json"),
    readKey: secret(),
    writeCode: secret(),
  };
  if (keys) fs.writeFileSync(w.keysFile, JSON.stringify({ readKey: w.readKey, writeCode: w.writeCode }));
  return w;
}

type Extra = Record<string, string | undefined>;
// Built from nothing HQ_*: only the temporary paths of this world, and the temporary home folder.
function envOf(w: World, extra: Extra = {}): NodeJS.ProcessEnv {
  if (!w.machineFile.startsWith(root) || !w.store.startsWith(root)) throw new Error("paths must be in the temp dir");
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, USERPROFILE: home };
  for (const k of Object.keys(env)) if (k.startsWith("HQ_")) delete env[k];
  env.HQ_CHANNEL_STORE = w.store;
  env.HQ_RELAY_KEYS = w.keysFile;
  env.HQ_RELAY_MACHINE = w.machineFile;
  env.HQ_CHANNEL_HEARTBEAT_SECONDS = "0.2";
  env.HQ_CHANNEL_STALE_SECONDS = "30";
  for (const [k, v] of Object.entries(extra)) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  return env;
}

interface Proc {
  child: ChildProcess;
  out: () => string;
  err: () => string;
  done: Promise<number | null>;
}
function start(script: string, args: string[], env: NodeJS.ProcessEnv): Proc {
  const child = spawn(process.execPath, [script, ...args], { env, stdio: ["ignore", "pipe", "pipe"] });
  children.add(child);
  let out = "";
  let err = "";
  child.stdout.on("data", (d: Buffer) => {
    out += d.toString("utf8");
  });
  child.stderr.on("data", (d: Buffer) => {
    err += d.toString("utf8");
  });
  const done = new Promise<number | null>((res) => child.on("close", (c) => res(c)));
  return { child, out: () => out, err: () => err, done };
}

const LISTENING = /"listening":"127\.0\.0\.1:(\d+)"/;
// Resolves with the port once the relay listens, or with null when it ends first.
function portOrExit(p: Proc): Promise<number | null> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`relay neither listened nor ended: ${p.err()}`)), 30_000);
    const check = () => {
      const m = LISTENING.exec(p.out());
      if (m) {
        clearTimeout(t);
        resolve(Number(m[1]));
      }
    };
    p.child.stdout?.on("data", check);
    void p.done.then(() => {
      clearTimeout(t);
      check();
      resolve(null);
    });
  });
}
async function relay(w: World, extra: Extra = {}) {
  const p = start(SERVER, ["--port", "0"], envOf(w, extra));
  const port = await portOrExit(p);
  assert.ok(port !== null, `relay did not start: ${p.err()}`);
  const stop = async () => {
    await ended(p.child);
    await p.done;
  };
  return { ...p, port, stop };
}

interface Res {
  status: number;
  headers: http.IncomingHttpHeaders;
  text: string;
}
function req(port: number, method: string, url: string, headers: Record<string, string> = {}): Promise<Res> {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: "127.0.0.1", port, method, path: url, headers, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (d: Buffer) => chunks.push(d));
      res.on("end", () =>
        resolve({ status: res.statusCode ?? 0, headers: res.headers, text: Buffer.concat(chunks).toString("utf8") }),
      );
    });
    r.on("error", reject);
    r.end();
  });
}
const bearer = (w: World) => ({ authorization: `Bearer ${w.readKey}` });
async function info(port: number, w: World): Promise<{ machine: { id: string; label: string } }> {
  const res = await req(port, "GET", "/info", bearer(w));
  assert.equal(res.status, 200, `GET /info: ${res.status} ${res.text}`);
  return JSON.parse(res.text);
}

const readFile = (file: string) => JSON.parse(fs.readFileSync(file, "utf8")) as { id: string; label: string };
const leftovers = (dir: string) => fs.readdirSync(dir).filter((n) => n.endsWith(".tmp"));
function assertPrivate(text: string, w: World) {
  for (const needle of [w.dir, root, os.tmpdir(), home, MARK]) {
    assert.ok(!text.includes(needle), "the output holds a path or the file's content");
    assert.ok(!text.includes(JSON.stringify(needle).slice(1, -1)), "found JSON-escaped");
  }
  assert.doesNotMatch(text, /\n\s+at \S+ \(|node:internal|SyntaxError|TypeError/);
}

// ---------------------------------------------------------------------------------------------------------

describe("#120 AC1: the machine file is created once and keeps its id", () => {
  test("first start without a machine file: random v4 id, empty label; a second start reports the same id", async () => {
    const w = world();
    w.machineFile = path.join(w.dir, "new", "sub", "machine.json"); // missing folders are made
    const first = await relay(w);
    assert.ok(fs.existsSync(w.machineFile), "no machine file after the start");
    const made = readFile(w.machineFile);
    assert.deepEqual(Object.keys(made).sort(), ["id", "label"]);
    assert.match(made.id, UUID4);
    assert.equal(made.label, "");
    assert.deepEqual(await info(first.port, w), { machine: made });
    await first.stop();
    const bytes = fs.readFileSync(w.machineFile);
    const second = await relay(w);
    assert.equal((await info(second.port, w)).machine.id, made.id);
    assert.deepEqual(fs.readFileSync(w.machineFile), bytes, "the second start rewrote the file");
    assert.deepEqual(leftovers(path.dirname(w.machineFile)), []);
  });

  test("two fresh channel folders give different ids", async () => {
    const [a, b] = [world(), world()];
    const [ra, rb] = await Promise.all([relay(a), relay(b)]);
    assert.notEqual((await info(ra.port, a)).machine.id, (await info(rb.port, b)).machine.id);
  });

  test("without HQ_RELAY_MACHINE the file is <home>/.headquarters/channel/machine.json", async () => {
    const w = world();
    const file = path.join(home, ".headquarters", "channel", "machine.json");
    fs.rmSync(file, { force: true });
    const r = await relay(w, { HQ_RELAY_MACHINE: undefined });
    assert.equal((await info(r.port, w)).machine.id, readFile(file).id);
  });

  test("8 relays starting at once report one id and leave no temporary file", async () => {
    const w = world();
    const relays = await Promise.all(Array.from({ length: 8 }, () => relay(w)));
    const ids = await Promise.all(relays.map(async (r) => (await info(r.port, w)).machine.id));
    assert.deepEqual([...new Set(ids)], [readFile(w.machineFile).id]);
    assert.deepEqual(leftovers(w.dir), []);
  });

  test("8 processes creating 15 machine files at the same moment: one id per file, no error", async () => {
    assert.ok(fs.existsSync(MACHINE), "tools/channel/machine.ts is missing");
    const w = world();
    const go = path.join(w.dir, "go");
    const script = path.join(w.dir, "race.mjs");
    fs.writeFileSync(
      script,
      `import fs from "node:fs";
import path from "node:path";
const m = await import(${JSON.stringify(pathToFileURL(MACHINE).href)});
const [dir, go] = process.argv.slice(2);
process.stdout.write("ready\\n");
while (!fs.existsSync(go)) await new Promise((r) => setTimeout(r, 2));
const ids = [];
for (let i = 0; i < 15; i++) ids.push(m.loadOrCreateMachine(path.join(dir, "r" + i, "machine.json")).id);
process.stdout.write(JSON.stringify(ids) + "\\n");
`,
    );
    const procs = Array.from({ length: 8 }, () => start(script, [w.dir, go], envOf(w)));
    await until("all processes are ready", () => procs.every((p) => p.out().includes("ready")));
    fs.writeFileSync(go, "");
    for (const p of procs) assert.equal(await p.done, 0, p.err());
    const results = procs.map((p) => JSON.parse(p.out().trim().split("\n")[1] ?? "[]") as string[]);
    for (let i = 0; i < 15; i++) {
      const file = path.join(w.dir, `r${i}`, "machine.json");
      assert.deepEqual([...new Set(results.map((r) => r[i]))], [readFile(file).id], `round ${i}`);
      assert.deepEqual(leftovers(path.dirname(file)), []);
    }
  });

  test("an existing file (label and unknown field) is never rewritten", async () => {
    const w = world();
    const text = `{ "id": "${ID}",\r\n  "label": "Desk PC", "note": "mine" }\r\n`;
    fs.writeFileSync(w.machineFile, text);
    const r = await relay(w);
    assert.deepEqual(await info(r.port, w), { machine: { id: ID, label: "Desk PC" } });
    assert.equal(fs.readFileSync(w.machineFile, "utf8"), text);
  });

  test("readMachine of a missing file gives null and creates nothing", async () => {
    const m = await import(pathToFileURL(MACHINE).href);
    const w = world();
    const file = path.join(w.dir, "none", "machine.json");
    assert.equal(m.readMachine(file), null);
    assert.ok(!fs.existsSync(path.dirname(file)));
    assert.equal(m.defaultMachineFile(), path.join(home, ".headquarters", "channel", "machine.json"));
  });

  test("without keys the relay does not start and creates no machine file", async () => {
    const w = world(false);
    const p = start(SERVER, ["--port", "0"], envOf(w));
    assert.equal(await portOrExit(p), null);
    assert.equal(await p.done, 1);
    assert.ok(!fs.existsSync(w.machineFile));
  });

  test("--make-keys neither creates nor reads the machine file", async () => {
    const w = world(false);
    const a = start(SERVER, ["--make-keys"], envOf(w));
    assert.equal(await a.done, 0, a.err());
    assert.ok(!fs.existsSync(w.machineFile));
    const other = world(false);
    fs.writeFileSync(other.machineFile, "damaged");
    const b = start(SERVER, ["--make-keys"], envOf(other));
    assert.equal(await b.done, 0, b.err());
    assert.equal(fs.readFileSync(other.machineFile, "utf8"), "damaged");
  });
});

const json = (v: unknown) => JSON.stringify(v);
const withLabel = (label: unknown) => json({ id: ID, label, note: MARK });
const DAMAGED: [string, string | Buffer][] = [
  ["an empty file", ""],
  ["half-written JSON", `{"id":"${ID}","label":"${MARK}`],
  ["text that is not JSON", `${MARK} is not JSON`],
  ["an array", json([{ id: ID, label: MARK }])],
  ["null", "null"],
  ["no id", json({ label: MARK })],
  ["an id that is no UUID", json({ id: MARK, label: "" })],
  ["a UUID of another version", json({ id: ID.replace("-4b7a-", "-1b7a-"), label: MARK })],
  ["the all-zero id", json({ id: "00000000-0000-0000-0000-000000000000", label: MARK })],
  ["a label of 41 characters", withLabel(MARK + "x".repeat(41 - MARK.length))],
  ["a label with a control character", withLabel(`${MARK}\u0007`)],
  ["a label with a lone surrogate", `{"id":"${ID}","label":"${MARK}\\ud800"}`],
  ["a number as label", json({ id: ID, label: 7, note: MARK })],
  ["null as label", withLabel(null)],
  ["more than 4096 bytes", json({ id: ID, label: "", note: MARK.repeat(500) })],
  ["a label saved in an ANSI code page", Buffer.from(`{"id":"${ID}","label":"${MARK} \xe9"}`, "latin1")],
];

// Ends with exit 1 and a fixed message; a relay that starts instead is killed and fails the test.
async function refusal(w: World, extra: Extra = {}): Promise<string> {
  const p = start(SERVER, ["--port", "0"], envOf(w, extra));
  try {
    const port = await portOrExit(p);
    assert.equal(port, null, "the relay started instead of refusing");
    assert.equal(await p.done, 1, p.err());
    assert.equal(p.out(), "");
    assertPrivate(p.err(), w);
    return p.err();
  } finally {
    await ended(p.child);
  }
}

describe("#120 AC2: a damaged machine file stops the relay and is never overwritten", { concurrency: 6 }, () => {
  for (const [name, content] of DAMAGED) {
    test(`refused: ${name}`, async () => {
      const w = world();
      fs.writeFileSync(w.machineFile, content);
      const err = await refusal(w);
      assert.match(err, /machine file is invalid/i);
      assert.match(err, /correct it|delete it/i);
      assert.match(err, /HQ_RELAY_MACHINE/);
      assert.deepEqual(fs.readFileSync(w.machineFile), Buffer.from(content), "the file was changed");
      assert.deepEqual(leftovers(w.dir), []);
    });
  }

  test("refused: a folder where the file should be", async () => {
    const w = world();
    fs.mkdirSync(w.machineFile);
    assert.match(await refusal(w), /machine file.*cannot be read/is);
    assert.deepEqual(fs.readdirSync(w.machineFile), []);
  });

  test("refused: a parent that is a file", async () => {
    const w = world();
    const parent = path.join(w.dir, "afile");
    fs.writeFileSync(parent, "x");
    const err = await refusal(w, { HQ_RELAY_MACHINE: path.join(parent, "machine.json") });
    assert.match(err, /machine file.*cannot be (read|created)/is);
    assert.equal(fs.readFileSync(parent, "utf8"), "x");
  });

  test("refused: a path inside the repository, where nothing is created", async () => {
    const w = world();
    const file = path.join(REPO, `machine-test-${crypto.randomUUID()}.json`);
    try {
      const err = await refusal(w, { HQ_RELAY_MACHINE: file });
      assert.match(err, /machine file.*outside the repository/is);
      assert.ok(!err.includes(REPO) && !err.includes(path.basename(file)), "the path is printed");
      assert.ok(!fs.existsSync(file), "a machine file was created in the repository");
    } finally {
      fs.rmSync(file, { force: true });
    }
  });

  test("refused: HQ_RELAY_MACHINE set but empty", async () => {
    const w = world();
    assert.match(await refusal(w, { HQ_RELAY_MACHINE: "" }), /HQ_RELAY_MACHINE is set but empty/);
  });

  test("refused: 8 relays at once on a half-written file all exit 1 and leave it as it was", async () => {
    const w = world();
    const half = `{"id":"${ID}","la`;
    fs.writeFileSync(w.machineFile, half);
    await Promise.all(Array.from({ length: 8 }, () => refusal(w)));
    assert.equal(fs.readFileSync(w.machineFile, "utf8"), half);
    assert.deepEqual(leftovers(w.dir), []);
  });
});

describe("#120 AC2: files that are accepted", () => {
  for (const [name, text, expected] of [
    ["a byte order mark", `\ufeff{"id":"${ID}","label":"Desk"}`, { id: ID, label: "Desk" }],
    ["a label of 40 emoji", json({ id: ID, label: "💻".repeat(40) }), { id: ID, label: "💻".repeat(40) }],
    ["no label", json({ id: ID }), { id: ID, label: "" }],
    ["an unknown field, which is not sent", json({ id: ID, label: "a", host: MARK }), { id: ID, label: "a" }],
    ["an id in capitals, sent in lower case", json({ id: ID.toUpperCase(), label: "" }), { id: ID, label: "" }],
  ] as const) {
    test(`accepted: ${name}`, async () => {
      const w = world();
      fs.writeFileSync(w.machineFile, text);
      const r = await relay(w);
      assert.deepEqual(await info(r.port, w), { machine: expected });
      assert.equal(fs.readFileSync(w.machineFile, "utf8"), text);
    });
  }
});

describe("#120 AC3: GET /info", () => {
  const LABEL = "Árvíztűrő tükörfúrógép 💻 ПК";

  test("exactly id and label, a non-ASCII label unchanged, read once at start", async () => {
    const w = world();
    fs.writeFileSync(w.machineFile, json({ id: ID, label: LABEL }));
    const r = await relay(w);
    const res = await req(r.port, "GET", "/info", bearer(w));
    assert.equal(res.status, 200, res.text);
    assert.match(String(res.headers["content-type"]), /application\/json/);
    assert.deepEqual(JSON.parse(res.text), { machine: { id: ID, label: LABEL } });
    fs.writeFileSync(w.machineFile, "damaged later");
    assert.deepEqual(await info(r.port, w), { machine: { id: ID, label: LABEL } });
  });

  test("401 without or with a wrong key, write code alone included; POST and HEAD 405", async () => {
    const w = world();
    const r = await relay(w);
    for (const headers of [{}, { authorization: "Bearer wrong-wrong-wrong-key" }, { "x-write-code": w.writeCode }]) {
      const res = await req(r.port, "GET", "/info", headers as Record<string, string>);
      assert.equal(res.status, 401);
      assert.ok(!res.text.includes("machine"));
    }
    for (const method of ["POST", "HEAD"]) {
      const res = await req(r.port, method, "/info", { ...bearer(w), "x-write-code": w.writeCode });
      assert.equal(res.status, 405, method);
    }
  });

  test("wrong keys on /info count as attempts: the fifth locks the relay, also for the right key", async () => {
    const w = world();
    const r = await relay(w);
    for (let i = 0; i < 6; i++) assert.equal((await req(r.port, "GET", "/info")).status, 401, "missing header");
    for (let i = 0; i < 5; i++) await req(r.port, "GET", "/info", { authorization: "Bearer wrong-wrong-wrong-key" });
    const res = await req(r.port, "GET", "/info", bearer(w));
    assert.equal(res.status, 429);
    assert.ok(res.headers["retry-after"]);
  });
});

describe("#120 AC6: nothing private in output or log; help", () => {
  test("the start lines and the log name the request, never the id, label, host name or a path", async () => {
    const w = world();
    fs.writeFileSync(w.machineFile, json({ id: ID, label: MARK }));
    const r = await relay(w);
    const res = await req(r.port, "GET", "/info", bearer(w));
    assert.equal(res.status, 200, res.text);
    for (const needle of [os.hostname(), w.readKey, w.writeCode, root]) assert.ok(!res.text.includes(needle));
    await until("the request is logged", () => /GET \/info 200/.test(r.err()));
    const output = r.out() + r.err();
    for (const needle of [ID, os.hostname(), w.readKey, w.writeCode]) assert.ok(!output.includes(needle), "leak");
    assertPrivate(output, w);
  });

  const help = (script: string) => {
    const r = spawnSync(process.execPath, [script, "--help"], { env: envOf(world()), encoding: "utf8" });
    assert.equal(r.status, 0);
    return `${r.stdout}${r.stderr}`;
  };

  test("relay-server.ts --help documents the machine file, /info and that a label needs a restart", () => {
    const text = help(SERVER);
    for (const re of [/HQ_RELAY_MACHINE/, /machine\.json/, /GET\s+\/info/, /label/, /restart/i]) assert.match(text, re);
  });

  test("relay.ts --help documents the account rule", () => {
    const text = help(CLI).replace(/\s+/g, " ");
    assert.match(text, /without an account/i);
    assert.match(text, /another account/i);
  });
});

// ---- the account rule ----

async function cli(w: World, args: string[]): Promise<string> {
  const p = start(CLI, args, envOf(w));
  assert.equal(await p.done, 0, p.err());
  return p.out();
}
async function inbox(w: World, text: string, session?: string, account?: string): Promise<string> {
  const to = [...(session ? ["--session", session] : []), ...(account ? ["--account", account] : [])];
  return JSON.parse(await cli(w, ["inbox", text, ...to])).id as string;
}
const presenceDirOf = (w: World) => path.join(w.dir, "presence");
// Starts a listener and waits until it listens: only messages created after its start are taken.
async function listen(w: World, args: string[]): Promise<Proc> {
  const p = start(CLI, ["listen", ...args, "--timeout", "60"], envOf(w));
  await until("the listener is up", () => {
    assert.equal(p.child.exitCode, null, `listener ended: ${p.err()}`);
    try {
      return fs.readdirSync(presenceDirOf(w)).some((n) => n.endsWith(".json"));
    } catch {
      return false;
    }
  });
  return p;
}
async function taken(p: Proc): Promise<string> {
  const code = await Promise.race([p.done, sleep(10_000).then(() => "no message within 10 s" as const)]);
  assert.equal(code, 0, `${code} ${p.err()}`);
  return JSON.parse(p.out()).id as string;
}
const P = ["--session", "Project P", "--account", "P"];

describe("#120 AC4: listen --account takes its account or no account, never another one", () => {
  test("a message with account P is taken", async () => {
    const w = world();
    const l = await listen(w, P);
    const id = await inbox(w, "for P", "Project P", "P");
    assert.equal(await taken(l), id);
  });

  for (const [name, session] of [
    ["for its session", "Project P"],
    ["without a session", undefined],
  ] as const) {
    test(`a message without an account, ${name}, is taken`, async () => {
      const w = world();
      const l = await listen(w, P);
      const id = await inbox(w, "no account", session);
      assert.equal(await taken(l), id);
    });
  }

  test("messages for C and L are left alone, the later one for P is taken", async () => {
    const w = world();
    const l = await listen(w, P);
    await inbox(w, "for C", "Project P", "C");
    await inbox(w, "for L", undefined, "L");
    const id = await inbox(w, "for P", "Project P", "P");
    assert.equal(await taken(l), id);
    const open = await cli(w, ["list", "--open"]);
    for (const text of ["for C", "for L"]) assert.ok(open.includes(text), `${text} is no longer open`);
  });

  test("a message without an account for another session is not taken", async () => {
    const w = world();
    const l = await listen(w, P);
    await inbox(w, "somebody else", "Other C");
    const id = await inbox(w, "mine", "Project P");
    assert.equal(await taken(l), id);
  });

  test("without --session: no account is taken, another account is not", async () => {
    const w = world();
    const l = await listen(w, ["--account", "P"]);
    await inbox(w, "for C", undefined, "C");
    const p = start(CLI, ["inbox", "no account", "--from", "phone"], envOf(w));
    assert.equal(await p.done, 0, p.err());
    assert.equal(await taken(l), JSON.parse(p.out()).id);
  });

  test("3000 open messages for another account: none is taken, the one without an account is", async () => {
    const w = world();
    const l = await listen(w, P);
    await inbox(w, "template", "Project P", "C");
    const line = JSON.parse(fs.readFileSync(w.store, "utf8").split("\n")[0] ?? "");
    const bulk = Array.from({ length: 3000 }, (_, i) => `${json({ ...line, id: `bulk-${i}` })}\n`).join("");
    fs.appendFileSync(w.store, bulk);
    const id = await inbox(w, "no account", "Project P");
    assert.equal(await taken(l), id);
  });

  test("without --account nothing changes: a message for account C is taken", async () => {
    const w = world();
    const l = await listen(w, ["--session", "Project P"]);
    const id = await inbox(w, "for C", "Project P", "C");
    assert.equal(await taken(l), id);
  });
});

// The listen command of the skill, as argument list.
function skillListenArgs(): string[] {
  const line = fs
    .readFileSync(SKILL, "utf8")
    .split(/\r?\n/)
    .find((l) => l.startsWith("node tools/channel/relay.ts listen"));
  assert.ok(line, "no listen command in SKILL.md");
  return (line.match(/"[^"]*"|\S+/g) ?? []).slice(2).map((a) => a.replace(/^"|"$/g, ""));
}

describe("#120 AC5: the skill passes the account and the phone sees it", () => {
  test("the skill's listen command has --account with the letter of its session name", () => {
    const args = skillListenArgs();
    const at = args.indexOf("--account");
    assert.ok(at > 0, "no --account in the listen command");
    const session = args[args.indexOf("--session") + 1] ?? "";
    assert.ok(session.endsWith(` ${args[at + 1]}`), "the account is not the one in the session name");
  });

  test("while that listener runs, /presence shows session, account and the account as listening", async () => {
    const w = world();
    const args = skillListenArgs();
    const r = await relay(w);
    const l = start(CLI, args, envOf(w));
    let answer: { sessions: unknown[]; accounts: Record<string, string> } = { sessions: [], accounts: {} };
    await until("the session is shown", async () => {
      assert.equal(l.child.exitCode, null, l.err());
      answer = JSON.parse((await req(r.port, "GET", "/presence", bearer(w))).text);
      return answer.sessions.length > 0;
    });
    assert.deepEqual(answer.sessions, [{ session: "Project C", account: "C", state: "listening" }]);
    assert.equal(answer.accounts.C, "listening");
  });

  const skill = () => fs.readFileSync(SKILL, "utf8").replace(/\s+/g, " ");

  test("the skill: never guess the account, ask when unclear, open tasks of another account are not reported", () => {
    const text = skill();
    assert.match(text, /never guess/i);
    assert.match(text, /unclear[^.]*\.?.{0,300}\bask\b|\bask\b.{0,300}unclear/i);
    assert.match(text, /list --open.{0,400}account/i);
    assert.doesNotMatch(text, /only when the owner wants account-only routing/i);
  });

  test("docs/channel-rules.md names --account and says to ask when the account is unclear", () => {
    const text = fs.readFileSync(RULES, "utf8").replace(/\s+/g, " ");
    assert.match(text, /--account/);
    assert.match(text, /account.{0,200}\bask\b|\bask\b.{0,200}account/i);
  });
});

describe("#120 second-PC document", () => {
  const doc = () => {
    assert.ok(fs.existsSync(SECOND_PC), "docs/channel-second-pc.md is missing");
    return fs.readFileSync(SECOND_PC, "utf8");
  };

  test("numbered steps with 'How to check', and everything the set-up needs", () => {
    const text = doc();
    assert.ok((text.match(/^(#+ )?\d+\. /gm) ?? []).length >= 5, "numbered steps");
    assert.ok((text.match(/How to check/gi) ?? []).length >= 5, "How to check per step");
    for (const re of [
      /--make-keys/,
      /autostart\.ts install/,
      /autostart\.ts status/,
      /tailscale serve|channel-tailscale\.md/,
      /check-tailscale\.ts/,
      /machine\.json/,
      /cop(y|ied).{0,200}channel folder|channel folder.{0,200}cop/is,
      /skill\/listen/,
      /\/listen/,
      /Add PC/i,
      /offline/i,
      /restart/i,
    ])
      assert.match(text, re);
  });

  test("placeholders only: no drive or user path, e-mail, tailnet name, address or name of this PC", () => {
    const text = doc();
    assert.doesNotMatch(text, /\b[A-Za-z]:\\(?!\\)/, "drive path");
    assert.doesNotMatch(text, /(\/Users\/|\/home\/|\\Users\\)[a-z0-9._-]+/i, "user folder");
    assert.doesNotMatch(text, /[a-z0-9._%+-]+@[a-z0-9-]+\.[a-z]{2,}/i, "e-mail");
    assert.doesNotMatch(text, /[a-z0-9-]+\.ts\.net/i, "tailnet name");
    for (const m of text.matchAll(/\b\d{1,3}(\.\d{1,3}){3}\b/g)) assert.equal(m[0], "127.0.0.1");
    for (const n of [os.userInfo().username, os.hostname()].filter((x) => x.length >= 4))
      assert.ok(!text.toLowerCase().includes(n.toLowerCase()), "a local name");
  });

  test("the Tailscale and autostart documents link to it; autostart lists HQ_RELAY_MACHINE", () => {
    for (const name of ["channel-tailscale.md", "channel-autostart.md"])
      assert.match(fs.readFileSync(path.join(REPO, "docs", name), "utf8"), /channel-second-pc\.md/, name);
    assert.match(fs.readFileSync(path.join(REPO, "docs", "channel-autostart.md"), "utf8"), /HQ_RELAY_MACHINE/);
  });
});
