// `npm run test:perf` (#130): measures the time limits one at a time and prints each value with its limit.
// Run it on an otherwise idle PC. It uses temporary folders only: the channel store, keys and home folder of
// the relay measurements are never the real ones.
import assert from "node:assert/strict";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { createRegistry } from "../src/server/registry.ts";
import { isolateChannelHome } from "../tests/tools/helpers/temp-home.ts";
import { ADDED_PERF_LIMITS, type Measurement, PERF_LIMITS, perfReport } from "./perf-report.ts";

const REPO = path.resolve(import.meta.dirname, "..");
const CLI = path.join(REPO, "tools", "channel", "relay.ts");
const SERVER = path.join(REPO, "tools", "channel", "relay-server.ts");
const DAY = 86_400_000;

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "hq-perf-")));
const children = new Set<ChildProcess>();
process.on("exit", () => {
  for (const c of children) c.kill("SIGKILL");
});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let counter = 0;

async function registryLoad(): Promise<number> {
  const dir = path.join(root, "registry");
  const list = Array.from({ length: 100 }, (_, i) => {
    const folder = path.join(dir, `p${i}`);
    fs.mkdirSync(folder, { recursive: true });
    return {
      id: `p${i}`,
      name: `p${i}`,
      folder,
      repo: "some-owner/some-repo",
      defaultBranch: "develop",
      run: { url: "https://example.com/" },
      translations: "none",
    };
  });
  const file = path.join(dir, "projects.json");
  fs.writeFileSync(file, JSON.stringify(list));
  const registry = createRegistry(file);
  assert.equal((await registry.reload()).ok, true);
  const times: number[] = [];
  for (let i = 0; i < 3; i++) {
    const t = performance.now();
    assert.equal((await registry.reload()).ok, true);
    times.push(performance.now() - t);
  }
  return times.sort((a, b) => a - b)[1] as number;
}

// --- the channel relay, always with a temporary store, keys file and machine file -------------------------

interface Channel {
  store: string;
  env: NodeJS.ProcessEnv;
  readKey: string;
  writeCode: string;
}

function channel(extra: Record<string, string> = {}): Channel {
  const dir = path.join(root, `channel${++counter}`);
  fs.mkdirSync(dir, { recursive: true });
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("HQ_CHANNEL_") || k.startsWith("HQ_RELAY_")) delete env[k];
  const store = path.join(dir, "store.jsonl");
  const keysFile = path.join(dir, "relay-keys.json");
  const readKey = crypto.randomBytes(24).toString("base64url");
  const writeCode = crypto.randomBytes(24).toString("base64url");
  fs.writeFileSync(keysFile, JSON.stringify({ readKey, writeCode }));
  Object.assign(env, {
    HQ_CHANNEL_STORE: store,
    HQ_RELAY_KEYS: keysFile,
    HQ_RELAY_MACHINE: path.join(dir, "machine.json"),
    ...extra,
  });
  return { store, env, readKey, writeCode };
}

async function startRelay(c: Channel): Promise<number> {
  const child = spawn(process.execPath, [SERVER, "--port", "0"], { env: c.env, stdio: ["ignore", "pipe", "ignore"] });
  children.add(child);
  let out = "";
  return new Promise<number>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("the relay did not start")), 30_000);
    child.stdout.on("data", (d: Buffer) => {
      out += d.toString("utf8");
      const m = /"listening":"127\.0\.0\.1:(\d+)"/.exec(out);
      if (m) {
        clearTimeout(t);
        resolve(Number(m[1]));
      }
    });
    child.once("close", () => reject(new Error("the relay ended")));
  });
}

interface Answer {
  status: number;
  // biome-ignore lint/suspicious/noExplicitAny: answers of the relay
  json: any;
}

function request(port: number, c: Channel, url: string, body?: unknown): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { authorization: `Bearer ${c.readKey}` };
    if (body !== undefined) Object.assign(headers, { "x-write-code": c.writeCode, "content-type": "application/json" });
    const method = body === undefined ? "GET" : "POST";
    const r = http.request({ host: "127.0.0.1", port, method, path: url, headers, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (d: Buffer) => chunks.push(d));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve({ status: res.statusCode ?? 0, json: JSON.parse(text) });
      });
    });
    r.on("error", reject);
    if (body !== undefined) r.write(JSON.stringify(body));
    r.end();
  });
}

const message = (id: string, created: number, kind: "question" | "notice") =>
  JSON.stringify({
    type: "message",
    v: 2,
    id,
    session: "s",
    account: null,
    text: id,
    choices: [],
    from: "machine",
    created: new Date(created).toISOString(),
    kind,
  });

/** `delete --old` on 5,000 messages (4,000 removable) while the relay gets posts and polls. */
async function cleanup(): Promise<number> {
  const c = channel();
  const old = Date.now() - 8 * DAY;
  const lines = Array.from({ length: 5000 }, (_, i) => message(`m${i}`, old, i % 5 === 0 ? "question" : "notice"));
  fs.writeFileSync(c.store, `${lines.join("\n")}\n`);
  const port = await startRelay(c);
  let running = true;
  const polling = (async () => {
    while (running) assert.equal((await request(port, c, "/messages?limit=1")).status, 200);
  })();
  // A failing poll is reported by the await below, not as an unhandled rejection while the cleanup still runs.
  polling.catch(() => {});
  try {
    const t0 = performance.now();
    const cleaning = new Promise<number | null>((resolve) => {
      const child = spawn(process.execPath, [CLI, "delete", "--old"], { env: c.env, stdio: "ignore" });
      children.add(child);
      child.on("close", resolve);
    });
    const posts = await Promise.all(
      Array.from({ length: 10 }, (_, i) => request(port, c, "/message", { text: `p${i}` })),
    );
    assert.equal(await cleaning, 0);
    const took = performance.now() - t0;
    for (const p of posts) assert.equal(p.status, 201);
    return took;
  } finally {
    running = false;
    await polling;
  }
}

/** The 99th percentile of the event loop delay during an automatic backup of 5,000 files. */
async function eventLoopP99(): Promise<number> {
  const app = await import("../tests/helpers/auto-app.ts");
  try {
    const ignored: Record<string, string> = {};
    for (let i = 0; i < 5000; i++) ignored[`previews/f${i}.png`] = `data ${i}`;
    const h = app.aharness({
      makeProject: (f) => app.makeRepo(f, { gitignore: app.FIXTURE.gitignore, tracked: { "CLAUDE.md": "x" }, ignored }),
    });
    await app.enableAuto(h);
    const hist = monitorEventLoopDelay({ resolution: 10 });
    hist.enable();
    assert.equal(((await h.service.startAuto(["story"])) as { ok: boolean }).ok, true);
    while (h.service.isRunActive()) {
      assert.equal((await app.get(h, "/api/projects")).status, 200);
      await sleep(20);
    }
    hist.disable();
    assert.equal(app.autoIds(h).length, 1);
    return hist.percentile(99) / 1e6;
  } finally {
    fs.rmSync(app.base, { recursive: true, force: true, maxRetries: 5 });
  }
}

/** GET /presence with 200 stale and 50 live files. */
async function presence(): Promise<number> {
  const c = channel({ HQ_CHANNEL_HEARTBEAT_SECONDS: "1", HQ_CHANNEL_STALE_SECONDS: "600" });
  const port = await startRelay(c);
  const dir = path.join(path.dirname(c.store), "presence");
  fs.mkdirSync(dir, { recursive: true });
  const gone = spawnSync(process.execPath, ["-e", ""]).pid;
  const put = (session: string, account: string, pid: number, ageMs = 0) => {
    const file = path.join(dir, `${crypto.randomUUID()}.json`);
    fs.writeFileSync(file, JSON.stringify({ v: 1, session, account, pid, beat: 1, at: new Date().toISOString() }));
    const t = new Date(Date.now() - ageMs);
    fs.utimesSync(file, t, t);
  };
  for (let i = 0; i < 100; i++) {
    put(`gone ${i}`, "P", gone);
    put(`old ${i}`, "L", process.pid, DAY);
  }
  for (let i = 0; i < 50; i++) put(`live ${i}`, "C", process.pid);
  const t0 = performance.now();
  const answer = await request(port, c, "/presence");
  const took = performance.now() - t0;
  assert.equal(answer.json.sessions.length, 50);
  return took;
}

/** `list` of a store with 10,000 messages. */
async function list(): Promise<number> {
  const c = channel();
  const lines = Array.from({ length: 10_000 }, (_, i) => message(`id-${i}`, Date.now(), "question"));
  fs.writeFileSync(c.store, `${lines.join("\n")}\n`);
  const t0 = performance.now();
  const r = spawnSync(process.execPath, [CLI, "list"], { env: c.env, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const took = performance.now() - t0;
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.split("\n").filter(Boolean).length, 10_000);
  return took;
}

/** From a write to the answer of a poll that was waiting for it. */
async function pollAnswer(): Promise<number> {
  const c = channel();
  fs.writeFileSync(c.store, `${message("first", Date.now(), "question")}\n`);
  const port = await startRelay(c);
  const cursor = (await request(port, c, "/events")).json.cursor;
  const poll = request(port, c, `/events?after=${cursor}&wait=25`);
  await sleep(300);
  const t0 = performance.now();
  const written = await request(port, c, "/message", { text: "wake up" });
  const answer = await poll;
  const took = performance.now() - t0;
  assert.equal(answer.json.messages[0]?.id, written.json.id);
  return took;
}

/** One `listen` on 5,000 messages with 1,000 waiting tasks. */
async function listenBacklog(): Promise<number> {
  const c = channel();
  const now = Date.now();
  const lines = Array.from({ length: 5000 }, (_, i) =>
    i < 4000
      ? message(`n${i}`, now, "notice")
      : JSON.stringify({ ...JSON.parse(message(`w${i}`, now - (5000 - i) * 1000, "notice")), kind: "task" }),
  );
  fs.writeFileSync(c.store, `${lines.join("\n")}\n`);
  const t0 = performance.now();
  const r = spawnSync(process.execPath, [CLI, "listen", "--session", "s", "--timeout", "0"], {
    env: c.env,
    encoding: "utf8",
  });
  const took = performance.now() - t0;
  assert.equal(r.status, 0, r.stderr || "listen took no waiting task");
  assert.equal(JSON.parse(r.stdout).id, "w4000");
  return took;
}

/** The slowest of three Messages pages (threads, a thread, an older page) of 5,000 messages of about 1 KB. */
async function messagesPage(): Promise<number> {
  const { harness, message: line, sessionThread } = await import("../tests/helpers/messages.ts");
  const text = "x".repeat(1000);
  const h = harness(
    Array.from({ length: 5000 }, (_, i) => line({ id: `p${i}`, session: i < 4880 ? "big" : `s${i}`, text })),
  );
  try {
    let slowest = 0;
    const timed = async (url: string) => {
      const t0 = performance.now();
      const answer = await h.read(url);
      slowest = Math.max(slowest, performance.now() - t0);
      assert.equal(answer.ok, true);
      return answer;
    };
    assert.equal((await timed("/api/messages")).threads.length, 50);
    const first = await timed(`/api/messages/${sessionThread("big")}`);
    assert.equal(first.messages.length, 50);
    await timed(`/api/messages/${sessionThread("big")}?before=${first.older}`);
    return slowest;
  } finally {
    fs.rmSync(h.dir, { recursive: true, force: true });
  }
}

const LIMITS = { ...PERF_LIMITS, ...ADDED_PERF_LIMITS };
const MEASUREMENTS: [keyof typeof LIMITS, string, () => Promise<number>][] = [
  ["registryLoadMs", "load 100 projects (median of 3)", registryLoad],
  ["cleanupMs", "clean up 5,000 messages", cleanup],
  ["eventLoopP99Ms", "event loop p99 during a 5,000-file backup", eventLoopP99],
  ["presenceMs", "presence with 200 stale and 50 live listeners", presence],
  ["listMs", "list 10,000 messages", list],
  ["pollAnswerMs", "a write answers a waiting poll", pollAnswer],
  ["listenBacklogMs", "listen with 1,000 waiting tasks among 5,000 messages", listenBacklog],
  ["messagesPageMs", "a Messages page of 5,000 messages", messagesPage],
];

async function main(): Promise<void> {
  isolateChannelHome(root);
  const results: Measurement[] = [];
  for (const [key, name, measure] of MEASUREMENTS) {
    let value = Number.NaN;
    try {
      value = await measure();
    } catch (e) {
      console.error(`${name}: ${e instanceof Error ? e.message : "failed"}`);
    }
    for (const c of children) c.kill("SIGKILL");
    children.clear();
    const result = { name, value, limit: LIMITS[key] };
    console.log(perfReport([result]).lines[0]);
    results.push(result);
  }
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  process.exitCode = perfReport(results).ok ? 0 : 1;
}

await main();
