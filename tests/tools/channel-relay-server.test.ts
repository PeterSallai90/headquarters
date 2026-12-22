// #112: tools/channel/relay-server.ts (HTTP relay). Run: node --test tests/tools/channel-relay-server.test.ts
// Every test uses a temporary store (HQ_CHANNEL_STORE), a temporary keys file (HQ_RELAY_KEYS) and port 0 on
// 127.0.0.1. The real store and keys are never touched (AC12). No real Tailscale.
import assert from "node:assert/strict";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { pathToFileURL } from "node:url";
import "./helpers/quiet-night.ts";
import { isolateChannelHome } from "./helpers/temp-home.ts";

const REPO = path.resolve(import.meta.dirname, "..", "..");
const SERVER = path.join(REPO, "tools", "channel", "relay-server.ts");
const CLI = path.join(REPO, "tools", "channel", "relay.ts");

let root: string;
let counter = 0;
before(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "hq-relay-srv-"));
  isolateChannelHome(root);
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rnd = () => crypto.randomBytes(24).toString("base64url");

interface Env {
  store: string;
  keysFile: string;
  readKey: string;
  writeCode: string;
}

function newEnv(writeKeys = true): Env {
  counter += 1;
  const dir = path.join(root, `t${counter}`);
  fs.mkdirSync(dir, { recursive: true });
  const e: Env = {
    store: path.join(dir, "store.jsonl"),
    keysFile: path.join(dir, "keys", "relay-keys.json"),
    readKey: rnd(),
    writeCode: rnd(),
  };
  if (writeKeys) {
    fs.mkdirSync(path.dirname(e.keysFile), { recursive: true });
    fs.writeFileSync(e.keysFile, JSON.stringify({ readKey: e.readKey, writeCode: e.writeCode }));
  }
  return e;
}

const machineFileOf = (keysFile: string) => path.join(path.dirname(keysFile), "machine.json");

// AC12: the guard. Fails when a variable is missing or points outside the temp dir.
function guardedEnv(store: string | undefined, keys: string | undefined, extra: Record<string, string> = {}) {
  if (!store || !keys) throw new Error("HQ_CHANNEL_STORE and HQ_RELAY_KEYS must be set: refusing to run the relay");
  for (const p of [store, keys]) {
    if (!path.resolve(p).startsWith(os.tmpdir())) throw new Error("path outside the temp dir");
  }
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.HQ_CHANNEL_TRUST_FROM;
  for (const k of Object.keys(env)) if (k.startsWith("HQ_RELAY_")) delete env[k];
  env.HQ_CHANNEL_STORE = store;
  env.HQ_RELAY_KEYS = keys;
  // #120: the machine file sits next to the keys file, never in the real channel folder.
  env.HQ_RELAY_MACHINE = machineFileOf(keys);
  return { ...env, ...extra };
}

interface Running {
  child: ChildProcess;
  port: number;
  stderr: () => string;
  stdout: () => string;
  stop: () => Promise<void>;
}

const running: Running[] = [];
after(async () => {
  for (const r of running) await r.stop();
  fs.rmSync(root, { recursive: true, force: true });
});

function spawnServer(e: Env, args: string[], extra: Record<string, string> = {}) {
  const child = spawn(process.execPath, [SERVER, ...args], {
    env: guardedEnv(e.store, e.keysFile, extra),
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  let err = "";
  child.stdout?.on("data", (d: Buffer) => {
    out += d.toString("utf8");
  });
  child.stderr?.on("data", (d: Buffer) => {
    err += d.toString("utf8");
  });
  const exited = new Promise<number | null>((res) => child.on("close", (c) => res(c)));
  return { child, exited, out: () => out, err: () => err };
}

async function startRelay(e: Env, extra: Record<string, string> = {}, args: string[] = ["--port", "0"]) {
  const s = spawnServer(e, args, extra);
  const port = await new Promise<number>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`no listening line. stderr: ${s.err()}`)), 15_000);
    const check = () => {
      const m = /^\{"listening":"(?:127\.0\.0\.1|\[::1\]):(\d+)"\}/m.exec(s.out());
      if (m) {
        clearTimeout(t);
        resolve(Number(m[1]));
      }
    };
    s.child.stdout?.on("data", check);
    void s.exited.then((c) => {
      clearTimeout(t);
      reject(new Error(`relay exited ${c}: ${s.err()}`));
    });
  });
  const r: Running = {
    child: s.child,
    port,
    stderr: s.err,
    stdout: s.out,
    stop: async () => {
      if (s.child.exitCode === null) {
        s.child.kill();
        await s.exited;
      }
    },
  };
  running.push(r);
  return r;
}

interface Res {
  status: number;
  headers: http.IncomingHttpHeaders;
  text: string;
  // biome-ignore lint/suspicious/noExplicitAny: test helper
  json: any;
}

function req(
  port: number,
  method: string,
  url: string,
  opts: { headers?: Record<string, string>; body?: string | Buffer; signal?: AbortSignal } = {},
): Promise<Res> {
  return new Promise((resolve, reject) => {
    const r = http.request(
      { host: "127.0.0.1", port, method, path: url, headers: opts.headers, signal: opts.signal, agent: false },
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
    r.on("error", reject);
    if (opts.body !== undefined) r.write(opts.body);
    r.end();
  });
}

const rh = (e: Env) => ({ authorization: `Bearer ${e.readKey}` });
const wh = (e: Env) => ({ ...rh(e), "x-write-code": e.writeCode, "content-type": "application/json" });
const get = (r: Running, e: Env, url: string) => req(r.port, "GET", url, { headers: rh(e) });
const post = (r: Running, e: Env, url: string, body: unknown) =>
  req(r.port, "POST", url, { headers: wh(e), body: typeof body === "string" ? body : JSON.stringify(body) });
const WRONG_KEY = { authorization: "Bearer wrong-wrong-wrong-key" };

function storeLines(e: Env): Record<string, unknown>[] {
  if (!fs.existsSync(e.store)) return [];
  return fs
    .readFileSync(e.store, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

function seedMessages(e: Env, n: number) {
  fs.mkdirSync(path.dirname(e.store), { recursive: true });
  const lines: string[] = [];
  for (let i = 0; i < n; i++) {
    lines.push(
      JSON.stringify({
        type: "message",
        id: `m${String(i).padStart(5, "0")}`,
        session: "s",
        account: null,
        text: `text ${i}`,
        choices: [],
        from: "machine",
        created: new Date(1_700_000_000_000 + i * 1000).toISOString(),
      }),
    );
  }
  fs.writeFileSync(e.store, `${lines.join("\n")}\n`);
}

function runCli(e: Env, args: string[], input?: string) {
  return spawnSync(process.execPath, [CLI, ...args], { env: guardedEnv(e.store, e.keysFile), input, encoding: "utf8" });
}

describe("AC12 test guard", () => {
  test("the helper throws when HQ_CHANNEL_STORE or HQ_RELAY_KEYS is unset", () => {
    assert.throws(() => guardedEnv(undefined, "x"));
    assert.throws(() => guardedEnv("x", undefined));
    assert.throws(() => guardedEnv("/not/in/tmp/store.jsonl", "/not/in/tmp/keys.json"));
  });
});

describe("AC1 auth and lockout", () => {
  test("no read key gives 401, wrong write code gives 403", async () => {
    const e = newEnv();
    const r = await startRelay(e);
    assert.equal((await req(r.port, "GET", "/messages")).status, 401);
    const bad = await req(r.port, "POST", "/message", {
      headers: { ...rh(e), "x-write-code": "wrong-wrong-wrong-code" },
      body: JSON.stringify({ text: "hi" }),
    });
    assert.equal(bad.status, 403);
  });

  test("5 wrong attempts lock the relay (429 with Retry-After, also with correct keys) until the lockout ends", async () => {
    const e = newEnv();
    const r = await startRelay(e, { HQ_RELAY_LOCKOUT_SECONDS: "2" });
    for (let i = 0; i < 5; i++) {
      const res =
        i % 2 === 0
          ? await req(r.port, "GET", "/messages", { headers: WRONG_KEY })
          : await req(r.port, "POST", "/message", {
              headers: { ...rh(e), "x-write-code": "wrong-wrong-wrong-code" },
              body: JSON.stringify({ text: "x" }),
            });
      assert.ok(res.status === 401 || res.status === 403, `attempt ${i + 1} got ${res.status}`);
    }
    const locked = await get(r, e, "/messages");
    assert.equal(locked.status, 429);
    const ra = Number(locked.headers["retry-after"]);
    assert.ok(Number.isInteger(ra) && ra >= 1 && ra <= 2, `Retry-After ${locked.headers["retry-after"]}`);
    assert.equal((await post(r, e, "/message", { text: "x" })).status, 429);
    await sleep(2600);
    assert.equal((await get(r, e, "/messages")).status, 200);
  });

  test("missing headers never count as failed attempts", async () => {
    const e = newEnv();
    const r = await startRelay(e);
    for (let i = 0; i < 10; i++) assert.equal((await req(r.port, "GET", "/messages")).status, 401);
    for (let i = 0; i < 10; i++) {
      assert.equal((await req(r.port, "POST", "/message", { headers: rh(e), body: '{"text":"x"}' })).status, 403);
    }
    assert.equal((await get(r, e, "/messages")).status, 200);
  });

  test("a correct request in between does not reset the failure count", async () => {
    const e = newEnv();
    const r = await startRelay(e, { HQ_RELAY_LOCKOUT_SECONDS: "5" });
    for (let i = 0; i < 4; i++) await req(r.port, "GET", "/messages", { headers: WRONG_KEY });
    assert.equal((await get(r, e, "/messages")).status, 200);
    await req(r.port, "GET", "/messages", { headers: WRONG_KEY });
    assert.equal((await get(r, e, "/messages")).status, 429);
  });
});

describe("AC2 host", () => {
  for (const host of ["0.0.0.0", "192.168.1.10", "", "::", " 127.0.0.1", "localhost.example"]) {
    test(`host ${JSON.stringify(host)} exits 1 and nothing listens`, async () => {
      const e = newEnv();
      const s = spawnServer(e, ["--port", "0"], { HQ_RELAY_HOST: host });
      assert.equal(await s.exited, 1);
      assert.ok(!s.out().includes("listening"), s.out());
    });
  }

  for (const host of ["127.0.0.1", "localhost"]) {
    test(`host ${host} starts on loopback`, async () => {
      const e = newEnv();
      const r = await startRelay(e, { HQ_RELAY_HOST: host });
      assert.match(r.stdout(), /^\{"listening":"127\.0\.0\.1:\d+"\}/);
      assert.equal((await get(r, e, "/messages")).status, 200);
    });
  }

  test("host ::1 starts (skipped without IPv6)", async (t) => {
    const probe = net.createServer();
    const ok = await new Promise<boolean>((res) => {
      probe.once("error", () => res(false));
      probe.listen(0, "::1", () => probe.close(() => res(true)));
    });
    if (!ok) return t.skip("no IPv6 loopback");
    const e = newEnv();
    const r = await startRelay(e, { HQ_RELAY_HOST: "::1" });
    assert.match(r.stdout(), /^\{"listening":"\[::1\]:\d+"\}/);
  });

  test("an invalid HQ_RELAY_PORT exits 1", async () => {
    for (const p of ["abc", "", "70000", "-1"]) {
      const e = newEnv();
      const s = spawnServer(e, [], { HQ_RELAY_PORT: p });
      assert.equal(await s.exited, 1, `port ${JSON.stringify(p)}`);
      assert.ok(!s.out().includes("listening"));
    }
  });

  test("an invalid HQ_RELAY_LOCKOUT_SECONDS exits 1", async () => {
    const e = newEnv();
    const s = spawnServer(e, ["--port", "0"], { HQ_RELAY_LOCKOUT_SECONDS: "0" });
    assert.equal(await s.exited, 1);
  });

  test("unknown options exit 1 with usage on stderr", async () => {
    const e = newEnv();
    const s = spawnServer(e, ["--bogus"]);
    assert.equal(await s.exited, 1);
    assert.ok(s.err().length > 0);
  });
});

describe("AC3 which key opens what", () => {
  test("write with only the read key: 403; only the write code: 401; read with only the write code: 401", async () => {
    const e = newEnv();
    const r = await startRelay(e);
    assert.equal((await req(r.port, "POST", "/message", { headers: rh(e), body: '{"text":"x"}' })).status, 403);
    assert.equal(
      (await req(r.port, "POST", "/message", { headers: { "x-write-code": e.writeCode }, body: '{"text":"x"}' }))
        .status,
      401,
    );
    assert.equal((await req(r.port, "GET", "/messages", { headers: { "x-write-code": e.writeCode } })).status, 401);
    assert.equal(storeLines(e).length, 0);
  });

  test("a key in the query string is ignored (401)", async () => {
    const e = newEnv();
    const r = await startRelay(e);
    for (const q of ["key", "access_token", "readKey"]) {
      assert.equal((await req(r.port, "GET", `/messages?${q}=${e.readKey}`)).status, 401, q);
    }
  });

  test("the bearer scheme is case-insensitive", async () => {
    const e = newEnv();
    const r = await startRelay(e);
    const res = await req(r.port, "GET", "/messages", { headers: { authorization: `bearer ${e.readKey}` } });
    assert.equal(res.status, 200);
  });
});

describe("routing and headers", () => {
  test("unknown path 404, wrong method 405 with Allow, no redirect, security headers", async () => {
    const e = newEnv();
    const r = await startRelay(e);
    assert.equal((await get(r, e, "/nope")).status, 404);
    const m = await req(r.port, "DELETE", "/messages", { headers: rh(e) });
    assert.equal(m.status, 405);
    assert.ok(m.headers.allow);
    assert.equal((await req(r.port, "OPTIONS", "/messages", { headers: rh(e) })).status, 405);
    assert.equal((await req(r.port, "GET", "/message", { headers: rh(e) })).status, 405);
    const ok = await get(r, e, "/messages");
    assert.match(String(ok.headers["content-type"]), /^application\/json; charset=utf-8/i);
    assert.equal(ok.headers["cache-control"], "no-store");
    assert.equal(ok.headers["x-content-type-options"], "nosniff");
    assert.equal(ok.headers["access-control-allow-origin"], undefined);
    assert.equal(ok.headers.location, undefined);
  });
});

describe("AC4 body limits and error hygiene", () => {
  test("a 200 KB body with Content-Length gets 413 quickly", async () => {
    const e = newEnv();
    const r = await startRelay(e);
    const t0 = Date.now();
    const res = await req(r.port, "POST", "/message", {
      headers: wh(e),
      body: JSON.stringify({ text: "a".repeat(200 * 1024) }),
    });
    assert.equal(res.status, 413);
    assert.ok(Date.now() - t0 < 2000);
    assert.equal(storeLines(e).length, 0);
  });

  test("a 200 KB chunked body gets 413 and the socket closes", async () => {
    const e = newEnv();
    const r = await startRelay(e);
    const t0 = Date.now();
    const result = await new Promise<{ status: number; closed: boolean }>((resolve) => {
      const sock = net.connect(r.port, "127.0.0.1");
      let data = "";
      sock.on("data", (d) => {
        data += d.toString("latin1");
      });
      sock.on("close", () => resolve({ status: Number(/^HTTP\/1\.1 (\d+)/.exec(data)?.[1] ?? 0), closed: true }));
      sock.on("error", () => {});
      sock.write(
        `POST /message HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer ${e.readKey}\r\nX-Write-Code: ${e.writeCode}\r\n` +
          "Content-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n",
      );
      const chunk = "a".repeat(16 * 1024);
      for (let i = 0; i < 13; i++) sock.write(`${chunk.length.toString(16)}\r\n${chunk}\r\n`);
      sock.write("0\r\n\r\n");
    });
    assert.equal(result.status, 413);
    assert.ok(result.closed);
    assert.ok(Date.now() - t0 < 3000);
  });

  test("broken input never leaks a stack trace, path or key", async () => {
    const e = newEnv();
    const r = await startRelay(e);
    const bodies: (string | object)[] = [
      "{not json",
      "[1,2]",
      "null",
      { text: 5 },
      { text: "" },
      { text: "bad \ud800 surrogate" },
      { text: "x", account: "Z" },
      { text: "x", session: "bad\u0001session" },
    ];
    // A 10 KB id is a valid /message body (unknown fields are ignored), so it only goes to the id endpoints.
    const idBody = { id: "a".repeat(10_000), text: "x" };
    const all: Res[] = [];
    for (const url of ["/message", "/answer", "/delete"]) {
      for (const b of bodies) all.push(await post(r, e, url, typeof b === "string" ? b : JSON.stringify(b)));
    }
    for (const url of ["/answer", "/delete"]) all.push(await post(r, e, url, JSON.stringify(idBody)));
    all.push(await req(r.port, "GET", `/${e.readKey}/${e.writeCode}`, { headers: rh(e) }));
    all.push(await get(r, e, "/events?after=garbage"));
    all.push(await get(r, e, "/messages?limit=abc"));
    for (const res of all) {
      assert.ok(res.status >= 400 && res.status < 500, `unexpected ${res.status}: ${res.text}`);
      assert.match(res.text, /^\{"error":"[a-z ]+"\}$/);
      assert.ok(!/\bat /.test(res.text) && !/[\\/]/.test(res.text));
      assert.ok(!res.text.includes(e.readKey) && !res.text.includes(e.writeCode));
    }
    assert.equal(all[0].status, 400);
    assert.equal(storeLines(e).length, 0);
  });
});

describe("AC5 /events", () => {
  test("missing after returns the current cursor and an empty list at once", async () => {
    const e = newEnv();
    seedMessages(e, 3);
    const r = await startRelay(e);
    const t0 = Date.now();
    const res = await get(r, e, "/events");
    assert.equal(res.status, 200);
    assert.match(res.json.cursor, /^v1\.\d+\.[0-9a-f]{16}$/);
    assert.deepEqual(res.json.messages, []);
    assert.ok(Date.now() - t0 < 500);
  });

  test("a malformed cursor and a non-integer wait give 400", async () => {
    const e = newEnv();
    const r = await startRelay(e);
    assert.equal((await get(r, e, "/events?after=nonsense")).status, 400);
    assert.equal((await get(r, e, "/events?after=v1.0.&wait=x")).status, 400);
  });

  test("something newer than after answers at once, folded state, deleted ones included", async () => {
    const e = newEnv();
    seedMessages(e, 2);
    const r = await startRelay(e);
    const start = (await get(r, e, "/events")).json.cursor;
    const created = await post(r, e, "/message", { text: "new" });
    assert.equal(created.status, 201);
    const t0 = Date.now();
    const ev = await get(r, e, `/events?after=${start}&wait=5`);
    assert.ok(Date.now() - t0 < 500);
    assert.equal(ev.json.messages.length, 1);
    assert.equal(ev.json.messages[0].id, created.json.id);
    assert.equal(ev.json.messages[0].state, "open");
    assert.notEqual(ev.json.cursor, start);
    await post(r, e, "/delete", { id: created.json.id });
    const ev2 = await get(r, e, `/events?after=${ev.json.cursor}&wait=5`);
    assert.equal(ev2.json.messages[0].state, "deleted");
  });

  test("nothing new with wait=1 answers after about 1 s with an empty list and the same cursor", async () => {
    const e = newEnv();
    seedMessages(e, 2);
    const r = await startRelay(e);
    const cur = (await get(r, e, "/events")).json.cursor;
    const t0 = Date.now();
    const ev = await get(r, e, `/events?after=${cur}&wait=1`);
    const dt = Date.now() - t0;
    assert.ok(dt >= 800 && dt < 3000, `took ${dt} ms`);
    assert.deepEqual(ev.json.messages, []);
    assert.equal(ev.json.cursor, cur);
  });

  test("wait=0 answers at once", async () => {
    const e = newEnv();
    const r = await startRelay(e);
    const cur = (await get(r, e, "/events")).json.cursor;
    const t0 = Date.now();
    const ev = await get(r, e, `/events?after=${cur}&wait=0`);
    assert.ok(Date.now() - t0 < 500);
    assert.deepEqual(ev.json.messages, []);
  });

  // #130 AC 9: without a time limit. wait=25 is the longest the relay allows, so load cannot expire the poll
  // first; an expired poll answers with an empty list.
  test("#130 a waiting poll is answered by the write: it returns that message", async () => {
    const e = newEnv();
    seedMessages(e, 1);
    const r = await startRelay(e);
    const cur = (await get(r, e, "/events")).json.cursor;
    const poll = get(r, e, `/events?after=${cur}&wait=25`);
    await sleep(300);
    const w = await post(r, e, "/message", { text: "wake up" });
    assert.deepEqual(idsIn(await poll), [w.json.id]);
  });

  test("the same cursor still works after a relay restart", async () => {
    const e = newEnv();
    seedMessages(e, 2);
    const r1 = await startRelay(e);
    const cur = (await get(r1, e, "/events")).json.cursor;
    await r1.stop();
    const r2 = await startRelay(e);
    const w = await post(r2, e, "/message", { text: "after restart" });
    const ev = await get(r2, e, `/events?after=${cur}&wait=2`);
    assert.equal(ev.json.messages.length, 1);
    assert.equal(ev.json.messages[0].id, w.json.id);
  });

  test("after a delete --old rewrite an old cursor finds its line or returns reset", async () => {
    const e = newEnv();
    fs.mkdirSync(path.dirname(e.store), { recursive: true });
    const oldAt = new Date(Date.now() - 30 * 86_400_000).toISOString();
    const mk = (id: string, at: string) =>
      JSON.stringify({ type: "message", id, text: id, from: "machine", created: at });
    fs.writeFileSync(
      e.store,
      `${[
        mk("old1", oldAt),
        JSON.stringify({ type: "answer", id: "old1", text: "a", from: "machine", at: oldAt }),
        mk("new1", new Date().toISOString()),
      ].join("\n")}\n`,
    );
    const r = await startRelay(e);
    const cur = (await get(r, e, "/events")).json.cursor;
    const del = runCli(e, ["delete", "--old"]);
    assert.equal(del.status, 0, del.stderr);
    assert.ok(!fs.readFileSync(e.store, "utf8").includes("old1"), "fixture did not rewrite the store");
    await post(r, e, "/message", { text: "later" });
    const res = await get(r, e, `/events?after=${cur}&wait=2`);
    assert.equal(res.status, 200);
    if (res.json.reset !== true) assert.equal(res.json.messages.length, 1);
    const gone = await get(r, e, `/events?after=v1.999999.${"0".repeat(16)}&wait=0`);
    assert.equal(gone.status, 200);
    assert.equal(gone.json.reset, true);
    assert.deepEqual(gone.json.messages, []);
  });

  test("wait above 25 is clamped to 25, and 50 aborted long polls free their connections and timers (in process)", async () => {
    const e = newEnv();
    seedMessages(e, 1);
    Object.assign(process.env, guardedEnv(e.store, e.keysFile));
    // biome-ignore lint/suspicious/noExplicitAny: module is created by the developer
    const mod: any = await import(pathToFileURL(SERVER).href);
    const relay = mod.createRelay({
      host: "127.0.0.1",
      port: 0,
      keysFile: e.keysFile,
      machineFile: machineFileOf(e.keysFile),
      lockoutSeconds: 600,
    });
    const { port } = await relay.listen();
    const delays: number[] = [];
    const realSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = ((fn: () => void, ms?: number, ...a: unknown[]) => {
      if (typeof ms === "number") delays.push(ms);
      return realSetTimeout(fn, ms, ...a);
    }) as typeof setTimeout;
    try {
      const cur = (await req(port, "GET", "/events", { headers: rh(e) })).json.cursor;
      const clampAc = new AbortController();
      const clampReq = req(port, "GET", `/events?after=${cur}&wait=99`, {
        headers: rh(e),
        signal: clampAc.signal,
      }).catch(() => {});
      await sleep(300);
      globalThis.setTimeout = realSetTimeout;
      assert.ok(
        delays.some((d) => d >= 24_000 && d <= 25_000),
        `no 25 s timer armed: ${delays.filter((d) => d > 1000)}`,
      );
      assert.ok(!delays.some((d) => d > 26_000), "a timer longer than 25 s was armed");
      clampAc.abort();
      await clampReq;
      await sleep(300);

      const timersBefore = process.getActiveResourcesInfo().filter((x) => x === "Timeout").length;
      const acs: AbortController[] = [];
      const ps: Promise<unknown>[] = [];
      for (let i = 0; i < 50; i++) {
        const ac = new AbortController();
        acs.push(ac);
        ps.push(
          req(port, "GET", `/events?after=${cur}&wait=25`, { headers: rh(e), signal: ac.signal }).catch(() => {}),
        );
      }
      const t0 = Date.now();
      while (relay.pendingPolls() < 50 && Date.now() - t0 < 3000) await sleep(20);
      assert.equal(relay.pendingPolls(), 50);
      for (const ac of acs) ac.abort();
      await Promise.all(ps);
      const t1 = Date.now();
      while (relay.pendingPolls() > 0 && Date.now() - t1 < 2000) await sleep(20);
      assert.equal(relay.pendingPolls(), 0);
      assert.equal((await req(port, "GET", "/messages", { headers: rh(e) })).status, 200);
      await sleep(500);
      const timersAfter = process.getActiveResourcesInfo().filter((x) => x === "Timeout").length;
      assert.ok(timersAfter <= timersBefore, `timers ${timersBefore} -> ${timersAfter}`);
    } finally {
      globalThis.setTimeout = realSetTimeout;
      await relay.close();
    }
  });
});

describe("AC6 and AC11 answers", () => {
  test("answer, then answer again: 409 and the first text stays", async () => {
    const e = newEnv();
    const r = await startRelay(e);
    const m = await post(r, e, "/message", { text: "question" });
    const a1 = await post(r, e, "/answer", { id: m.json.id, text: "first" });
    assert.equal(a1.status, 200);
    assert.equal(a1.json.id, m.json.id);
    const a2 = await post(r, e, "/answer", { id: m.json.id, text: "second" });
    assert.equal(a2.status, 409);
    const list = await get(r, e, "/messages");
    assert.equal(list.json.messages[0].answer.text, "first");
    assert.equal(storeLines(e).filter((l) => l.type === "answer").length, 1);
  });

  test("answer to a deleted message is 409; unknown ids give 404 for /answer and /delete", async () => {
    const e = newEnv();
    const r = await startRelay(e);
    const m = await post(r, e, "/message", { text: "q" });
    assert.equal((await post(r, e, "/delete", { id: m.json.id })).status, 200);
    assert.equal((await post(r, e, "/answer", { id: m.json.id, text: "late" })).status, 409);
    assert.equal((await post(r, e, "/answer", { id: "nope", text: "x" })).status, 404);
    assert.equal((await post(r, e, "/delete", { id: "nope" })).status, 404);
    assert.equal((await post(r, e, "/answer", { id: "bad id/..", text: "x" })).status, 404);
  });

  test("two phones answering at once: exactly one 200 and one 409", async () => {
    const e = newEnv();
    const r = await startRelay(e);
    const m = await post(r, e, "/message", { text: "race" });
    const [a, b] = await Promise.all([
      post(r, e, "/answer", { id: m.json.id, text: "A" }),
      post(r, e, "/answer", { id: m.json.id, text: "B" }),
    ]);
    assert.deepEqual([a.status, b.status].sort(), [200, 409]);
    assert.equal(storeLines(e).filter((l) => l.type === "answer").length, 1);
  });
});

describe("AC7 origin", () => {
  test("/message and /answer record from phone and ignore a from field in the body", async () => {
    const e = newEnv();
    const r = await startRelay(e);
    const m = await post(r, e, "/message", { text: "hello", from: "machine", session: "s1", account: "P" });
    assert.equal(m.status, 201);
    const a = await post(r, e, "/answer", { id: m.json.id, text: "yes", from: "machine" });
    assert.equal(a.status, 200);
    const lines = storeLines(e);
    assert.equal(lines.find((l) => l.type === "message")?.from, "phone");
    assert.equal(lines.find((l) => l.type === "message")?.account, "P");
    assert.equal(lines.find((l) => l.type === "answer")?.from, "phone");
  });

  test("the CLI without HQ_CHANNEL_TRUST_FROM still records machine, with --stdin too", () => {
    const e = newEnv();
    const res = runCli(e, ["inbox", "--from", "phone", "--stdin"], "from the cli");
    assert.equal(res.status, 0, res.stderr);
    assert.equal(storeLines(e)[0].from, "machine");
  });
});

describe("AC8 keys and logs", () => {
  test("neither key appears in stderr, any response body or header over a full run", async () => {
    const e = newEnv();
    const r = await startRelay(e, { HQ_RELAY_LOCKOUT_SECONDS: "1" });
    const all: Res[] = [];
    const m = await post(r, e, "/message", { text: "full run" });
    all.push(m);
    all.push(await get(r, e, "/messages"));
    all.push(await get(r, e, "/messages?open=1"));
    all.push(await get(r, e, "/events"));
    all.push(await post(r, e, "/answer", { id: m.json.id, text: "ok" }));
    all.push(await post(r, e, "/answer", { id: m.json.id, text: "again" }));
    all.push(await post(r, e, "/delete", { id: m.json.id }));
    all.push(await req(r.port, "GET", `/messages?key=${e.readKey}`));
    all.push(await post(r, e, "/message", "{bad"));
    for (let i = 0; i < 5; i++) all.push(await req(r.port, "GET", "/messages", { headers: WRONG_KEY }));
    all.push(await get(r, e, "/messages"));
    await sleep(300);
    const blob =
      JSON.stringify(all.map((x) => [x.text, x.headers])) + r.stderr() + r.stdout().split("\n").slice(1).join("\n");
    assert.ok(!blob.includes(e.readKey), "read key leaked");
    assert.ok(!blob.includes(e.writeCode), "write code leaked");
    assert.match(r.stderr(), /GET \/messages 401/);
    assert.ok(!/full run|wrong-wrong/.test(r.stderr()), "bodies or headers were logged");
  });

  test("a log line has method, route, status and ms; the raw path and query are not logged", async () => {
    const e = newEnv();
    const r = await startRelay(e);
    await req(r.port, "GET", "/secret-looking-path?token=abc123", { headers: rh(e) });
    await get(r, e, "/messages?limit=5");
    await sleep(200);
    assert.match(r.stderr(), /GET \/messages 200 \d+ms/);
    assert.ok(!r.stderr().includes("secret-looking-path"));
    assert.ok(!r.stderr().includes("abc123"));
    assert.ok(!r.stderr().includes("limit=5"));
  });

  test("--make-keys creates a valid file, prints the values once, and refuses to overwrite", () => {
    const e = newEnv(false);
    const s1 = spawnSync(process.execPath, [SERVER, "--make-keys"], {
      env: guardedEnv(e.store, e.keysFile),
      encoding: "utf8",
    });
    assert.equal(s1.status, 0, s1.stderr);
    const k = JSON.parse(fs.readFileSync(e.keysFile, "utf8"));
    assert.equal(k.readKey.length, 32);
    assert.equal(k.writeCode.length, 32);
    assert.notEqual(k.readKey, k.writeCode);
    assert.ok(s1.stdout.includes(k.readKey) && s1.stdout.includes(k.writeCode));
    assert.equal(s1.stdout.split(k.readKey).length, 2, "printed more than once");
    if (process.platform !== "win32") assert.equal(fs.statSync(e.keysFile).mode & 0o777, 0o600);
    const before = fs.readFileSync(e.keysFile);
    const s2 = spawnSync(process.execPath, [SERVER, "--make-keys"], {
      env: guardedEnv(e.store, e.keysFile),
      encoding: "utf8",
    });
    assert.equal(s2.status, 1);
    assert.deepEqual(fs.readFileSync(e.keysFile), before);
  });

  const badKeys: Record<string, string | null> = {
    missing: null,
    "not json": "{nope",
    "too short": JSON.stringify({ readKey: "short", writeCode: "alsoshort" }),
    "equal keys": JSON.stringify({ readKey: "a".repeat(20), writeCode: "a".repeat(20) }),
    "missing field": JSON.stringify({ readKey: "a".repeat(20) }),
    "contains a space": JSON.stringify({ readKey: "has a space inside it", writeCode: "b".repeat(20) }),
  };
  for (const [name, content] of Object.entries(badKeys)) {
    test(`keys file (${name}) exits 1 mentioning --make-keys, nothing listens`, async () => {
      const e = newEnv(false);
      if (content !== null) {
        fs.mkdirSync(path.dirname(e.keysFile), { recursive: true });
        fs.writeFileSync(e.keysFile, content);
      }
      const s = spawnServer(e, ["--port", "0"]);
      assert.equal(await s.exited, 1);
      assert.match(s.err(), /--make-keys/);
      assert.ok(!s.out().includes("listening"));
    });
  }

  test("a keys file inside the repository is refused at start and by --make-keys", () => {
    const e = newEnv(false);
    const inRepo = path.join(REPO, "tests", "tools", `.relay-keys-test-${process.pid}.json`);
    fs.writeFileSync(inRepo, JSON.stringify({ readKey: rnd(), writeCode: rnd() }));
    try {
      const s = spawnSync(process.execPath, [SERVER, "--port", "0"], {
        env: { ...guardedEnv(e.store, e.keysFile), HQ_RELAY_KEYS: inRepo },
        encoding: "utf8",
        timeout: 15_000,
      });
      assert.equal(s.status, 1);
      assert.ok(!s.stdout.includes("listening"));
    } finally {
      fs.rmSync(inRepo, { force: true });
    }
    const target = path.join(REPO, "tests", "tools", `.relay-keys-made-${process.pid}.json`);
    try {
      const m = spawnSync(process.execPath, [SERVER, "--make-keys"], {
        env: { ...guardedEnv(e.store, e.keysFile), HQ_RELAY_KEYS: target },
        encoding: "utf8",
      });
      assert.equal(m.status, 1);
      assert.ok(!fs.existsSync(target));
    } finally {
      fs.rmSync(target, { force: true });
    }
  });

  test(".gitignore lists relay-keys.json", () => {
    assert.match(fs.readFileSync(path.join(REPO, ".gitignore"), "utf8"), /^relay-keys\.json$/m);
  });
});

describe("AC9 /messages", () => {
  test("no store file: empty list, nextOffset null, 200", async () => {
    const e = newEnv();
    const r = await startRelay(e);
    const res = await get(r, e, "/messages");
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.messages, []);
    assert.equal(res.json.nextOffset, null);
    assert.equal(typeof res.json.cursor, "string");
  });

  test("5,000 messages page correctly, every id once, newest first, first page under 2 s", async () => {
    const e = newEnv();
    seedMessages(e, 5000);
    const r = await startRelay(e);
    for (const size of [500, 137]) {
      const ids: string[] = [];
      let offset = 0;
      let first = true;
      for (;;) {
        const t0 = Date.now();
        const res = await get(r, e, `/messages?limit=${size}&offset=${offset}`);
        if (first) assert.ok(Date.now() - t0 < 2000, "first page too slow");
        first = false;
        assert.equal(res.status, 200);
        for (const m of res.json.messages) ids.push(m.id);
        if (res.json.nextOffset === null) break;
        assert.equal(res.json.nextOffset, offset + size);
        offset = res.json.nextOffset;
      }
      assert.equal(ids.length, 5000);
      assert.equal(new Set(ids).size, 5000);
      assert.equal(ids[0], "m04999");
      assert.equal(ids[4999], "m00000");
    }
  });

  test("limit and offset out of range give 400; the default limit is 200", async () => {
    const e = newEnv();
    seedMessages(e, 300);
    const r = await startRelay(e);
    for (const q of ["limit=0", "limit=501", "offset=-1", "limit=x", "offset=1.5"]) {
      assert.equal((await get(r, e, `/messages?${q}`)).status, 400, q);
    }
    const d = await get(r, e, "/messages");
    assert.equal(d.json.messages.length, 200);
    assert.equal(d.json.nextOffset, 200);
  });

  test("open=1 keeps only open messages; deleted ones are in the unfiltered list", async () => {
    const e = newEnv();
    const r = await startRelay(e);
    const a = await post(r, e, "/message", { text: "a" });
    const b = await post(r, e, "/message", { text: "b" });
    await post(r, e, "/answer", { id: a.json.id, text: "done" });
    await post(r, e, "/delete", { id: b.json.id });
    const c = await post(r, e, "/message", { text: "c" });
    const open = await get(r, e, "/messages?open=1");
    assert.deepEqual(
      open.json.messages.map((m: { id: string }) => m.id),
      [c.json.id],
    );
    const all = await get(r, e, "/messages");
    assert.deepEqual(
      all.json.messages.map((m: { state: string }) => m.state),
      ["open", "deleted", "answered"],
    );
  });
});

describe("AC10 text round trip", () => {
  test("accents, emoji and CRLF come back unchanged from /messages", async () => {
    const e = newEnv();
    const r = await startRelay(e);
    const text = "árvíztűrő tükörfúrógép 😀 👨‍👩‍👧\r\nsecond line\r\n";
    const answer = "Köszönöm! 🎉\r\nOK";
    const m = await post(r, e, "/message", { text });
    assert.equal(m.status, 201);
    assert.equal((await post(r, e, "/answer", { id: m.json.id, text: answer })).status, 200);
    const got = (await get(r, e, "/messages")).json.messages[0];
    assert.equal(got.text, text);
    assert.equal(got.answer.text, answer);
  });

  test("a text of exactly 102,400 bytes is accepted, one byte more gives 400", async () => {
    const e = newEnv();
    const r = await startRelay(e);
    assert.equal((await post(r, e, "/message", { text: "a".repeat(102_400) })).status, 201);
    assert.equal((await get(r, e, "/messages")).json.messages[0].text.length, 102_400);
    const multi = "é".repeat(51_200); // 102,400 bytes
    assert.equal((await post(r, e, "/message", { text: multi })).status, 201);
    assert.equal((await post(r, e, "/message", { text: `${multi}a` })).status, 400);
    assert.equal((await post(r, e, "/message", { text: "a".repeat(102_401) })).status, 400);
  });
});

describe("AC13 docs", () => {
  test("--help lists endpoints, headers, lockout and the raw UTF-8 note", () => {
    const e = newEnv();
    const s = spawnSync(process.execPath, [SERVER, "--help"], {
      env: guardedEnv(e.store, e.keysFile),
      encoding: "utf8",
    });
    const out = s.stdout + s.stderr;
    for (const w of ["/messages", "/events", "/message", "/answer", "/delete", "Authorization", "X-Write-Code"]) {
      assert.ok(out.includes(w), `help lacks ${w}`);
    }
    assert.match(out, /5[^\n]*10 minutes/i);
    assert.match(out, /restart/i);
    assert.match(out, /UTF-8/);
    assert.match(out, /--make-keys/);
  });
});

describe("round 2 review findings (#112)", () => {
  test("an invalid keys file does not leak its content into stderr", async () => {
    const e = newEnv(false);
    fs.mkdirSync(path.dirname(e.keysFile), { recursive: true });
    fs.writeFileSync(e.keysFile, `{"readKey":"${rnd()}","writeCode":Wq3SECRETxyz}`);
    const s = spawnServer(e, ["--port", "0"]);
    const code = await s.exited;
    assert.equal(code, 1);
    assert.ok(s.err().length > 0, "no error message");
    for (const frag of ["SECRET", "Wq3", "xyz", 'readKey":', 'writeCode":']) {
      assert.ok(!s.err().includes(frag), `stderr leaks file content: ${frag}`);
    }
  });

  test("a long poll aborted during the initial snapshot read leaves no waiter behind", async () => {
    // Not fully deterministic: the socket is destroyed right after the request headers are written, many
    // times over, so that some aborts land while the server is still reading the snapshot.
    const e = newEnv();
    seedMessages(e, 200);
    Object.assign(process.env, guardedEnv(e.store, e.keysFile));
    // biome-ignore lint/suspicious/noExplicitAny: module is created by the developer
    const mod: any = await import(pathToFileURL(SERVER).href);
    const relay = mod.createRelay({
      host: "127.0.0.1",
      port: 0,
      keysFile: e.keysFile,
      machineFile: machineFileOf(e.keysFile),
      lockoutSeconds: 600,
    });
    const { port } = await relay.listen();
    try {
      const cur = (await req(port, "GET", "/events", { headers: rh(e) })).json.cursor;
      for (let i = 0; i < 150; i++) {
        await new Promise<void>((resolve) => {
          const sock = net.connect(port, "127.0.0.1", () => {
            sock.write(
              `GET /events?after=${cur}&wait=25 HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer ${e.readKey}\r\n\r\n`,
              () => {
                sock.destroy();
                resolve();
              },
            );
          });
          sock.on("error", () => resolve());
        });
      }
      const t0 = Date.now();
      while (relay.pendingPolls() > 0 && Date.now() - t0 < 3000) await sleep(20);
      assert.equal(relay.pendingPolls(), 0, "a waiter of an aborted client is still registered");
    } finally {
      await relay.close();
    }
  });

  test("HQ_CHANNEL_STORE set but empty makes the relay exit 1 and never fall back to the real store", async () => {
    const e = newEnv();
    const fakeHome = path.join(root, `home${counter}`);
    fs.mkdirSync(fakeHome, { recursive: true });
    const s = spawnServer(e, ["--port", "0"], {
      HQ_CHANNEL_STORE: "",
      HOME: fakeHome,
      USERPROFILE: fakeHome,
    });
    const timedOut = Symbol("timeout");
    const res = await Promise.race([s.exited, sleep(5000).then(() => timedOut)]);
    if (res === timedOut) {
      s.child.kill();
      await s.exited;
      assert.fail("the relay kept running with an empty HQ_CHANNEL_STORE");
    }
    assert.equal(res, 1);
    assert.ok(s.err().length > 0, "no error message");
  });

  test("a keys file in a folder inside the repository whose name starts with '..' is refused", async () => {
    const e = newEnv(false);
    const dir = path.join(REPO, `..keys-test-${process.pid}`);
    try {
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, "relay-keys.json");
      fs.writeFileSync(file, JSON.stringify({ readKey: rnd(), writeCode: rnd() }));
      const s = spawnServer(e, ["--port", "0"], { HQ_RELAY_KEYS: file });
      const timedOut = Symbol("timeout");
      const res = await Promise.race([s.exited, sleep(5000).then(() => timedOut)]);
      if (res === timedOut) {
        s.child.kill();
        await s.exited;
        assert.fail("the relay started with a keys file inside the repository");
      }
      assert.equal(res, 1);
      assert.match(s.err(), /outside the repository/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------------------------------------
// #129: notices over HTTP and /events cursors taken before a cleanup.
// ---------------------------------------------------------------------------------------------------------

const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();
const stored = (id: string, d: number, extra: Record<string, unknown> = {}) => ({
  type: "message",
  v: 2,
  id,
  session: "s",
  account: null,
  text: id,
  choices: [],
  from: "machine",
  created: daysAgo(d),
  kind: "question",
  ...extra,
});
function seedEvents(e: Env, evs: unknown[]) {
  fs.mkdirSync(path.dirname(e.store), { recursive: true });
  fs.writeFileSync(e.store, evs.map((x) => `${JSON.stringify(x)}\n`).join(""));
}
const cli = (e: Env, args: string[]) => {
  const r = runCli(e, args);
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
};
const idsIn = (res: Res) => (res.json.messages as { id: string }[]).map((m) => m.id);

describe("#129 notices over HTTP", () => {
  test("AC1: a new notice arrives through /events, is in /messages, not in ?open=1; v is never sent", async () => {
    const e = newEnv();
    const r = await startRelay(e);
    const cur = (await get(r, e, "/events")).json.cursor;
    const id = JSON.parse(cli(e, ["send", "--notice", "done", "--session", "s"])).id;
    const ev = await get(r, e, `/events?after=${cur}&wait=5`);
    assert.equal(ev.status, 200);
    assert.deepEqual(idsIn(ev), [id]);
    for (const res of [ev, await get(r, e, "/messages")]) {
      const m = res.json.messages[0];
      assert.equal(m.kind, "notice");
      assert.equal(m.state, "closed");
      assert.deepEqual(m.choices, []);
      assert.equal(m.answer, null);
      assert.ok(!("v" in m), "v reaches HTTP");
    }
    assert.deepEqual(idsIn(await get(r, e, "/messages?open=1")), []);
  });

  test("POST /message stores v 2 and the message comes back without it", async () => {
    const e = newEnv();
    const r = await startRelay(e);
    assert.equal((await post(r, e, "/message", { text: "task" })).status, 201);
    assert.equal(storeLines(e)[0].v, 2);
    assert.ok(!("v" in (await get(r, e, "/messages")).json.messages[0]));
  });

  test("AC3: POST /answer on a notice is 409 'not a question' and the store is unchanged", async () => {
    const e = newEnv();
    const old = stored("old", 0);
    delete (old as Record<string, unknown>).v;
    seedEvents(e, [stored("n", 0, { kind: "notice" }), old]);
    const r = await startRelay(e);
    const before = fs.readFileSync(e.store, "utf8");
    for (const id of ["n", "old"]) {
      const res = await post(r, e, "/answer", { id, text: "x" });
      assert.equal(res.status, 409, id);
      assert.deepEqual(res.json, { error: "not a question" });
      assert.equal(fs.readFileSync(e.store, "utf8"), before);
    }
  });

  test("answered and deleted messages keep 409 'already answered'; POST /delete works on a notice", async () => {
    const e = newEnv();
    seedEvents(e, [stored("a", 0), stored("n", 0, { kind: "notice" })]);
    const r = await startRelay(e);
    assert.equal((await post(r, e, "/answer", { id: "a", text: "1" })).status, 200);
    assert.deepEqual((await post(r, e, "/answer", { id: "a", text: "2" })).json, { error: "already answered" });
    assert.equal((await post(r, e, "/delete", { id: "n" })).status, 200);
    const res = await post(r, e, "/answer", { id: "n", text: "3" });
    assert.equal(res.status, 409);
    assert.deepEqual(res.json, { error: "already answered" });
  });

  test("AC8: --help names notices", () => {
    const e = newEnv();
    const s = spawnSync(process.execPath, [SERVER, "--help"], {
      env: guardedEnv(e.store, e.keysFile),
      encoding: "utf8",
    });
    assert.match(s.stdout + s.stderr, /notice/i);
  });
});

describe("#129 AC6: /events cursors taken before a cleanup", () => {
  for (const [how, args, code] of [
    ["delete --old", ["delete", "--old"], 0],
    ["a listen start", ["listen", "--session", "nobody", "--timeout", "0"], 2],
  ] as const) {
    const clean = (e: Env) => {
      const r = runCli(e, [...args]);
      assert.equal(r.status, code, r.stderr);
      assert.ok(!fs.readFileSync(e.store, "utf8").includes("gone"), "the cleanup did not remove the old notice");
    };

    test(`${how}: the cursor's line is kept, the poll continues without reset`, async () => {
      const e = newEnv();
      seedEvents(e, [stored("gone", 8, { kind: "notice" }), stored("kept", 8)]);
      const r = await startRelay(e);
      const cur = (await get(r, e, "/events")).json.cursor;
      clean(e);
      const w = await post(r, e, "/message", { text: "later" });
      const ev = await get(r, e, `/events?after=${cur}&wait=2`);
      assert.equal(ev.status, 200);
      assert.equal(ev.json.reset, undefined);
      assert.deepEqual(idsIn(ev), [w.json.id]);
    });

    test(`${how}: the cursor's line is removed, reset true, and the new cursor works`, async () => {
      const e = newEnv();
      seedEvents(e, [stored("kept", 8), stored("gone", 8, { kind: "notice" })]);
      const r = await startRelay(e);
      const cur = (await get(r, e, "/events")).json.cursor;
      clean(e);
      const ev = await get(r, e, `/events?after=${cur}&wait=2`);
      assert.equal(ev.status, 200);
      assert.equal(ev.json.reset, true);
      assert.deepEqual(ev.json.messages, []);
      assert.deepEqual(idsIn(await get(r, e, "/messages")), ["kept"]);
      const w = await post(r, e, "/message", { text: "next" });
      assert.deepEqual(idsIn(await get(r, e, `/events?after=${ev.json.cursor}&wait=2`)), [w.json.id]);
    });

    test(`${how}: the store is empty afterwards, a waiting poll answers reset true`, async () => {
      const e = newEnv();
      seedEvents(e, [stored("gone", 8, { kind: "notice" })]);
      const r = await startRelay(e);
      const cur = (await get(r, e, "/events")).json.cursor;
      const waiting = get(r, e, `/events?after=${cur}&wait=10`);
      await sleep(300);
      clean(e);
      const ev = await waiting;
      assert.equal(ev.status, 200);
      assert.equal(ev.json.reset, true);
      assert.deepEqual(ev.json.messages, []);
    });
  }

  test("5,000 messages, 4,000 removable, posts and polls during the cleanup: nothing lost, no error", async () => {
    const e = newEnv();
    const evs = [];
    const keep: string[] = [];
    for (let i = 0; i < 5000; i++) {
      if (i % 5 === 0) keep.push(`m${i}`);
      evs.push(stored(`m${i}`, 8, i % 5 === 0 ? {} : { kind: "notice" }));
    }
    seedEvents(e, evs);
    const r = await startRelay(e);
    const cur = (await get(r, e, "/events")).json.cursor;
    let running = true;
    const statuses: number[] = [];
    const polling = (async () => {
      while (running) statuses.push((await get(r, e, "/messages?limit=1")).status);
    })();
    const cleaning = new Promise<number | null>((resolve) => {
      const child = spawn(process.execPath, [CLI, "delete", "--old"], {
        env: guardedEnv(e.store, e.keysFile),
        stdio: "ignore",
      });
      child.on("close", resolve);
    });
    const posts = await Promise.all(Array.from({ length: 10 }, (_, i) => post(r, e, "/message", { text: `p${i}` })));
    assert.equal(await cleaning, 0);
    running = false;
    await polling;
    assert.deepEqual([...new Set(statuses)], [200]);
    for (const p of posts) assert.equal(p.status, 201);
    const ev = await get(r, e, `/events?after=${cur}&wait=0`);
    assert.equal(ev.status, 200);
    const all: string[] = [];
    for (let offset: number | null = 0; offset !== null; ) {
      const page: Res = await get(r, e, `/messages?limit=500&offset=${offset}`);
      all.push(...idsIn(page));
      offset = page.json.nextOffset;
    }
    assert.deepEqual(all.sort(), [...keep, ...posts.map((p) => p.json.id as string)].sort());
    if (ev.json.reset !== true) assert.deepEqual(idsIn(ev).sort(), posts.map((p) => p.json.id as string).sort());
  });
});

describe("#128: seen reaches the phone as a change", () => {
  test("/events returns the message with seen: true after relay seen", async () => {
    const e = newEnv();
    seedMessages(e, 2);
    const r = await startRelay(e);
    const cursor = (await get(r, e, "/events")).json.cursor;
    const done = runCli(e, ["seen", "--session", "Project C", "m00001"]);
    assert.equal(done.status, 0, done.stderr);
    const ev = await get(r, e, `/events?after=${cursor}&wait=5`);
    assert.deepEqual(
      ev.json.messages.map((m: { id: string; seen: boolean; seenBy: string[] }) => [m.id, m.seen, m.seenBy]),
      [["m00001", true, ["Project C"]]],
    );
  });
});
