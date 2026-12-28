// #132: tools/channel/autostart.ts (install / uninstall / status) against a fake scheduler.
// Never registers a real task, never runs the real schtasks or conhost: every CLI call sets
// HQ_SCHTASKS_BIN to tests/tools/fixtures/fake-schtasks.ts. Flows that need Windows are skipped elsewhere.
// Run: node --test tests/tools/channel-autostart.test.ts
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";
import { isolateChannelHome } from "./helpers/temp-home.ts";
import { REPO } from "./helpers/temp-root.ts";

const AUTOSTART = path.join(REPO, "tools", "channel", "autostart.ts");
const SUPERVISOR = path.join(REPO, "tools", "channel", "relay-supervisor.ts");
const FAKE = path.join(REPO, "tests", "tools", "fixtures", "fake-schtasks.ts");
const DOC = path.join(REPO, "docs", "channel-autostart.md");
const TASK = "Headquarters channel relay";
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "hq-auto-")));
isolateChannelHome(root);
after(() => fs.rmSync(root, { recursive: true, force: true }));
const win = {
  skip: process.platform === "win32" ? false : "needs Windows (conhost.exe, schtasks flow); CI runs it on windows-2025",
};

// Interface the developer must match (see the "Tests:" comment on #132).
interface Deps {
  platform: string;
  env: NodeJS.ProcessEnv;
  homedir: () => string;
  repoRoot: string;
  out: (s: string) => void;
  err: (s: string) => void;
}
const modUrl = pathToFileURL(AUTOSTART).href;
const loadRun = async (): Promise<(argv: string[], deps?: Partial<Deps>) => Promise<number>> =>
  (await import(modUrl)).runAutostart;

let seq = 0;
function world() {
  const dir = path.join(root, `w${++seq}`);
  const home = path.join(dir, "home");
  const channel = path.join(home, ".headquarters", "channel");
  fs.mkdirSync(channel, { recursive: true });
  const keys = {
    readKey: crypto.randomBytes(24).toString("base64url"),
    writeCode: crypto.randomBytes(24).toString("base64url"),
  };
  const keysFile = path.join(channel, "relay-keys.json");
  fs.writeFileSync(keysFile, JSON.stringify(keys));
  const store = path.join(channel, "store.jsonl");
  fs.writeFileSync(store, "");
  const logFile = path.join(channel, "relay.log");
  fs.writeFileSync(logFile, "old log line\n");
  const stateFile = path.join(dir, "state.json");
  return { dir, home, channel, keys, keysFile, store, logFile, stateFile };
}
type World = ReturnType<typeof world>;

const freePort = (): Promise<number> =>
  new Promise((res, rej) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => res(p));
    });
    s.on("error", rej);
  });
// The stub runs in a child process: cli() blocks this process's event loop (spawnSync).
async function stub(status: number): Promise<{ port: number; close(): void }> {
  const code = `const s=require("node:http").createServer((_q,r)=>r.writeHead(${status}).end());s.listen(0,"127.0.0.1",()=>console.log(s.address().port));`;
  const child = spawn(process.execPath, ["-e", code], { stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
  const port = await new Promise<number>((res, rej) => {
    child.once("error", rej);
    child.stdout.once("data", (d: Buffer) => res(Number(String(d).trim())));
  });
  return { port, close: () => void child.kill() };
}

function cli(w: World, args: string[], extra: NodeJS.ProcessEnv = {}) {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    USERPROFILE: w.home,
    HOME: w.home,
    HQ_SCHTASKS_BIN: FAKE,
    FAKE_SCHTASKS_STATE: w.stateFile,
    ...extra,
  };
  for (const k of [
    "HQ_RELAY_HOST",
    "HQ_RELAY_KEYS",
    "HQ_RELAY_MACHINE",
    "HQ_RELAY_APP",
    "HQ_RELAY_LOCKOUT_SECONDS",
    "HQ_CHANNEL_STORE",
  ]) {
    if (!(k in extra)) delete env[k];
  }
  const r = spawnSync(process.execPath, [AUTOSTART, ...args], {
    encoding: "utf8",
    env,
    timeout: 60_000,
    windowsHide: true,
  });
  return { code: r.status, out: r.stdout ?? "", err: r.stderr ?? "" };
}
interface FakeState {
  tasks: Record<string, { xml: string }>;
  calls: string[][];
  replaced: string[];
}
const state = (w: World): FakeState =>
  fs.existsSync(w.stateFile)
    ? JSON.parse(fs.readFileSync(w.stateFile, "utf8"))
    : { tasks: {}, calls: [], replaced: [] };
const verbs = (w: World): string[] => state(w).calls.map((c) => (c[0] ?? "").toLowerCase());
const seed = (w: World): void =>
  fs.writeFileSync(w.stateFile, JSON.stringify({ tasks: { [TASK]: { xml: "" } }, calls: [], replaced: [] }));
const noTrace = (t: string): void => assert.doesNotMatch(t, /\n\s+at \S+ \(|node:internal|TypeError|ReferenceError/);

test(
  "AC1: install registers exactly one logon task for the current user, restart on failure, no elevation, headless, exit 0",
  win,
  async () => {
    const w = world();
    const port = await freePort();
    const r = cli(w, ["install"], { HQ_RELAY_PORT: String(port) });
    assert.equal(r.code, 0, r.out + r.err);
    const s = state(w);
    assert.deepEqual(Object.keys(s.tasks), [TASK]);
    const create = s.calls.filter((c) => c[0]?.toLowerCase() === "/create");
    assert.equal(create.length, 1);
    assert.ok(create[0]?.map((x) => x.toLowerCase()).includes("/f"), "/Create without /F");
    const xml = s.tasks[TASK]?.xml ?? "";
    assert.equal((xml.match(/<LogonTrigger>/g) ?? []).length, 1);
    const user = /<LogonTrigger>[\s\S]*?<UserId>([^<]*)<\/UserId>/.exec(xml)?.[1] ?? "";
    assert.ok(user.endsWith(os.userInfo().username), `trigger user ${user}`);
    assert.match(xml, /<LogonType>InteractiveToken<\/LogonType>/);
    assert.match(xml, /<RunLevel>LeastPrivilege<\/RunLevel>/);
    assert.doesNotMatch(xml, /HighestAvailable/);
    assert.match(xml, /<RestartOnFailure>[\s\S]*<Interval>PT1M<\/Interval>[\s\S]*<Count>3<\/Count>/);
    assert.match(xml, /<DisallowStartIfOnBatteries>false</);
    assert.match(xml, /<StopIfGoingOnBatteries>false</);
    assert.match(xml, /<ExecutionTimeLimit>PT0S</);
    assert.match(xml, /<Command>[^<]*conhost\.exe<\/Command>/i);
    const args = /<Arguments>([^<]*)<\/Arguments>/.exec(xml)?.[1] ?? "";
    assert.ok(args.startsWith("--headless"), args);
    assert.ok(args.includes(process.execPath.replace(/&/g, "&amp;")), "node path missing");
    assert.ok(args.includes(path.join("tools", "channel", "relay-supervisor.ts")));
    assert.match(
      xml,
      new RegExp(`<WorkingDirectory>${REPO.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")}</WorkingDirectory>`, "i"),
    );
    assert.match(r.out, /relay started/i);
    assert.ok(verbs(w).includes("/run"), "relay not started right after install");
  },
);

test(
  "install keeps keys and settings out of the task definition; autostart.json holds only the HQ_* names that were set",
  win,
  async () => {
    const w = world();
    const port = await freePort();
    const r = cli(w, ["install"], { HQ_RELAY_PORT: String(port), HQ_CHANNEL_STORE: w.store });
    assert.equal(r.code, 0, r.out + r.err);
    const xml = state(w).tasks[TASK]?.xml ?? "";
    assert.doesNotMatch(xml, /HQ_/);
    for (const secret of [w.keys.readKey, w.keys.writeCode, String(port)]) {
      assert.ok(!xml.includes(secret), "secret or setting in the XML");
      assert.ok(!r.out.includes(secret) && !r.err.includes(secret), "secret in the output");
    }
    const cfg = JSON.parse(fs.readFileSync(path.join(w.channel, "autostart.json"), "utf8"));
    assert.deepEqual(cfg, { version: 1, env: { HQ_RELAY_PORT: String(port), HQ_CHANNEL_STORE: w.store } });
    assert.ok(!fs.readFileSync(path.join(w.channel, "autostart.json"), "utf8").includes(w.keys.readKey));
    assert.equal(fs.readFileSync(w.keysFile, "utf8"), JSON.stringify(w.keys), "keys file changed");
    assert.deepEqual(
      fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith("hq-task")),
      [],
      "task XML temp file left behind",
    );
  },
);

test("AC2: keys file missing: exit 1, names --make-keys, no task created", win, async () => {
  const w = world();
  fs.rmSync(w.keysFile);
  const r = cli(w, ["install"], { HQ_RELAY_PORT: String(await freePort()) });
  assert.equal(r.code, 1);
  assert.match(r.out + r.err, /--make-keys/);
  assert.ok(!verbs(w).includes("/create"));
  noTrace(r.out + r.err);
});

test(
  "install with an invalid keys file or invalid HQ_* setting: exit 1, nothing registered, no key text printed",
  win,
  async () => {
    const w = world();
    fs.writeFileSync(w.keysFile, `{"readKey":"${w.keys.readKey}"`); // broken JSON that holds a secret
    const a = cli(w, ["install"], { HQ_RELAY_PORT: String(await freePort()) });
    assert.equal(a.code, 1);
    assert.ok(!(a.out + a.err).includes(w.keys.readKey));
    fs.writeFileSync(w.keysFile, JSON.stringify(w.keys));
    const b = cli(w, ["install"], { HQ_RELAY_PORT: "not-a-port" });
    assert.equal(b.code, 1);
    assert.match(b.out + b.err, /HQ_RELAY_PORT/);
    const c = cli(w, ["install"], { HQ_RELAY_HOST: ["192", "0", "2", "1"].join(".") });
    assert.equal(c.code, 1);
    assert.match(c.out + c.err, /HQ_RELAY_HOST/);
    assert.ok(!verbs(w).includes("/create"));
  },
);

test("AC3: a second install replaces the task: /Create /F both times, one task, exit 0", win, async () => {
  const w = world();
  const port = String(await freePort());
  assert.equal(cli(w, ["install"], { HQ_RELAY_PORT: port }).code, 0);
  const second = cli(w, ["install"], { HQ_RELAY_PORT: port });
  assert.equal(second.code, 0, second.out + second.err);
  const s = state(w);
  assert.equal(Object.keys(s.tasks).length, 1);
  assert.equal(s.calls.filter((c) => c[0]?.toLowerCase() === "/create").length, 2);
  assert.deepEqual(s.replaced, [TASK]);
});

test("AC4: relay already answering: task registered, no /Run, says so", win, async () => {
  const w = world();
  const s = await stub(401);
  try {
    const r = cli(w, ["install"], { HQ_RELAY_PORT: String(s.port) });
    assert.equal(r.code, 0, r.out + r.err);
    assert.match(r.out, /already answers/i);
    assert.deepEqual(Object.keys(state(w).tasks), [TASK]);
    assert.ok(!verbs(w).includes("/run"));
  } finally {
    s.close();
  }
});

test(
  "install refuses when another program (not the relay) uses the port: exit 1, nothing registered",
  win,
  async () => {
    const w = world();
    const s = await stub(200);
    try {
      const r = cli(w, ["install"], { HQ_RELAY_PORT: String(s.port) });
      assert.equal(r.code, 1);
      assert.match(r.out + r.err, /another program/i);
      assert.ok(!verbs(w).includes("/create"));
    } finally {
      s.close();
    }
  },
);

test("install: /Create failing reports it and exits 1; nothing is started", win, async () => {
  const w = world();
  const r = cli(w, ["install"], { HQ_RELAY_PORT: String(await freePort()), FAKE_SCHTASKS_FAIL_CREATE: "5" });
  assert.equal(r.code, 1);
  assert.match(r.out + r.err, /5/);
  assert.ok(!verbs(w).includes("/run"));
  noTrace(r.out + r.err);
});

test(
  "AC5: uninstall with a task removes it, leaves keys, store and log, asks the supervisor to stop, exit 0",
  win,
  async () => {
    const w = world();
    seed(w);
    const r = cli(w, ["uninstall"], { HQ_RELAY_PORT: String(await freePort()) });
    assert.equal(r.code, 0, r.out + r.err);
    assert.ok(verbs(w).includes("/delete"));
    assert.deepEqual(Object.keys(state(w).tasks), []);
    assert.ok(fs.existsSync(w.keysFile) && fs.existsSync(w.store) && fs.existsSync(w.logFile));
    assert.equal(fs.readFileSync(w.logFile, "utf8"), "old log line\n");
    assert.ok(fs.existsSync(path.join(w.channel, "relay-supervisor.stop")), "stop file not created");
  },
);

test("AC5: uninstall without a task says not installed, exit 0, deletes nothing", win, async () => {
  const w = world();
  const r = cli(w, ["uninstall"], { HQ_RELAY_PORT: String(await freePort()) });
  assert.equal(r.code, 0);
  assert.match(r.out, /not installed/i);
  assert.ok(!verbs(w).includes("/delete"));
  assert.ok(fs.existsSync(w.keysFile) && fs.existsSync(w.store) && fs.existsSync(w.logFile));
});

test(
  "AC6: status with task and running relay: two yes lines, the log path, exit 0, read-only calls only",
  win,
  async () => {
    const w = world();
    seed(w);
    fs.writeFileSync(w.logFile, "SECRETLOGCONTENT\n");
    const s = await stub(401);
    try {
      const r = cli(w, ["status"], { HQ_RELAY_PORT: String(s.port), FAKE_SCHTASKS_READONLY: "1" });
      assert.equal(r.code, 0, r.out + r.err);
      assert.match(r.out, /^task registered: yes$/m);
      assert.match(r.out, new RegExp(`^relay running: yes \\(port ${s.port}\\)$`, "m"));
      assert.ok(r.out.includes(w.logFile), "log path missing");
      assert.ok(!r.out.includes("SECRETLOGCONTENT"), "log content printed");
      assert.ok(verbs(w).length > 0 && verbs(w).every((v) => v === "/query"));
    } finally {
      s.close();
    }
  },
);

test("AC6: status with no task or no relay: no on the matching line, exit 1", win, async () => {
  const noTask = world();
  const s = await stub(401);
  try {
    const a = cli(noTask, ["status"], { HQ_RELAY_PORT: String(s.port), FAKE_SCHTASKS_READONLY: "1" });
    assert.equal(a.code, 1);
    assert.match(a.out, /^task registered: no$/m);
    assert.match(a.out, /^relay running: yes/m);
  } finally {
    s.close();
  }
  const noRelay = world();
  seed(noRelay);
  const b = cli(noRelay, ["status"], { HQ_RELAY_PORT: String(await freePort()), FAKE_SCHTASKS_READONLY: "1" });
  assert.equal(b.code, 1);
  assert.match(b.out, /^task registered: yes$/m);
  assert.match(b.out, /^relay running: no/m);
  const neither = world();
  const c = cli(neither, ["status"], { HQ_RELAY_PORT: String(await freePort()), FAKE_SCHTASKS_READONLY: "1" });
  assert.equal(c.code, 1);
  assert.match(c.out, /^task registered: no$/m);
  assert.match(c.out, /^relay running: no/m);
});

test("AC9: schtasks not found: exit 1, clear message, no stack trace, nothing registered", win, async () => {
  const w = world();
  const r = cli(w, ["install"], {
    HQ_RELAY_PORT: String(await freePort()),
    HQ_SCHTASKS_BIN: path.join(w.dir, "missing-schtasks"),
  });
  assert.equal(r.code, 1);
  assert.match(r.out + r.err, /schtasks not found/i);
  noTrace(r.out + r.err);
  assert.ok(!fs.existsSync(w.stateFile));
});

test("AC9: not Windows: exit 1 'Windows only', no stack trace, no scheduler call", async () => {
  const run = await loadRun();
  const w = world();
  const out: string[] = [];
  const code = await run(["install"], {
    platform: "linux",
    env: { ...process.env, HQ_SCHTASKS_BIN: FAKE, FAKE_SCHTASKS_STATE: w.stateFile },
    homedir: () => w.home,
    repoRoot: REPO,
    out: (s) => out.push(s),
    err: (s) => out.push(s),
  });
  assert.equal(code, 1);
  assert.match(out.join(""), /Windows only/i);
  noTrace(out.join(""));
  assert.ok(!fs.existsSync(w.stateFile));
});

test("install: repository path that cannot be resolved or holds '%': exit 1, nothing registered", async () => {
  const run = await loadRun();
  for (const name of ["empty", "%PATH%"]) {
    const w = world();
    const repo = path.join(w.dir, name);
    fs.mkdirSync(path.join(repo, "tools", "channel"), { recursive: true });
    if (name !== "empty") {
      fs.writeFileSync(path.join(repo, "tools", "channel", "relay-server.ts"), "");
      fs.writeFileSync(path.join(repo, "tools", "channel", "relay-supervisor.ts"), "");
    }
    const out: string[] = [];
    const code = await run(["install"], {
      platform: "win32",
      env: { ...process.env, HQ_SCHTASKS_BIN: FAKE, FAKE_SCHTASKS_STATE: w.stateFile },
      homedir: () => w.home,
      repoRoot: repo,
      out: (s) => out.push(s),
      err: (s) => out.push(s),
    });
    assert.equal(code, 1, name);
    if (name === "empty") assert.match(out.join(""), /repository path cannot be resolved/i);
    assert.ok(!fs.existsSync(w.stateFile) || !verbsOf(w).includes("/create"), name);
  }
});
const verbsOf = (w: World): string[] => verbs(w);

test("--help lists the three commands and exits 0; unknown or missing command: usage on stderr, exit 1", async () => {
  const run = await loadRun();
  const go = async (argv: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await run(argv, {
      platform: "linux",
      env: {},
      homedir: () => root,
      repoRoot: REPO,
      out: (s) => out.push(s),
      err: (s) => err.push(s),
    });
    return { code, out: out.join(""), err: err.join("") };
  };
  const h = await go(["--help"]);
  assert.equal(h.code, 0);
  for (const c of ["install", "uninstall", "status"]) assert.match(h.out, new RegExp(c));
  for (const argv of [[], ["frobnicate"]]) {
    const r = await go(argv);
    assert.equal(r.code, 1);
    assert.match(r.err, /install/);
    noTrace(r.err);
  }
});

test("the scheduler binary comes from HQ_SCHTASKS_BIN (default schtasks); tests never use the real one", () => {
  const src = fs.readFileSync(AUTOSTART, "utf8");
  assert.match(src, /HQ_SCHTASKS_BIN/);
  assert.match(src, /schtasks/);
  assert.ok(fs.existsSync(SUPERVISOR));
  // every CLI call in this file goes through cli(), which pins HQ_SCHTASKS_BIN to the fake
  assert.ok(/HQ_SCHTASKS_BIN: FAKE,/.test(fs.readFileSync(import.meta.filename, "utf8")));
});

test("AC10: no local path, user, machine, tailnet name or address in the doc, scripts and tests", () => {
  const files = [
    DOC,
    AUTOSTART,
    SUPERVISOR,
    import.meta.filename,
    path.join(REPO, "tests", "tools", "channel-relay-supervisor.test.ts"),
    FAKE,
    path.join(REPO, "tests", "tools", "fixtures", "fake-relay.ts"),
  ];
  const drive = /\b[A-Za-z]:\\(?!\\)/;
  const users = /(^|[^\w])(\/Users\/|\/home\/)[a-z0-9._-]+/i;
  const ts = /\.ts\.net/i;
  const ip = /\b(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\b/g;
  const names = [os.userInfo().username, os.hostname()].filter((n) => n.length >= 4);
  for (const f of files) {
    assert.ok(fs.existsSync(f), `${f} missing`);
    const text = fs.readFileSync(f, "utf8");
    assert.doesNotMatch(text, drive, `${f}: drive path`);
    assert.doesNotMatch(text, users, `${f}: home path`);
    assert.doesNotMatch(text, ts, `${f}: tailnet name`);
    for (const m of text.matchAll(ip)) assert.equal(m[0], "127.0.0.1", `${f}: address ${m[0]}`);
    for (const n of names)
      assert.ok(!new RegExp(`\\b${n.replace(/[^\w]/g, "\\$&")}\\b`, "i").test(text), `${f}: local name`);
  }
});

test("AC11: the doc has numbered steps with 'How to check', second-PC and after-changes notes, and is linked", () => {
  assert.ok(fs.existsSync(DOC), "docs/channel-autostart.md missing");
  const doc = fs.readFileSync(DOC, "utf8");
  assert.match(doc, /Start automatically/);
  assert.ok((doc.match(/^\d+\. /gm) ?? []).length >= 5, "numbered steps");
  assert.ok((doc.match(/How to check/gi) ?? []).length >= 5, "How to check per step");
  for (const need of [
    /--make-keys/,
    /autostart\.ts install/,
    /autostart\.ts status/,
    /autostart\.ts uninstall/,
    /curl\.exe -s -o NUL -w "%\{http_code\}" http:\/\/127\.0\.0\.1:<port>\/messages/,
    /401/,
    /check-tailscale\.ts/,
    /relay\.log/,
    /1 MiB/,
    /logged on|log on|logon/i,
    /second PC/i,
    /install.{0,40}again/i,
    /moving|moved/i,
    /tailscale serve --bg/,
  ]) {
    assert.match(doc, need);
  }
  const ts = fs.readFileSync(path.join(REPO, "docs", "channel-tailscale.md"), "utf8");
  assert.match(ts, /channel-autostart\.md/);
});

test("AC12: no new dependency", () => {
  const git = spawnSync("git", ["show", "origin/develop:package.json"], { cwd: REPO, encoding: "utf8" });
  if (git.status !== 0) return; // develop not available in this checkout (shallow clone)
  const base = JSON.parse(git.stdout);
  const now = JSON.parse(fs.readFileSync(path.join(REPO, "package.json"), "utf8"));
  assert.deepEqual(now.dependencies ?? {}, base.dependencies ?? {});
  assert.deepEqual(now.devDependencies ?? {}, base.devDependencies ?? {});
});
// ---- #120: the machine file and autostart ----
const MACHINE_ID = "3f0c9a52-6c1e-4b7a-9d2f-0a1b2c3d4e5f";
const settingsOf = (w: World): string => path.join(w.channel, "autostart.json");

test("#120: install saves HQ_RELAY_MACHINE with the other settings", win, async () => {
  const w = world();
  const port = String(await freePort());
  const machine = path.join(w.dir, "my-machine.json");
  fs.writeFileSync(machine, JSON.stringify({ id: MACHINE_ID, label: "Desk" }));
  const r = cli(w, ["install"], { HQ_RELAY_PORT: port, HQ_RELAY_MACHINE: machine });
  assert.equal(r.code, 0, r.out + r.err);
  const cfg = JSON.parse(fs.readFileSync(settingsOf(w), "utf8"));
  assert.deepEqual(cfg, { version: 1, env: { HQ_RELAY_PORT: port, HQ_RELAY_MACHINE: machine } });
});

test("#117: install saves HQ_RELAY_APP with the other settings", win, async () => {
  const w = world();
  const port = String(await freePort());
  const app = path.join(w.dir, "my-app");
  const r = cli(w, ["install"], { HQ_RELAY_PORT: port, HQ_RELAY_APP: app });
  assert.equal(r.code, 0, r.out + r.err);
  const cfg = JSON.parse(fs.readFileSync(settingsOf(w), "utf8"));
  assert.deepEqual(cfg, { version: 1, env: { HQ_RELAY_PORT: port, HQ_RELAY_APP: app } });
});

test("#120: install without a machine file works and does not create one", win, async () => {
  const w = world();
  const r = cli(w, ["install"], { HQ_RELAY_PORT: String(await freePort()) });
  assert.equal(r.code, 0, r.out + r.err);
  assert.ok(!fs.existsSync(path.join(w.channel, "machine.json")));
});

test("#120: install refuses a damaged or empty-named machine file before changing anything", win, async () => {
  for (const where of ["default", "setting", "empty setting"]) {
    const w = world();
    const file = where === "setting" ? path.join(w.dir, "my-machine.json") : path.join(w.channel, "machine.json");
    fs.writeFileSync(file, "CONTENTMARK damaged");
    const extra: NodeJS.ProcessEnv = { HQ_RELAY_PORT: String(await freePort()) };
    if (where === "setting") extra.HQ_RELAY_MACHINE = file;
    if (where === "empty setting") extra.HQ_RELAY_MACHINE = "";
    const r = cli(w, ["install"], extra);
    const text = r.out + r.err;
    assert.equal(r.code, 1, `${where}: ${text}`);
    assert.match(text, where === "empty setting" ? /HQ_RELAY_MACHINE/ : /machine file is invalid/i, where);
    assert.ok(!text.includes("CONTENTMARK") && !text.includes(w.dir), `${where}: content or path printed`);
    noTrace(text);
    assert.deepEqual(state(w).tasks, {}, `${where}: a task was registered`);
    assert.ok(!fs.existsSync(settingsOf(w)), `${where}: autostart.json written`);
    assert.equal(fs.readFileSync(file, "utf8"), "CONTENTMARK damaged");
  }
});
