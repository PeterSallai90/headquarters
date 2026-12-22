// #132: tools/channel/relay-supervisor.ts (restarts, log, stop file) and the relay's IPC exit.
// Real relay only inside a temp home on 127.0.0.1 and a free port; fake relay for crash handling.
// Run: node --test tests/tools/channel-relay-supervisor.test.ts
import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";
import { isolateChannelHome } from "./helpers/temp-home.ts";
import { REPO } from "./helpers/temp-root.ts";

const SUP = path.join(REPO, "tools", "channel", "relay-supervisor.ts");
const RELAY = path.join(REPO, "tools", "channel", "relay-server.ts");
const FAKE_RELAY = path.join(REPO, "tests", "tools", "fixtures", "fake-relay.ts");
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "hq-sup-")));
isolateChannelHome(root);
after(() => fs.rmSync(root, { recursive: true, force: true }));

// Interfaces the developer must match (see the "Tests:" comment on #132).
interface Log {
  write(text: string): void;
}
interface SuperviseOpts {
  relayScript: string;
  channelDir: string;
  env?: NodeJS.ProcessEnv;
  log: Log;
  sleep?: (ms: number) => Promise<void>; // used only for restart delays
  now?: () => number;
  stopPollMs?: number; // real-timer poll of the stop file (default 1000)
}
const modUrl = pathToFileURL(SUP).href;
const load = async (): Promise<{
  supervise(o: SuperviseOpts): Promise<number>;
  createLog(file: string, maxBytes: number): Log;
}> => import(modUrl);

let seq = 0;
const tmp = (name: string): string => {
  const d = path.join(root, `${name}-${++seq}`);
  fs.mkdirSync(d, { recursive: true });
  return d;
};
const sleepReal = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function until(fn: () => boolean | Promise<boolean>, what: string, ms = 20000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await sleepReal(50);
  }
  assert.fail(`timeout waiting for ${what}`);
}
const freePort = (): Promise<number> =>
  new Promise((res, rej) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => res(p));
    });
    s.on("error", rej);
  });
function request(port: number, method: string, urlPath: string, headers: Record<string, string> = {}, body?: string) {
  return new Promise<{ status: number; text: string }>((res, rej) => {
    const r = http.request({ host: "127.0.0.1", port, method, path: urlPath, headers }, (m) => {
      let t = "";
      m.on("data", (c) => {
        t += c;
      });
      m.on("end", () => res({ status: m.statusCode ?? 0, text: t }));
    });
    r.on("error", rej);
    r.end(body);
  });
}
const answers401 = (port: number): Promise<boolean> =>
  request(port, "GET", "/messages").then(
    (r) => r.status === 401,
    () => false,
  );
const lines = (file: string): string[] =>
  fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
const exited = (c: ChildProcess): Promise<number | null> =>
  new Promise((r) => (c.exitCode !== null ? r(c.exitCode) : c.once("exit", (code) => r(code))));
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

function world() {
  const dir = tmp("w");
  const home = path.join(dir, "home");
  const channel = path.join(home, ".headquarters", "channel");
  fs.mkdirSync(channel, { recursive: true });
  const keys = {
    readKey: crypto.randomBytes(24).toString("base64url"),
    writeCode: crypto.randomBytes(24).toString("base64url"),
  };
  fs.writeFileSync(path.join(channel, "relay-keys.json"), JSON.stringify(keys));
  const env: NodeJS.ProcessEnv = { ...process.env, USERPROFILE: home, HOME: home };
  for (const k of Object.keys(env)) if (k.startsWith("HQ_")) delete env[k];
  return { dir, home, channel, keys, env, log: path.join(channel, "relay.log") };
}

test("log rotation: past the cap relay.log is renamed to relay.log.1 and the total stays below twice the cap", async () => {
  const { createLog } = await load();
  const dir = tmp("rot");
  const file = path.join(dir, "relay.log");
  const log = createLog(file, 1000);
  for (let i = 0; i < 60; i++) {
    log.write(`line ${i} ${"x".repeat(80)}`);
    assert.ok(fs.statSync(file).size <= 1000, "relay.log passed the cap");
  }
  assert.ok(fs.existsSync(`${file}.1`), "relay.log.1 missing");
  const total = fs.statSync(file).size + fs.statSync(`${file}.1`).size;
  assert.ok(total < 2000, `total ${total} not below twice the cap`);
  assert.match(fs.readFileSync(file, "utf8"), /^\d{4}-\d\d-\d\dT/, "lines start with an ISO time");
  assert.deepEqual(fs.readdirSync(dir).sort(), ["relay.log", "relay.log.1"], "only one old file is kept");
});

test("crash handling: restarts after 1, 2, 4, 8 s, then gives up at the fifth start within 60 s and logs it", async () => {
  const { supervise, createLog } = await load();
  const dir = tmp("crash");
  const count = path.join(dir, "count");
  const logFile = path.join(dir, "relay.log");
  let t = 1_000_000;
  const delays: number[] = [];
  const code = await supervise({
    relayScript: FAKE_RELAY,
    channelDir: dir,
    env: { ...process.env, FAKE_RELAY_COUNT: count },
    log: createLog(logFile, 1 << 20),
    sleep: async (ms) => {
      delays.push(ms);
      t += ms;
    },
    now: () => t,
    stopPollMs: 50,
  });
  assert.equal(code, 1);
  assert.deepEqual(delays, [1000, 2000, 4000, 8000]);
  assert.equal(lines(count).length, 5, "a sixth start happened or fewer than five");
  const log = fs.readFileSync(logFile, "utf8");
  assert.match(log, /giving up: relay exited 5 times within 60 s/);
  assert.match(log, /relay start/);
  assert.match(log, /relay exit code=1/);
});

test("crash handling: the delay resets to 1 s after a run of 60 s or more", async () => {
  const { supervise, createLog } = await load();
  const dir = tmp("reset");
  const count = path.join(dir, "count");
  let t = 0;
  const delays: number[] = [];
  const done = supervise({
    relayScript: FAKE_RELAY,
    channelDir: dir,
    env: { ...process.env, FAKE_RELAY_COUNT: count, FAKE_RELAY_FAIL_RUNS: "7" },
    log: createLog(path.join(dir, "relay.log"), 1 << 20),
    sleep: async (ms) => {
      delays.push(ms);
    },
    now: () => {
      t += 61_000; // every run looks longer than a minute
      return t;
    },
    stopPollMs: 50,
  });
  await until(() => lines(count).length >= 8, "the eighth (stable) start");
  fs.writeFileSync(path.join(dir, "relay-supervisor.stop"), "");
  assert.equal(await done, 0);
  assert.deepEqual(delays.slice(0, 7), [1000, 1000, 1000, 1000, 1000, 1000, 1000]);
});

test("a stop file ends the running child, removes the stop and pid files, logs it and exits 0", async () => {
  const { supervise, createLog } = await load();
  const dir = tmp("stop");
  const count = path.join(dir, "count");
  const pidFile = path.join(dir, "child.pid");
  const logFile = path.join(dir, "relay.log");
  const done = supervise({
    relayScript: FAKE_RELAY,
    channelDir: dir,
    env: { ...process.env, FAKE_RELAY_COUNT: count, FAKE_RELAY_PID: pidFile, FAKE_RELAY_FAIL_RUNS: "0" },
    log: createLog(logFile, 1 << 20),
    stopPollMs: 50,
  });
  await until(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, "utf8") !== "", "child start");
  const childPid = Number(fs.readFileSync(pidFile, "utf8"));
  await until(() => fs.existsSync(path.join(dir, "relay-supervisor.pid")), "supervisor pid file");
  assert.equal(typeof JSON.parse(fs.readFileSync(path.join(dir, "relay-supervisor.pid"), "utf8")).pid, "number");
  fs.writeFileSync(path.join(dir, "relay-supervisor.stop"), "");
  assert.equal(await done, 0);
  await until(() => !alive(childPid), "child to be gone");
  assert.ok(!fs.existsSync(path.join(dir, "relay-supervisor.stop")));
  assert.ok(!fs.existsSync(path.join(dir, "relay-supervisor.pid")));
  assert.match(fs.readFileSync(logFile, "utf8"), /stopped by uninstall/);
  assert.equal(lines(count).length, 1, "no restart after a stop request");
});

test("forwarded relay stderr lines are prefixed, cut at 300 characters and free of control characters", async () => {
  const { supervise, createLog } = await load();
  const dir = tmp("fwd");
  const logFile = path.join(dir, "relay.log");
  let t = 0;
  await supervise({
    relayScript: FAKE_RELAY,
    channelDir: dir,
    env: { ...process.env, FAKE_RELAY_STDERR: `\u001b[31mGET /messages 401 ${"y".repeat(1000)}` },
    log: createLog(logFile, 1 << 20),
    sleep: async (ms) => {
      t += ms;
    },
    now: () => t,
    stopPollMs: 50,
  });
  const log = fs.readFileSync(logFile, "utf8");
  assert.ok(!log.includes("\u001b"), "control character in the log");
  const fwd = lines(logFile).filter((l) => l.includes("relay: "));
  assert.ok(fwd.length >= 1);
  for (const l of fwd) assert.ok(l.slice(l.indexOf("relay: ") + 7).length <= 300, "line not cut");
});

test("supervisor main: real relay from autostart.json settings; the log holds no keys, write code, message text or setting values", async () => {
  const w = world();
  const port = await freePort();
  fs.writeFileSync(
    path.join(w.channel, "autostart.json"),
    JSON.stringify({ version: 1, env: { HQ_RELAY_PORT: String(port), HQ_RELAY_LOCKOUT_SECONDS: "4321" } }),
  );
  const sup = spawn(process.execPath, [SUP], { env: w.env, stdio: "ignore", windowsHide: true });
  try {
    await until(() => answers401(port), "relay answering 401 on the port");
    const body = `MSGBODY-${crypto.randomBytes(6).toString("hex")}`;
    const posted = await request(
      port,
      "POST",
      "/message",
      {
        authorization: `Bearer ${w.keys.readKey}`,
        "x-write-code": w.keys.writeCode,
        "content-type": "application/json",
      },
      JSON.stringify({ text: body }),
    );
    assert.ok(posted.status < 300, `post failed: ${posted.status}`);
    const pidFile = path.join(w.channel, "relay-supervisor.pid");
    await until(() => fs.existsSync(pidFile), "pid file");
    assert.equal(JSON.parse(fs.readFileSync(pidFile, "utf8")).pid, sup.pid);
    fs.writeFileSync(path.join(w.channel, "relay-supervisor.stop"), "");
    assert.equal(await exited(sup), 0);
    const log = fs.readFileSync(w.log, "utf8");
    for (const secret of [w.keys.readKey, w.keys.writeCode, body, "4321"])
      assert.ok(!log.includes(secret), "secret in the log");
    assert.match(log, /supervisor start/);
    assert.match(log, /relay start pid=/);
    assert.match(log, /HQ_RELAY_PORT/);
    assert.match(log, /stopped by uninstall/);
    assert.ok(!fs.existsSync(pidFile));
    await until(async () => !(await answers401(port)), "relay to be gone");
  } finally {
    sup.kill();
  }
});

test("supervisor main: a relay that already answers on the port is not started twice (log, exit 0)", async () => {
  const w = world();
  const port = await freePort();
  const stub = http.createServer((_q, r) => r.writeHead(401).end());
  await new Promise<void>((r) => stub.listen(port, "127.0.0.1", r));
  try {
    fs.writeFileSync(
      path.join(w.channel, "autostart.json"),
      JSON.stringify({ version: 1, env: { HQ_RELAY_PORT: String(port) } }),
    );
    const sup = spawn(process.execPath, [SUP], { env: w.env, stdio: "ignore", windowsHide: true });
    assert.equal(await exited(sup), 0);
    const log = fs.readFileSync(w.log, "utf8");
    assert.match(log, /already/i);
    assert.doesNotMatch(log, /relay start/);
  } finally {
    stub.close();
  }
});

test("relay-server exits (code 0) when the IPC channel of its parent closes", async () => {
  const w = world();
  const port = await freePort();
  const child = spawn(process.execPath, [RELAY], {
    env: { ...w.env, HQ_RELAY_PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe", "ipc"],
    windowsHide: true,
  });
  try {
    await until(() => answers401(port), "relay answering");
    child.disconnect();
    const code = await Promise.race([exited(child), sleepReal(10_000).then(() => "still running after 10 s")]);
    assert.equal(code, 0);
  } finally {
    child.kill();
  }
});
// ---- #120: the machine file under the supervisor ----
test("#120: supervisor main passes the saved HQ_RELAY_MACHINE to the real relay", async () => {
  const w = world();
  const port = await freePort();
  const machine = { id: "3f0c9a52-6c1e-4b7a-9d2f-0a1b2c3d4e5f", label: "Desk" };
  const file = path.join(w.dir, "my-machine.json");
  fs.writeFileSync(file, JSON.stringify(machine));
  fs.writeFileSync(
    path.join(w.channel, "autostart.json"),
    JSON.stringify({ version: 1, env: { HQ_RELAY_PORT: String(port), HQ_RELAY_MACHINE: file } }),
  );
  const sup = spawn(process.execPath, [SUP], { env: w.env, stdio: "ignore", windowsHide: true });
  try {
    await until(() => answers401(port), "relay answering");
    const res = await request(port, "GET", "/info", { authorization: `Bearer ${w.keys.readKey}` });
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(JSON.parse(res.text), { machine });
    assert.ok(!fs.existsSync(path.join(w.channel, "machine.json")), "the default file was used too");
    fs.writeFileSync(path.join(w.channel, "relay-supervisor.stop"), "");
    assert.equal(await exited(sup), 0);
  } finally {
    // the stop file also ends the relay child when an assertion failed
    if (sup.exitCode === null) {
      fs.writeFileSync(path.join(w.channel, "relay-supervisor.stop"), "");
      await Promise.race([exited(sup), sleepReal(10_000)]);
      sup.kill();
    }
  }
});

test("#120: a damaged machine file under the supervisor: 5 exits, gives up, the file is unchanged", async () => {
  const { supervise, createLog } = await load();
  const w = world();
  const file = path.join(w.channel, "machine.json");
  fs.writeFileSync(file, "CONTENTMARK damaged");
  let t = 1_000_000;
  const delays: number[] = [];
  // a relay that starts anyway would run for ever: end the supervision after a while
  const guard = setTimeout(() => fs.writeFileSync(path.join(w.channel, "relay-supervisor.stop"), ""), 30_000);
  try {
    const code = await supervise({
      relayScript: RELAY,
      channelDir: w.channel,
      env: {
        ...w.env,
        HQ_RELAY_PORT: String(await freePort()),
        HQ_RELAY_MACHINE: file,
        HQ_CHANNEL_STORE: path.join(w.channel, "store.jsonl"),
      },
      log: createLog(w.log, 1 << 20),
      sleep: async (ms) => {
        delays.push(ms);
        t += ms;
      },
      now: () => t,
      stopPollMs: 50,
    });
    assert.equal(code, 1, "the supervisor did not give up: the relay started with a damaged machine file");
    assert.deepEqual(delays, [1000, 2000, 4000, 8000]);
    const log = fs.readFileSync(w.log, "utf8");
    assert.match(log, /giving up/);
    assert.ok((log.match(/machine file is invalid/gi) ?? []).length >= 5, "the message of each start");
    assert.ok(!log.includes("CONTENTMARK"));
    assert.equal(fs.readFileSync(file, "utf8"), "CONTENTMARK damaged");
  } finally {
    clearTimeout(guard);
  }
});
