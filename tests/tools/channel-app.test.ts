// #117 criterion 6: GET /app and GET /app/apk of the relay (ADR 0014, rules 36 to 41).
// Run: node --test tests/tools/channel-app.test.ts
// Every test uses a temporary home, store, keys file and app folder (HQ_RELAY_APP) and port 0 on 127.0.0.1.
// The real channel folder, relay and built app are never touched.
import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import "./helpers/quiet-night.ts";
import { isolateChannelHome } from "./helpers/temp-home.ts";

const REPO = path.resolve(import.meta.dirname, "..", "..");
const SERVER = path.join(REPO, "tools", "channel", "relay-server.ts");
const APP_ID = "app.headquarters.mobile";
const APK_TYPE = "application/vnd.android.package-archive";
const MAX_SIZE = 209_715_200;
const BROKEN = { error: "the published app cannot be used" };

let root: string;
let home: string;
let counter = 0;
before(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "hq-app-"));
  home = isolateChannelHome(root);
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sha256 = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");

interface Env {
  dir: string;
  app: string;
  keys: string;
  readKey: string;
}

function newEnv(): Env {
  counter += 1;
  const dir = path.join(root, `t${counter}`);
  const keys = path.join(dir, "keys", "relay-keys.json");
  const readKey = crypto.randomBytes(24).toString("base64url");
  fs.mkdirSync(path.dirname(keys), { recursive: true });
  fs.writeFileSync(keys, JSON.stringify({ readKey, writeCode: crypto.randomBytes(24).toString("base64url") }));
  return { dir, app: path.join(dir, "app"), keys, readKey };
}

function relayEnv(e: Env, extra: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.HQ_CHANNEL_TRUST_FROM;
  for (const k of Object.keys(env)) if (k.startsWith("HQ_RELAY_")) delete env[k];
  env.HQ_CHANNEL_STORE = path.join(e.dir, "store.jsonl");
  env.HQ_RELAY_KEYS = e.keys;
  env.HQ_RELAY_MACHINE = path.join(e.dir, "keys", "machine.json");
  env.HQ_RELAY_APP = e.app;
  for (const [k, v] of Object.entries(extra)) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  return env;
}

interface Running {
  port: number;
  child: ChildProcess;
  stderr: () => string;
}

const children: ChildProcess[] = [];
after(async () => {
  for (const c of children) {
    if (c.exitCode === null) {
      const gone = new Promise((r) => c.once("close", r));
      c.kill();
      await gone;
    }
  }
  fs.rmSync(root, { recursive: true, force: true });
});

function spawnRelay(e: Env, extra: Record<string, string | undefined> = {}, args = ["--port", "0"]) {
  const child = spawn(process.execPath, [SERVER, ...args], {
    env: relayEnv(e, extra),
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);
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

async function startRelay(e: Env, extra: Record<string, string | undefined> = {}): Promise<Running> {
  const s = spawnRelay(e, extra);
  const port = await new Promise<number>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`no listening line. stderr: ${s.err()}`)), 15_000);
    s.child.stdout?.on("data", () => {
      const m = /^\{"listening":"127\.0\.0\.1:(\d+)"\}/m.exec(s.out());
      if (m) {
        clearTimeout(t);
        resolve(Number(m[1]));
      }
    });
    void s.exited.then((c) => {
      clearTimeout(t);
      reject(new Error(`relay exited ${c}: ${s.err()}`));
    });
  });
  return { port, child: s.child, stderr: s.err };
}

interface Res {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
  text: string;
  json: unknown;
}

function req(r: Running, method: string, url: string, headers: Record<string, string> = {}): Promise<Res> {
  return new Promise((resolve, reject) => {
    const q = http.request({ host: "127.0.0.1", port: r.port, method, path: url, headers, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (d: Buffer) => chunks.push(d));
      res.on("error", reject);
      res.on("end", () => {
        const body = Buffer.concat(chunks);
        const text = body.subarray(0, 2000).toString("utf8");
        let json: unknown;
        try {
          json = JSON.parse(text);
        } catch {
          json = undefined;
        }
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body, text, json });
      });
    });
    q.on("error", reject);
    q.end();
  });
}

const auth = (e: Env) => ({ authorization: `Bearer ${e.readKey}` });
const get = (r: Running, e: Env, url: string) => req(r, "GET", url, auth(e));
const WRONG = { authorization: "Bearer wrong-wrong-wrong-key" };

const apkBytes = (n: number) => Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), crypto.randomBytes(n - 4)]);

interface Meta {
  v: unknown;
  applicationId: unknown;
  versionCode: unknown;
  versionName: unknown;
  size: unknown;
  sha256: unknown;
  published: unknown;
}

const metaOf = (apk: Buffer): Meta => ({
  v: 1,
  applicationId: APP_ID,
  versionCode: 44,
  versionName: "0.0.44",
  size: apk.length,
  sha256: sha256(apk),
  published: "2026-12-28T10:00:00.000Z",
});

/** Writes the two files as the publish script does. */
function publish(e: Env, apk = apkBytes(5000), change: Record<string, unknown> = {}) {
  fs.mkdirSync(e.app, { recursive: true });
  const meta = { ...metaOf(apk), ...change };
  fs.writeFileSync(path.join(e.app, `${sha256(apk)}.apk`), apk);
  fs.writeFileSync(path.join(e.app, "app.json"), JSON.stringify(meta));
  return { apk, meta };
}

const noPath = (text: string) => {
  for (const bad of [root, REPO, root.replaceAll("\\", "\\\\"), "app.json", ".apk"]) {
    assert.ok(!text.includes(bad), `shows ${bad}: ${text}`);
  }
};

describe("#117 criterion 6: what a published app answers", () => {
  test("GET /app gives exactly the five fields, without published or unknown fields", async () => {
    const e = newEnv();
    const { apk } = publish(e, apkBytes(5000), { extra: "SECRETMARK" });
    const r = await startRelay(e);
    const res = await get(r, e, "/app");
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(res.json, {
      app: {
        applicationId: APP_ID,
        versionCode: 44,
        versionName: "0.0.44",
        size: apk.length,
        sha256: sha256(apk),
      },
    });
    assert.equal(res.headers["cache-control"], "no-store");
    assert.equal(res.headers["x-content-type-options"], "nosniff");
  });

  test("GET /app/apk gives the bytes of the file with its headers", async () => {
    const e = newEnv();
    const { apk } = publish(e);
    const r = await startRelay(e);
    const res = await get(r, e, "/app/apk");
    assert.equal(res.status, 200, res.text);
    assert.equal(res.headers["content-type"], APK_TYPE);
    assert.equal(res.headers["content-length"], String(apk.length));
    assert.equal(res.headers["cache-control"], "no-store");
    assert.equal(res.headers["x-content-type-options"], "nosniff");
    assert.ok(res.body.equals(apk), "other bytes");
  });

  test("a large file arrives complete and unchanged, several times in a row", async () => {
    const e = newEnv();
    const { apk } = publish(e, apkBytes(32 * 1024 * 1024));
    const r = await startRelay(e);
    for (let i = 0; i < 4; i++) {
      const res = await get(r, e, "/app/apk");
      assert.equal(res.status, 200, res.text);
      assert.equal(res.body.length, apk.length);
      assert.equal(sha256(res.body), sha256(apk));
    }
  });

  test("without HQ_RELAY_APP the folder app in the channel folder is read", async () => {
    const e = newEnv();
    const folder = path.join(home, ".headquarters", "channel", "app");
    publish({ ...e, app: folder });
    try {
      const r = await startRelay(e, { HQ_RELAY_APP: undefined });
      assert.equal((await get(r, e, "/app")).status, 200);
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });

  test("the folder may be missing at the start; publishing and removing need no restart", async () => {
    const e = newEnv();
    const r = await startRelay(e);
    for (const url of ["/app", "/app/apk"]) {
      const res = await get(r, e, url);
      assert.equal(res.status, 404, url);
      assert.deepEqual(res.json, { error: "not found" });
    }
    publish(e);
    assert.equal((await get(r, e, "/app")).status, 200);
    assert.equal((await get(r, e, "/app/apk")).status, 200);
    const next = publish(e, apkBytes(6000), { versionCode: 45, versionName: "0.0.45" });
    assert.ok((await get(r, e, "/app/apk")).body.equals(next.apk));
    fs.rmSync(path.join(e.app, "app.json"));
    assert.equal((await get(r, e, "/app")).status, 404);
    assert.equal((await get(r, e, "/app/apk")).status, 404);
  });

  test("a query and a longer path reach no other file", async () => {
    const e = newEnv();
    const { apk } = publish(e);
    fs.writeFileSync(path.join(e.dir, "other.apk"), "OTHERMARK");
    const r = await startRelay(e);
    for (const url of ["/app/apk?file=..%2Fother.apk", "/app/apk?name=..%2F..%2Fkeys%2Frelay-keys.json&v=1"]) {
      const res = await get(r, e, url);
      assert.equal(res.status, 200, url);
      assert.ok(res.body.equals(apk), url);
    }
    for (const url of ["/app/apk/other.apk", "/app/other.apk", "/app/app.json", "/app/apk%2F..%2Fapp.json"]) {
      const res = await get(r, e, url);
      assert.equal(res.status, 404, url);
      assert.ok(!res.text.includes("OTHERMARK") && !res.text.includes(APP_ID), url);
    }
  });

  test("the log line names method, route and status, and no path", async () => {
    const e = newEnv();
    publish(e);
    const r = await startRelay(e);
    assert.equal((await get(r, e, "/app?x=QUERYMARK")).status, 200);
    assert.equal((await get(r, e, "/app/apk")).status, 200);
    await sleep(200);
    assert.match(r.stderr(), /GET \/app 200/);
    assert.match(r.stderr(), /GET \/app\/apk 200/);
    noPath(r.stderr());
    assert.ok(!r.stderr().includes("QUERYMARK") && !r.stderr().includes(e.readKey));
  });
});

describe("#117 criterion 6: a file that cannot be used", () => {
  const big = MAX_SIZE + 1;
  const cases: [string, (e: Env, apk: Buffer) => void][] = [
    ["not JSON", (e) => fs.writeFileSync(path.join(e.app, "app.json"), "CONTENTMARK {")],
    ["not an object", (e) => fs.writeFileSync(path.join(e.app, "app.json"), "[]")],
    ["a JSON null", (e) => fs.writeFileSync(path.join(e.app, "app.json"), "null")],
    ["empty", (e) => fs.writeFileSync(path.join(e.app, "app.json"), "")],
    [
      "longer than 4096 bytes",
      (e, apk) =>
        fs.writeFileSync(path.join(e.app, "app.json"), JSON.stringify({ ...metaOf(apk), x: "y".repeat(5000) })),
    ],
    [
      "app.json is a folder",
      (e) => {
        fs.rmSync(path.join(e.app, "app.json"));
        fs.mkdirSync(path.join(e.app, "app.json"));
      },
    ],
    ["the APK is missing", (e, apk) => fs.rmSync(path.join(e.app, `${sha256(apk)}.apk`))],
    [
      "the APK is a folder",
      (e, apk) => {
        const file = path.join(e.app, `${sha256(apk)}.apk`);
        fs.rmSync(file);
        fs.mkdirSync(file);
      },
    ],
    ["the APK is shorter", (e, apk) => fs.truncateSync(path.join(e.app, `${sha256(apk)}.apk`), apk.length - 1)],
    ["the APK is longer", (e, apk) => fs.appendFileSync(path.join(e.app, `${sha256(apk)}.apk`), "x")],
  ];
  const fields: [string, unknown][] = [
    ["v", 2],
    ["v", "1"],
    ["v", undefined],
    ["applicationId", "app.headquarters.mobile.ci"],
    ["applicationId", undefined],
    ["versionCode", 0],
    ["versionCode", 2_100_000_001],
    ["versionCode", 44.5],
    ["versionCode", "44"],
    ["versionName", "0.44"],
    ["versionName", "0.0.44-x"],
    ["versionName", "0.0.44444"],
    ["versionName", 44],
    ["size", 0],
    ["size", big],
    ["size", 12.5],
    ["size", "5000"],
    ["sha256", "A".repeat(64)],
    ["sha256", "a".repeat(63)],
    ["sha256", "../../keys/relay-keys"],
    ["sha256", undefined],
  ];
  for (const [name, value] of fields) {
    cases.push([
      `field ${name} is ${JSON.stringify(value)}`,
      (e, apk) => fs.writeFileSync(path.join(e.app, "app.json"), JSON.stringify({ ...metaOf(apk), [name]: value })),
    ]);
  }

  test("each broken state gives 500 with one short text and no path on both routes", async () => {
    const e = newEnv();
    const r = await startRelay(e);
    for (const [name, damage] of cases) {
      fs.rmSync(e.app, { recursive: true, force: true });
      const { apk } = publish(e);
      damage(e, apk);
      for (const url of ["/app", "/app/apk"]) {
        const res = await get(r, e, url);
        assert.equal(res.status, 500, `${name} ${url}: ${res.text}`);
        assert.deepEqual(res.json, BROKEN, `${name} ${url}`);
        noPath(res.text);
      }
    }
    noPath(r.stderr());
    assert.ok(!r.stderr().includes("CONTENTMARK"));
    // Nothing stays taken: a good publication works afterwards.
    fs.rmSync(e.app, { recursive: true, force: true });
    publish(e);
    assert.equal((await get(r, e, "/app/apk")).status, 200);
  });

  test("the largest allowed values are accepted", async () => {
    const e = newEnv();
    publish(e, apkBytes(100), { versionCode: 2_100_000_000, versionName: "9999.9999.9999" });
    const r = await startRelay(e);
    assert.equal((await get(r, e, "/app")).status, 200);
  });
});

describe("#117 criterion 6: keys, lockout and methods", () => {
  test("both routes need the read key", async () => {
    const e = newEnv();
    publish(e);
    const r = await startRelay(e);
    for (const url of ["/app", "/app/apk"]) {
      const none = await req(r, "GET", url);
      assert.equal(none.status, 401, url);
      assert.ok(!none.text.includes(APP_ID), url);
      assert.equal((await req(r, "GET", `${url}?readKey=${e.readKey}`)).status, 401, url);
      assert.equal((await get(r, e, url)).status, 200, url);
    }
  });

  for (const url of ["/app", "/app/apk"]) {
    test(`5 wrong keys on ${url} lock the relay`, async () => {
      const e = newEnv();
      publish(e);
      const r = await startRelay(e);
      assert.equal((await get(r, e, url)).status, 200);
      for (let i = 0; i < 5; i++) assert.equal((await req(r, "GET", url, WRONG)).status, 401);
      for (const other of [url, "/messages"]) {
        const res = await get(r, e, other);
        assert.equal(res.status, 429, other);
        assert.ok(Number(res.headers["retry-after"]) >= 1);
      }
    });
  }

  test("another method gives 405 with Allow GET", async () => {
    const e = newEnv();
    publish(e);
    const r = await startRelay(e);
    for (const url of ["/app", "/app/apk"]) {
      for (const method of ["POST", "PUT", "DELETE", "HEAD"]) {
        const res = await req(r, method, url, auth(e));
        assert.equal(res.status, 405, `${method} ${url}`);
        assert.equal(res.headers.allow, "GET", `${method} ${url}`);
      }
    }
  });
});

/** Starts a download and stops reading after the header, so that it stays running. */
function held(r: Running, e: Env): Promise<{ status: number; abort: () => void }> {
  return new Promise((resolve, reject) => {
    const q = http.request(
      { host: "127.0.0.1", port: r.port, path: "/app/apk", headers: auth(e), agent: false },
      (res) => {
        res.pause();
        res.on("error", () => {});
        resolve({ status: res.statusCode ?? 0, abort: () => q.destroy() });
      },
    );
    q.on("error", reject);
    q.end();
  });
}

describe("#117 at most two downloads at once", () => {
  test("the third gets 503, /app still answers, and an aborted download frees its place", async () => {
    const e = newEnv();
    publish(e, apkBytes(64 * 1024 * 1024));
    const r = await startRelay(e);
    const first = await held(r, e);
    const second = await held(r, e);
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    const third = await get(r, e, "/app/apk");
    assert.equal(third.status, 503, third.text);
    assert.deepEqual(third.json, { error: "busy" });
    assert.equal((await get(r, e, "/app")).status, 200);
    for (const round of [first, second]) round.abort();
    let status = 0;
    for (let i = 0; i < 50 && status !== 200; i++) {
      await sleep(100);
      const again = await held(r, e);
      status = again.status;
      again.abort();
    }
    assert.equal(status, 200, "the places were not freed");
  });

  test("publishing while a download runs works, and the running one stays complete", async () => {
    const e = newEnv();
    const { apk } = publish(e, apkBytes(32 * 1024 * 1024));
    const r = await startRelay(e);
    let next: Buffer | undefined;
    const body = await new Promise<Buffer>((resolve, reject) => {
      const q = http.request(
        { host: "127.0.0.1", port: r.port, path: "/app/apk", headers: auth(e), agent: false },
        (res) => {
          const chunks: Buffer[] = [];
          res.once("data", () => {
            next = publish(e, apkBytes(7000)).apk;
          });
          res.on("data", (d: Buffer) => chunks.push(d));
          res.on("error", reject);
          res.on("end", () => resolve(Buffer.concat(chunks)));
        },
      );
      q.on("error", reject);
      q.end();
    });
    assert.equal(sha256(body), sha256(apk));
    assert.ok(next);
    assert.ok((await get(r, e, "/app/apk")).body.equals(next));
  });
});

describe("#117 the setting HQ_RELAY_APP", () => {
  for (const [name, value] of [
    ["empty", ""],
    ["inside the repository", path.join(REPO, "coverage", "hq-app-never-made")],
    ["the repository itself", REPO],
  ]) {
    test(`${name}: the relay exits 1 and does not listen`, async () => {
      const e = newEnv();
      const s = spawnRelay(e, { HQ_RELAY_APP: value });
      const code = await Promise.race([s.exited, sleep(10_000).then(() => "running")]);
      assert.equal(code, 1, s.out() + s.err());
      assert.ok(!s.out().includes("listening"));
      assert.match(s.err(), /HQ_RELAY_APP|app folder/);
    });
  }

  test("--help names the two reads and the setting", async () => {
    const e = newEnv();
    const s = spawnRelay(e, {}, ["--help"]);
    assert.equal(await s.exited, 0);
    for (const need of ["HQ_RELAY_APP", "GET  /app ", "/app/apk"]) assert.ok(s.out().includes(need), need);
  });
});
