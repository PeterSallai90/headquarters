// #110: tools/channel/relay.ts. Run: node --test tests/tools/channel-relay.test.ts
// Every test uses its own temp store via HQ_CHANNEL_STORE; the real store is never touched.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";

const REPO = path.resolve(import.meta.dirname, "..", "..");
const RELAY = path.join(REPO, "tools", "channel", "relay.ts");
const ARGV_FIXTURE = path.join(REPO, "tests", "tools", "fixtures", "relay-argv-from-file.ts");

interface Msg {
  id: string;
  session: string;
  text: string;
  from: string;
  state: string;
  created: string;
  takenBy: string | null;
  seen: boolean;
  choices: string[];
  answer: { text: string; from: string; at: string } | null;
}

interface Result {
  code: number | null;
  stdout: string;
  stderr: string;
}

let root: string;
let counter = 0;

before(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "hq-channel-"));
});
after(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function newStore(): string {
  counter += 1;
  return path.join(root, `t${counter}`, "store.jsonl");
}

// AC12: fails loudly when no store path is given, so the real store can never be used by accident.
function childEnv(store: string | undefined, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  if (!store) throw new Error("HQ_CHANNEL_STORE would be unset: refusing to run the relay");
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.HQ_CHANNEL_TRUST_FROM;
  env.HQ_CHANNEL_STORE = store;
  return { ...env, ...extra };
}

function start(store: string, args: string[], extra: Record<string, string> = {}) {
  const child = spawn(process.execPath, [RELAY, ...args], {
    env: childEnv(store, extra),
    stdio: ["ignore", "pipe", "pipe"],
  });
  const out: Buffer[] = [];
  const err: Buffer[] = [];
  child.stdout.on("data", (d: Buffer) => out.push(d));
  child.stderr.on("data", (d: Buffer) => err.push(d));
  const done = new Promise<Result>((resolve) => {
    child.on("close", (code) =>
      resolve({
        code,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
      }),
    );
  });
  return { child, done };
}

const run = (store: string, args: string[], extra: Record<string, string> = {}) => start(store, args, extra).done;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function send(store: string, text: string, args: string[] = [], extra: Record<string, string> = {}) {
  const r = await run(store, ["send", text, "--session", "s1", ...args], extra);
  assert.equal(r.code, 0, r.stderr);
  return JSON.parse(r.stdout).id as string;
}

async function list(store: string, args: string[] = []) {
  const r = await run(store, ["list", ...args]);
  assert.equal(r.code, 0, r.stderr);
  return r.stdout
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l) as Msg);
}

describe("test helper (AC12)", () => {
  test("fails loudly when HQ_CHANNEL_STORE would be unset", () => {
    assert.throws(() => childEnv(undefined), /HQ_CHANNEL_STORE/);
    assert.throws(() => childEnv(""), /HQ_CHANNEL_STORE/);
  });
});

describe("send (AC1)", () => {
  test("send prints {id} and exits 0", async () => {
    const store = newStore();
    const r = await run(store, ["send", "Hello?", "--session", "s1"]);
    assert.equal(r.code, 0, r.stderr);
    const v = JSON.parse(r.stdout);
    assert.equal(typeof v.id, "string");
    assert.ok(v.id.length > 0);
    assert.deepEqual(Object.keys(v), ["id"]);
    const m = (await list(store))[0];
    assert.equal(m.id, v.id);
    assert.equal(m.text, "Hello?");
    assert.equal(m.session, "s1");
    assert.equal(m.from, "machine");
    assert.equal(m.state, "open");
    assert.equal(m.answer, null);
    assert.equal(m.takenBy, null);
    assert.equal(m.seen, false);
    assert.deepEqual(m.choices, []);
    assert.match(m.created, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/);
  });

  test("six choices are accepted, a seventh is refused with exit 1 and nothing is stored", async () => {
    const store = newStore();
    const six = ["a", "b", "c", "d", "e", "f"].flatMap((c) => ["--choice", c]);
    const ok = await run(store, ["send", "six", "--session", "six", ...six]);
    assert.equal(ok.code, 0, ok.stderr);
    const before = fs.readFileSync(store, "utf8");
    const seven = [...six, "--choice", "g"];
    const bad = await run(store, ["send", "seven", "--session", "seven", ...seven]);
    assert.equal(bad.code, 1);
    assert.notEqual(bad.stderr.trim(), "");
    assert.equal(fs.readFileSync(store, "utf8"), before);
    assert.equal((await list(store)).length, 1);
  });
});

describe("wait (AC2)", () => {
  test("wait exits 0 with the answer", async () => {
    const store = newStore();
    const id = await send(store, "q");
    const w = start(store, ["wait", id, "--timeout", "10"]);
    await sleep(300);
    const a = await run(store, ["answer", id, "yes"]);
    assert.equal(a.code, 0, a.stderr);
    assert.deepEqual(JSON.parse(a.stdout), { id });
    const r = await w.done;
    assert.equal(r.code, 0, r.stderr);
    const v = JSON.parse(r.stdout);
    assert.equal(v.id, id);
    assert.equal(v.answer.text, "yes");
    assert.equal(v.answer?.from, "machine");
  });

  test("wait on an already answered message returns at once", async () => {
    const store = newStore();
    const id = await send(store, "q");
    await run(store, ["answer", id, "done"]);
    const r = await run(store, ["wait", id, "--timeout", "1"]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).answer.text, "done");
  });

  test("wait exits 2 on timeout", async () => {
    const store = newStore();
    const id = await send(store, "q");
    const r = await run(store, ["wait", id, "--timeout", "1"]);
    assert.equal(r.code, 2);
    assert.equal(r.stdout.trim(), "");
  });

  test("wait exits 1 for an unknown id", async () => {
    const store = newStore();
    await send(store, "q");
    const r = await run(store, ["wait", "no-such-id", "--timeout", "1"]);
    assert.equal(r.code, 1);
    assert.notEqual(r.stderr.trim(), "");
  });

  test("wait exits 1 for an unreadable store", async () => {
    const store = newStore();
    fs.mkdirSync(store, { recursive: true }); // a directory where the file should be
    const r = await run(store, ["wait", "x", "--timeout", "1"]);
    assert.equal(r.code, 1);
    assert.notEqual(r.stderr.trim(), "");
  });
});

describe("first answer and first taker win (AC3)", () => {
  test("a second answer is refused with exit 1 and the first stays", async () => {
    const store = newStore();
    const id = await send(store, "q");
    assert.equal((await run(store, ["answer", id, "first"])).code, 0);
    const second = await run(store, ["answer", id, "second"]);
    assert.equal(second.code, 1);
    assert.notEqual(second.stderr.trim(), "");
    const m = (await list(store))[0];
    assert.equal(m.answer?.text, "first");
    assert.equal(m.state, "answered");
  });

  test("answer for an unknown id exits 1", async () => {
    const store = newStore();
    assert.equal((await run(store, ["answer", "nope", "x"])).code, 1);
  });

  test("two listeners, one message: exactly one takes it, the other times out", async () => {
    const store = newStore();
    const a = start(store, ["listen", "--session", "job", "--timeout", "3"]);
    const b = start(store, ["listen", "--session", "job", "--timeout", "3"]);
    await sleep(500);
    const inbox = await run(store, ["inbox", "do it", "--session", "job"]);
    assert.equal(inbox.code, 0, inbox.stderr);
    const [ra, rb] = await Promise.all([a.done, b.done]);
    assert.deepEqual([ra.code, rb.code].sort(), [0, 2]);
    const m = (await list(store))[0];
    assert.equal(m.state, "taken");
    assert.notEqual(m.takenBy, null);
  });
});

describe("one open question per session (AC4)", () => {
  test("a second open question with choices from the same session is refused", async () => {
    const store = newStore();
    await send(store, "q1", ["--choice", "a", "--choice", "b"]);
    const r = await run(store, ["send", "q2", "--session", "s1", "--choice", "x"]);
    assert.equal(r.code, 1);
    assert.notEqual(r.stderr.trim(), "");
    assert.equal((await list(store)).length, 1);
  });

  test("a question without choices is not blocked, and another session is not blocked", async () => {
    const store = newStore();
    await send(store, "q1", ["--choice", "a"]);
    await send(store, "plain");
    const r = await run(store, ["send", "q3", "--session", "other", "--choice", "x"]);
    assert.equal(r.code, 0, r.stderr);
  });

  test("after the first is answered a new one is accepted", async () => {
    const store = newStore();
    const id = await send(store, "q1", ["--choice", "a"]);
    await run(store, ["answer", id, "a"]);
    assert.equal((await run(store, ["send", "q2", "--session", "s1", "--choice", "x"])).code, 0);
  });

  test("after the first is deleted a new one is accepted", async () => {
    const store = newStore();
    const id = await send(store, "q1", ["--choice", "a"]);
    assert.equal((await run(store, ["delete", id])).code, 0);
    assert.equal((await run(store, ["send", "q2", "--session", "s1", "--choice", "x"])).code, 0);
    const states = (await list(store)).map((m) => m.state).sort();
    assert.deepEqual(states, ["deleted", "open"]);
  });
});

describe("loose session names (AC5)", () => {
  test('"Project C (main)" equals "project c" for the one-open-question rule', async () => {
    const store = newStore();
    const r1 = await run(store, ["send", "q1", "--session", "Project C (main)", "--choice", "a"]);
    assert.equal(r1.code, 0, r1.stderr);
    const r2 = await run(store, ["send", "q2", "--session", "project   c", "--choice", "b"]);
    assert.equal(r2.code, 1);
    const r3 = await run(store, ["send", "q3", "--session", "PROJECT C", "--choice", "b"]);
    assert.equal(r3.code, 1);
    const r4 = await run(store, ["send", "q4", "--session", "project d", "--choice", "b"]);
    assert.equal(r4.code, 0, r4.stderr);
  });

  test("listen matches a differently written session name", async () => {
    const store = newStore();
    const l = start(store, ["listen", "--session", "  PROJECT   c ", "--timeout", "5"]);
    await sleep(500);
    assert.equal((await run(store, ["inbox", "task", "--session", "Project C (main)"])).code, 0);
    const r = await l.done;
    assert.equal(r.code, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).text, "task");
  });
});

describe("concurrent writers and locking (AC6)", () => {
  test("20 parallel sends give 20 intact lines", async () => {
    const store = newStore();
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) => run(store, ["send", `msg ${i}`, "--session", `s${i}`])),
    );
    for (const r of results) assert.equal(r.code, 0, r.stderr);
    const lines = fs
      .readFileSync(store, "utf8")
      .split("\n")
      .filter((l) => l !== "");
    assert.equal(lines.length, 20);
    for (const l of lines) JSON.parse(l);
    const ids = new Set(results.map((r) => JSON.parse(r.stdout).id));
    assert.equal(ids.size, 20);
    assert.equal((await list(store)).length, 20);
  });

  test("a stale lock (older than 30 s) is taken over", async () => {
    const store = newStore();
    fs.mkdirSync(path.dirname(store), { recursive: true });
    const lock = `${store}.lock`;
    fs.writeFileSync(lock, "999999");
    const old = new Date(Date.now() - 120_000);
    fs.utimesSync(lock, old, old);
    const r = await run(store, ["send", "q", "--session", "s1"]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal((await list(store)).length, 1);
    assert.equal(fs.existsSync(lock), false);
  });

  test("a live lock makes the writer wait, then it retries and succeeds", async () => {
    const store = newStore();
    fs.mkdirSync(path.dirname(store), { recursive: true });
    const lock = `${store}.lock`;
    fs.writeFileSync(lock, "1");
    const w = start(store, ["send", "q", "--session", "s1"]);
    await sleep(700);
    assert.equal(fs.existsSync(store), false, "writer must wait while the lock is live");
    fs.rmSync(lock);
    const r = await w.done;
    assert.equal(r.code, 0, r.stderr);
    assert.equal((await list(store)).length, 1);
  });
});

describe("delete (AC7)", () => {
  function ageEverything(store: string, days: number) {
    const past = new Date(Date.now() - days * 86_400_000).toISOString();
    const text = fs.readFileSync(store, "utf8");
    fs.writeFileSync(store, text.replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z/g, past));
  }

  test("delete --old removes closed messages older than 7 days; open and taken stay", async () => {
    const store = newStore();
    const answered = await send(store, "answered");
    await run(store, ["answer", answered, "ok"]);
    const deleted = await send(store, "deleted");
    await run(store, ["delete", deleted]);
    const open = await send(store, "open");
    assert.equal((await run(store, ["inbox", "taken", "--session", "tk"])).code, 0);
    const l = await run(store, ["listen", "--session", "tk", "--timeout", "1"]);
    // listen only sees messages created after it started, so take it with a concurrent inbox instead
    assert.equal(l.code, 2);
    const lt = start(store, ["listen", "--session", "tk2", "--timeout", "5"]);
    await sleep(500);
    await run(store, ["inbox", "taken2", "--session", "tk2"]);
    assert.equal((await lt.done).code, 0);

    ageEverything(store, 8);
    const r = await run(store, ["delete", "--old"]);
    assert.equal(r.code, 0, r.stderr);
    const left = await list(store);
    const texts = left.map((m) => m.text).sort();
    assert.deepEqual(texts, ["open", "taken", "taken2"]);
    assert.ok(left.some((m) => m.id === open));
    assert.ok(left.some((m) => m.state === "taken"));
  });

  test("delete --old keeps closed messages younger than 7 days", async () => {
    const store = newStore();
    const id = await send(store, "recent");
    await run(store, ["answer", id, "ok"]);
    ageEverything(store, 6);
    assert.equal((await run(store, ["delete", "--old"])).code, 0);
    assert.equal((await list(store)).length, 1);
  });

  test("delete --old leaves a valid file and no temp files in the folder", async () => {
    const store = newStore();
    const id = await send(store, "old");
    await run(store, ["answer", id, "ok"]);
    await send(store, "keep");
    ageEverything(store, 30);
    assert.equal((await run(store, ["delete", "--old"])).code, 0);
    for (const l of fs
      .readFileSync(store, "utf8")
      .split("\n")
      .filter((x) => x !== ""))
      JSON.parse(l);
    const files = fs
      .readdirSync(path.dirname(store))
      .filter((f) => f !== path.basename(store) && f !== `${path.basename(store)}.lock`);
    assert.deepEqual(files, []);
  });

  test("delete of an unknown id exits 1", async () => {
    const store = newStore();
    assert.equal((await run(store, ["delete", "nope"])).code, 1);
  });
});

describe("origin (AC8)", () => {
  test("without HQ_CHANNEL_TRUST_FROM=1 send, answer and inbox all record machine", async () => {
    const store = newStore();
    const id = await send(store, "q", ["--from", "phone"]);
    assert.equal((await run(store, ["answer", id, "a", "--from", "voice"])).code, 0);
    assert.equal((await run(store, ["inbox", "t", "--from", "phone"])).code, 0);
    const all = await list(store);
    for (const m of all) assert.equal(m.from, "machine");
    assert.equal(all.find((m) => m.id === id)?.answer?.from, "machine");
  });

  test("with HQ_CHANNEL_TRUST_FROM=1 --from phone|voice is recorded", async () => {
    const store = newStore();
    const trust = { HQ_CHANNEL_TRUST_FROM: "1" };
    const id = await send(store, "q", [], trust);
    assert.equal((await run(store, ["answer", id, "a", "--from", "voice"], trust)).code, 0);
    assert.equal((await run(store, ["inbox", "t", "--from", "phone"], trust)).code, 0);
    assert.equal((await run(store, ["inbox", "t2", "--from", "voice"], trust)).code, 0);
    const all = await list(store);
    assert.equal(all.find((m) => m.id === id)?.answer?.from, "voice");
    assert.equal(all.find((m) => m.text === "t")?.from, "phone");
    assert.equal(all.find((m) => m.text === "t2")?.from, "voice");
  });

  test("an invalid --from value is refused even when trusted", async () => {
    const store = newStore();
    const r = await run(store, ["inbox", "t", "--from", "alien"], { HQ_CHANNEL_TRUST_FROM: "1" });
    assert.equal(r.code, 1);
  });

  test("listen without --session takes a new incoming message from phone", async () => {
    const store = newStore();
    const l = start(store, ["listen", "--timeout", "5"]);
    await sleep(500);
    await run(store, ["inbox", "from phone", "--from", "phone"], { HQ_CHANNEL_TRUST_FROM: "1" });
    const r = await l.done;
    assert.equal(r.code, 0, r.stderr);
    const m = JSON.parse(r.stdout);
    assert.equal(m.text, "from phone");
    assert.equal(m.from, "phone");
    assert.equal(m.state, "taken");
  });

  test("listen --account narrows to messages for that account", async () => {
    const store = newStore();
    const l = start(store, ["listen", "--session", "acc", "--account", "P", "--timeout", "5"]);
    await sleep(500);
    await run(store, ["inbox", "for C", "--session", "acc", "--account", "C"]);
    await run(store, ["inbox", "for P", "--session", "acc", "--account", "P"]);
    const r = await l.done;
    assert.equal(r.code, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).text, "for P");
  });
});

describe("empty store and size (AC9)", () => {
  test("missing store file: list prints nothing, exit 0", async () => {
    const r = await run(newStore(), ["list"]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, "");
  });

  test("empty store file: list prints nothing, exit 0; list --open too", async () => {
    const store = newStore();
    fs.mkdirSync(path.dirname(store), { recursive: true });
    fs.writeFileSync(store, "");
    for (const args of [["list"], ["list", "--open"]]) {
      const r = await run(store, args);
      assert.equal(r.code, 0, r.stderr);
      assert.equal(r.stdout, "");
    }
  });

  test("wait and listen with a timeout exit 2 on an empty store (wait of unknown id exits 1)", async () => {
    const store = newStore();
    const l = await run(store, ["listen", "--timeout", "1"]);
    assert.equal(l.code, 2);
    const ls = await run(store, ["listen", "--session", "x", "--timeout", "1"]);
    assert.equal(ls.code, 2);
    const w = await run(store, ["wait", "none", "--timeout", "1"]);
    assert.ok(w.code === 1 || w.code === 2);
  });

  test("list --open shows only open messages", async () => {
    const store = newStore();
    const a = await send(store, "answered");
    await run(store, ["answer", a, "x"]);
    await send(store, "open");
    const open = await list(store, ["--open"]);
    assert.deepEqual(
      open.map((m) => m.text),
      ["open"],
    );
  });

  test("a 10,000-message store is listed in under 2 seconds", async () => {
    const store = newStore();
    const id = await send(store, "seed");
    const line = fs.readFileSync(store, "utf8").split("\n")[0];
    const lines: string[] = [];
    for (let i = 0; i < 10_000; i++) lines.push(line.split(id).join(`id-${i}`));
    fs.writeFileSync(store, `${lines.join("\n")}\n`);
    const t0 = Date.now();
    const r = await run(store, ["list"]);
    const ms = Date.now() - t0;
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout.split("\n").filter((l) => l !== "").length, 10_000);
    assert.ok(ms < 2000, `took ${ms} ms`);
  });
});

describe("text handling and corrupt lines (AC10)", () => {
  test("Hungarian accents, emoji and CRLF survive unchanged", async () => {
    const store = newStore();
    const text = "Árvíztűrő tükörfúrógép ŐŰ 🐠🚀\r\nmásodik sor\r\n";
    const id = await send(store, text);
    await run(store, ["answer", id, "Válasz: ő ű 😀\r\nsor"]);
    const m = (await list(store))[0];
    assert.equal(m.text, text);
    assert.equal(m.answer?.text, "Válasz: ő ű 😀\r\nsor");
    const raw = fs.readFileSync(store, "utf8");
    assert.ok(!raw.includes("\r"), "file must be LF only");
    assert.ok(raw.includes("Árvíztűrő"), "stored as UTF-8");
  });

  // Arguments go through a file: Windows caps command lines and env vars at 32,767 characters.
  async function runViaFile(store: string, args: string[]): Promise<Result> {
    counter += 1;
    const argsFile = path.join(root, `args-${counter}.json`);
    fs.writeFileSync(argsFile, JSON.stringify(args));
    const child = spawn(process.execPath, [ARGV_FIXTURE], {
      env: childEnv(store, { HQ_TEST_ARGS_FILE: argsFile }),
      stdio: ["ignore", "pipe", "pipe"],
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (d: Buffer) => out.push(d));
    child.stderr.on("data", (d: Buffer) => err.push(d));
    return new Promise((resolve) => {
      child.on("close", (code) =>
        resolve({ code, stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8") }),
      );
    });
  }

  test("a 100 KB message is accepted, 100 KB + 1 byte is refused", async () => {
    const store = newStore();
    const ok = await runViaFile(store, ["send", "a".repeat(102_400), "--session", "big"]);
    assert.equal(ok.code, 0, ok.stderr);
    const before = fs.readFileSync(store, "utf8");
    const bad = await runViaFile(store, ["send", "a".repeat(102_401), "--session", "big2"]);
    assert.equal(bad.code, 1);
    assert.equal(fs.readFileSync(store, "utf8"), before);
  });

  test("the size limit counts bytes, not characters", async () => {
    const store = newStore();
    const text = "ő".repeat(51_200); // 102,400 bytes in UTF-8
    assert.equal(Buffer.byteLength(text), 102_400);
    const ok = await runViaFile(store, ["send", text, "--session", "bytes"]);
    assert.equal(ok.code, 0, ok.stderr);
    const before = fs.readFileSync(store, "utf8");
    const bad = await runViaFile(store, ["send", `${text}a`, "--session", "bytes2"]);
    assert.equal(bad.code, 1);
    assert.equal(fs.readFileSync(store, "utf8"), before);
  });

  test("wait reports a corrupt line once, not on every poll", async () => {
    const store = newStore();
    const id = await send(store, "q");
    fs.appendFileSync(store, "{this is not json\n");
    const r = await run(store, ["wait", id, "--timeout", "1"]);
    assert.equal(r.code, 2);
    const lines = r.stderr.split("\n").filter((l) => l.trim() !== "");
    assert.equal(lines.length, 1, `reported once: ${r.stderr}`);
  });

  test("a crash fragment at the end of the store does not swallow the next message", async () => {
    const store = newStore();
    await send(store, "before");
    fs.appendFileSync(store, '{"type":"message","id":"half');
    const id = await send(store, "after");
    const all = await list(store);
    assert.ok(
      all.some((m) => m.id === id && m.text === "after"),
      "new message must be listed",
    );
    assert.ok(all.some((m) => m.text === "before"));
  });

  test("a bare -- ends the options: send text starting with --- is stored unchanged", async () => {
    const store = newStore();
    const r = await run(store, ["send", "--session", "s", "--", "--- Summary"]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal((await list(store))[0].text, "--- Summary");
  });

  test("a bare -- ends the options: inbox text --session is stored unchanged", async () => {
    const store = newStore();
    const r = await run(store, ["inbox", "--from", "phone", "--", "--session"], { HQ_CHANNEL_TRUST_FROM: "1" });
    assert.equal(r.code, 0, r.stderr);
    const m = (await list(store))[0];
    assert.equal(m.text, "--session");
    assert.equal(m.from, "phone");
  });

  test("a corrupt line is skipped and reported once on stderr; list continues", async () => {
    const store = newStore();
    await send(store, "one");
    fs.appendFileSync(store, "{this is not json\n");
    await send(store, "two");
    const r = await run(store, ["list"]);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(
      r.stdout
        .split("\n")
        .filter((l) => l)
        .map((l) => JSON.parse(l).text),
      ["one", "two"],
    );
    assert.notEqual(r.stderr.trim(), "");
    assert.equal(r.stderr.trim().split("\n").length, 1, `reported once: ${r.stderr}`);
  });
});

describe("store folder (AC11)", () => {
  test("a missing store folder is created", async () => {
    const store = path.join(root, "deep", "er", "still", "store.jsonl");
    const r = await run(store, ["send", "q", "--session", "s"]);
    assert.equal(r.code, 0, r.stderr);
    assert.ok(fs.existsSync(store));
  });

  test("an unwritable store path gives exit 1 with a clear stderr message", async () => {
    const blocker = path.join(root, "blocker-file");
    fs.writeFileSync(blocker, "x");
    const r = await run(path.join(blocker, "sub", "store.jsonl"), ["send", "q", "--session", "s"]);
    assert.equal(r.code, 1);
    assert.notEqual(r.stderr.trim(), "");
    assert.equal(r.stdout.trim(), "");
  });

  // The folder exists but denies creating files: must fail fast, not retry the lock forever.
  test("an existing store folder that denies writes gives exit 1 within seconds, not a hang", async (t) => {
    const win = process.platform === "win32";
    if (!win && process.getuid?.() === 0) {
      t.skip("running as root: permissions are not enforced");
      return;
    }
    const dir = path.join(root, "denied-folder");
    fs.mkdirSync(dir);
    const user = process.env.USERNAME ?? "";
    if (win) {
      assert.notEqual(user, "", "USERNAME is not set");
      const d = spawnSync("icacls", [dir, "/deny", `${user}:(AD,WD)`], { encoding: "utf8" });
      assert.equal(d.status, 0, d.stderr + d.stdout);
    } else {
      fs.chmodSync(dir, 0o555);
    }
    try {
      const started = start(path.join(dir, "store.jsonl"), ["send", "q", "--session", "s"]);
      let killed = false;
      const timer = setTimeout(() => {
        killed = true;
        started.child.kill();
      }, 8000);
      const r = await started.done;
      clearTimeout(timer);
      assert.equal(killed, false, "relay hung: still running after 8 s");
      assert.equal(r.code, 1, r.stderr);
      assert.notEqual(r.stderr.trim(), "");
      assert.equal(r.stdout.trim(), "");
    } finally {
      if (win) spawnSync("icacls", [dir, "/remove:d", user], { encoding: "utf8" });
      else fs.chmodSync(dir, 0o755);
    }
  });

  // A stale lock (older than 30 s) in a folder that denies writes: the rename aside fails; must not spin forever.
  test("a stale lock in a store folder that denies writes gives exit 1 within seconds, not a hang", async (t) => {
    const win = process.platform === "win32";
    if (!win && process.getuid?.() === 0) {
      t.skip("running as root: permissions are not enforced");
      return;
    }
    const dir = path.join(root, "denied-stale-folder");
    fs.mkdirSync(dir);
    const store = path.join(dir, "store.jsonl");
    const lock = `${store}.lock`;
    fs.writeFileSync(lock, "99999999");
    const old = new Date(Date.now() - 120_000);
    fs.utimesSync(lock, old, old);
    const user = process.env.USERNAME ?? "";
    if (win) {
      assert.notEqual(user, "", "USERNAME is not set");
      const d = spawnSync("icacls", [dir, "/deny", `${user}:(AD,WD,DC)`], { encoding: "utf8" });
      assert.equal(d.status, 0, d.stderr + d.stdout);
    } else {
      fs.chmodSync(dir, 0o555);
    }
    try {
      const started = start(store, ["send", "q", "--session", "s"]);
      let killed = false;
      const timer = setTimeout(() => {
        killed = true;
        started.child.kill();
      }, 8000);
      const r = await started.done;
      clearTimeout(timer);
      assert.equal(killed, false, "relay hung: still running after 8 s");
      assert.equal(r.code, 1, r.stderr);
      assert.notEqual(r.stderr.trim(), "");
      assert.equal(r.stdout.trim(), "");
    } finally {
      if (win) spawnSync("icacls", [dir, "/remove:d", user], { encoding: "utf8" });
      else fs.chmodSync(dir, 0o755);
    }
  });
});

// #112: --stdin reads the whole text from standard input (a 100 KB text cannot be a Windows argument).
describe("--stdin (#112)", () => {
  const withInput = (store: string, args: string[], input: Buffer | string, extra: Record<string, string> = {}) =>
    new Promise<Result>((resolve) => {
      const { child, done } = start(store, args, extra);
      child.stdin?.on("error", () => {});
      child.stdin?.end(input);
      void done.then(resolve);
    });
  const lines = (store: string) =>
    fs
      .readFileSync(store, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l));

  test("inbox --stdin stores CRLF, accents and emoji unchanged", async () => {
    const store = newStore();
    const text = "árvíztűrő 😀\r\nsecond\r\n";
    const r = await withInput(store, ["inbox", "--stdin"], text);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(lines(store)[0].text, text);
  });

  test("answer --stdin records the answer text from stdin, the id after --", async () => {
    const store = newStore();
    const m = await run(store, ["inbox", "question"]);
    const id = JSON.parse(m.stdout).id as string;
    const text = "Köszönöm 🎉\r\nOK";
    const r = await withInput(store, ["answer", "--stdin", "--", id], text);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(lines(store).find((l) => l.type === "answer").text, text);
  });

  test("a text of exactly 102,400 bytes is accepted, one byte more exits 1", async () => {
    const store = newStore();
    const ok = await withInput(store, ["inbox", "--stdin"], "a".repeat(102_400));
    assert.equal(ok.code, 0, ok.stderr);
    const over = await withInput(newStore(), ["inbox", "--stdin"], "a".repeat(102_401));
    assert.equal(over.code, 1);
  });

  test("invalid UTF-8 exits 1 and stores nothing", async () => {
    const store = newStore();
    const r = await withInput(store, ["inbox", "--stdin"], Buffer.from([0x61, 0xff, 0xfe, 0x62]));
    assert.equal(r.code, 1);
    assert.ok(!fs.existsSync(store) || lines(store).length === 0);
  });

  test("--stdin together with a positional text exits 1", async () => {
    const store = newStore();
    const r = await withInput(store, ["inbox", "positional", "--stdin"], "from stdin");
    assert.equal(r.code, 1);
    assert.ok(!fs.existsSync(store) || lines(store).length === 0);
  });

  test("--stdin with --from phone records machine without HQ_CHANNEL_TRUST_FROM and phone with it", async () => {
    const a = newStore();
    await withInput(a, ["inbox", "--from", "phone", "--stdin"], "x");
    assert.equal(lines(a)[0].from, "machine");
    const b = newStore();
    await withInput(b, ["inbox", "--from", "phone", "--stdin"], "x", { HQ_CHANNEL_TRUST_FROM: "1" });
    assert.equal(lines(b)[0].from, "phone");
  });

  test("--help mentions --stdin", async () => {
    const r = await run(newStore(), ["--help"]);
    assert.ok((r.stdout + r.stderr).includes("--stdin"));
  });
});
