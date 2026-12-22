// #110: tools/channel/relay.ts. Run: node --test tests/tools/channel-relay.test.ts
// Every test uses its own temp store via HQ_CHANNEL_STORE; the real store is never touched.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { pathToFileURL } from "node:url";
import "./helpers/quiet-night.ts";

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
    stdio: ["pipe", "pipe", "pipe"],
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
    // #118: one listener per session, so the second one has none; both may take a message without a session
    const a = start(store, ["listen", "--session", "job", "--timeout", "3"]);
    const b = start(store, ["listen", "--timeout", "3"]);
    await sleep(500);
    const inbox = await run(store, ["inbox", "do it"]);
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

  test("delete --old removes answered, deleted and taken messages older than 7 days; open ones stay", async () => {
    const store = newStore();
    const answered = await send(store, "answered");
    await run(store, ["answer", answered, "ok"]);
    const deleted = await send(store, "deleted");
    await run(store, ["delete", deleted]);
    const open = await send(store, "open");
    assert.equal((await run(store, ["inbox", "open task", "--session", "tk"])).code, 0);
    const lt = start(store, ["listen", "--session", "tk2", "--timeout", "5"]);
    await sleep(500);
    await run(store, ["inbox", "taken2", "--session", "tk2"]);
    assert.equal((await lt.done).code, 0);

    ageEverything(store, 8);
    const r = await run(store, ["delete", "--old"]);
    assert.equal(r.code, 0, r.stderr);
    const left = await list(store);
    const texts = left.map((m) => m.text).sort();
    assert.deepEqual(texts, ["open", "open task"]);
    assert.ok(left.some((m) => m.id === open));
    assert.ok(left.every((m) => m.state === "open"));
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
    // The 2 s limit is measured by npm run test:perf.
    const r = await run(store, ["list"]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout.split("\n").filter((l) => l !== "").length, 10_000);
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

// ---------------------------------------------------------------------------------------------------------
// #129: notices, the closed state and unattended cleanup.
// ---------------------------------------------------------------------------------------------------------

const HOOK = pathToFileURL(path.join(REPO, "tests", "tools", "fixtures", "fail-rename.ts")).href;

type Ev = Record<string, unknown>;
type Full = Msg & { kind?: string; v?: unknown };

const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();
const msgEv = (id: string, at: string, extra: Ev = {}): Ev => ({
  type: "message",
  v: 2,
  id,
  session: "s",
  account: null,
  text: id,
  choices: [],
  from: "machine",
  created: at,
  kind: "question",
  ...extra,
});
// A message as the version before #129 wrote it: no "v".
const oldEv = (id: string, at: string, extra: Ev = {}): Ev => {
  const { v: _v, ...rest } = msgEv(id, at, extra);
  return rest;
};
const answerEv = (id: string, at: string): Ev => ({ type: "answer", id, text: "a", from: "machine", at });
const takenEv = (id: string, at: string): Ev => ({ type: "taken", id, by: "listener-1", at });
const deletedEv = (id: string, at: string): Ev => ({ type: "deleted", id, at });
const noticeEv = (id: string, at: string) => msgEv(id, at, { kind: "notice" });
const taskEv = (id: string, at: string) => msgEv(id, at, { kind: "task" });

const toText = (evs: (Ev | string)[]) => evs.map((e) => `${typeof e === "string" ? e : JSON.stringify(e)}\n`).join("");

function seed(evs: (Ev | string)[]): string {
  const store = newStore();
  fs.mkdirSync(path.dirname(store), { recursive: true });
  fs.writeFileSync(store, toText(evs));
  return store;
}

const bytes = (store: string) => fs.readFileSync(store, "utf8");
const events = (store: string) =>
  bytes(store)
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l) as Ev);
const full = async (store: string, args: string[] = []) => (await list(store, args)) as Full[];
const ids = async (store: string) => (await full(store)).map((m) => m.id).sort();
// "presence" is the listeners' folder (#118); it stays after a listener ended.
const leftovers = (store: string) =>
  fs
    .readdirSync(path.dirname(store))
    .filter((f) => f !== path.basename(store) && f !== "presence" && !f.endsWith(".hooklog"));

// One finished message of each removable kind, `d` days old.
const finished = (tag: string, d: number): Ev[] => [
  msgEv(`answered-${tag}`, daysAgo(d)),
  answerEv(`answered-${tag}`, daysAgo(d)),
  msgEv(`deleted-${tag}`, daysAgo(d)),
  deletedEv(`deleted-${tag}`, daysAgo(d)),
  noticeEv(`closed-${tag}`, daysAgo(d)),
  taskEv(`taken-${tag}`, daysAgo(d)),
  takenEv(`taken-${tag}`, daysAgo(d)),
];
const stillOpen = (d: number): Ev[] => [
  msgEv("open-question", daysAgo(d)),
  msgEv("open-choice", daysAgo(d), { choices: ["x", "y"] }),
  taskEv("open-task", daysAgo(d)),
];

async function hooked(store: string, args: string[], extra: Record<string, string> = {}) {
  const logFile = `${store}.hooklog`;
  const child = spawn(process.execPath, ["--import", HOOK, RELAY, ...args], {
    env: childEnv(store, { HQ_TEST_HOOK_LOG: logFile, ...extra }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d: Buffer) => {
    stdout += d.toString("utf8");
  });
  child.stderr.on("data", (d: Buffer) => {
    stderr += d.toString("utf8");
  });
  const code = await new Promise<number | null>((res) => child.on("close", res));
  const log = fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8").split("\n").filter(Boolean) : [];
  return { code, stdout, stderr, log };
}
const count = (log: string[], what: string) => log.filter((l) => l === what).length;

const holdLock = (store: string) => fs.writeFileSync(`${store}.lock`, "1");
const freeLock = (store: string) => fs.rmSync(`${store}.lock`, { force: true });

async function deleteOld(store: string) {
  const r = await run(store, ["delete", "--old"]);
  assert.equal(r.code, 0, r.stderr);
  return JSON.parse(r.stdout) as { removed: number };
}

describe("#129 AC1: send --notice stores a closed notice", () => {
  test("kind notice, state closed, in list, not in list --open; v is stored but never printed", async () => {
    const store = newStore();
    const r = await run(store, ["send", "--notice", "done", "--session", "s1"]);
    assert.equal(r.code, 0, r.stderr);
    const v = JSON.parse(r.stdout);
    assert.deepEqual(Object.keys(v), ["id"]);
    const [m] = await full(store);
    assert.equal(m.id, v.id);
    assert.equal(m.text, "done");
    assert.equal(m.session, "s1");
    assert.equal(m.kind, "notice");
    assert.equal(m.state, "closed");
    assert.deepEqual(m.choices, []);
    assert.equal(m.answer, null);
    assert.ok(!("v" in m), "v reaches list");
    assert.deepEqual(await list(store, ["--open"]), []);
    assert.equal(events(store)[0].v, 2);
  });

  test("text starting with -- after a bare -- is stored unchanged", async () => {
    const store = newStore();
    const r = await run(store, ["send", "--session", "s1", "--notice", "--", "--- Result"]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal((await full(store))[0].text, "--- Result");
  });

  test("a notice does not count against the one open question with choices per session", async () => {
    const store = newStore();
    await send(store, "pick", ["--choice", "a"]);
    await send(store, "fyi", ["--notice"]);
    assert.equal((await full(store)).length, 2);
  });

  test("every new message event carries v 2; answer, taken and deleted events do not", async () => {
    const store = newStore();
    const q = await send(store, "plain");
    await send(store, "choices", ["--choice", "a"]);
    await send(store, "notice", ["--notice"]);
    assert.equal((await run(store, ["inbox", "task"])).code, 0);
    await run(store, ["answer", q, "x"]);
    await run(store, ["delete", q]);
    for (const e of events(store)) assert.equal(e.v, e.type === "message" ? 2 : undefined, JSON.stringify(e));
  });

  test("--notice with --choice or without --session exits 1 and nothing is stored", async () => {
    const store = newStore();
    await send(store, "existing");
    const before = bytes(store);
    for (const args of [
      ["send", "x", "--session", "s1", "--notice", "--choice", "a"],
      ["send", "x", "--notice"],
    ]) {
      const r = await run(store, args);
      assert.equal(r.code, 1, `${args.join(" ")}: ${r.stdout}`);
      assert.equal(r.stdout, "");
      assert.equal(bytes(store), before, args.join(" "));
    }
  });

  test("--notice on another command exits 1, nothing is stored or changed", async () => {
    const store = newStore();
    const id = await send(store, "existing");
    const before = bytes(store);
    for (const args of [
      ["inbox", "x", "--notice"],
      ["answer", id, "x", "--notice"],
      ["delete", id, "--notice"],
      ["delete", "--old", "--notice"],
      ["list", "--notice"],
      ["wait", id, "--timeout", "0", "--notice"],
      ["listen", "--timeout", "0", "--notice"],
    ]) {
      const r = await run(store, args);
      assert.equal(r.code, 1, `${args.join(" ")}: ${r.stdout}`);
      assert.match(r.stderr, /notice/i, args.join(" "));
      assert.equal(bytes(store), before, args.join(" "));
    }
  });

  test("--notice with inbox --stdin is refused before standard input is read", async () => {
    const store = newStore();
    const s = start(store, ["inbox", "--stdin", "--notice"]); // stdin stays open
    const timer = setTimeout(() => s.child.kill(), 8000);
    const r = await s.done;
    clearTimeout(timer);
    assert.equal(r.code, 1, "waited for standard input");
    assert.match(r.stderr, /only|send/i);
  });

  test("delete <id> works on a notice", async () => {
    const store = newStore();
    const id = await send(store, "n", ["--notice"]);
    const r = await run(store, ["delete", id]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal((await full(store))[0].state, "deleted");
  });

  test("an answer event on a notice is ignored when the store is read", async () => {
    const store = seed([noticeEv("n", daysAgo(0)), answerEv("n", daysAgo(0))]);
    const [m] = await full(store);
    assert.equal(m.state, "closed");
    assert.equal(m.answer, null);
  });

  test("--help names notices", async () => {
    const r = await run(newStore(), ["--help"]);
    assert.match(r.stdout + r.stderr, /--notice/);
  });
});

describe("#129 AC2: send without --notice stays open", () => {
  test("with and without choices: open at 8 days and after delete --old, until answered or deleted", async () => {
    const store = newStore();
    const plain = await send(store, "plain");
    const choice = await send(store, "choice", ["--choice", "a"]);
    const text = bytes(store);
    for (const e of events(store)) assert.equal(e.v, 2, "new questions carry the marker");
    fs.writeFileSync(store, text.replaceAll(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, daysAgo(8)));
    assert.deepEqual(await deleteOld(store), { removed: 0 });
    assert.deepEqual(
      (await full(store, ["--open"])).map((m) => [m.id, m.state, m.kind]),
      [
        [plain, "open", "question"],
        [choice, "open", "question"],
      ],
    );
    assert.equal((await run(store, ["answer", plain, "ok"])).code, 0);
    assert.equal((await run(store, ["delete", choice])).code, 0);
    assert.deepEqual(await list(store, ["--open"]), []);
  });
});

describe("#129 AC3: wait and answer refuse a notice", () => {
  test("wait exits 1 at once with a short message", async () => {
    const store = newStore();
    const id = await send(store, "n", ["--notice"]);
    const s = start(store, ["wait", id]);
    const timer = setTimeout(() => s.child.kill(), 8000);
    const r = await s.done;
    clearTimeout(timer);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /this is a notice; it takes no answer/);
    assert.equal(r.stdout, "");
  });

  test("answer exits 1 and the store is unchanged, also for an old-format notice", async () => {
    const store = seed([noticeEv("n", daysAgo(0)), oldEv("old", daysAgo(0))]);
    const before = bytes(store);
    for (const id of ["n", "old"]) {
      const r = await run(store, ["answer", id, "x"]);
      assert.equal(r.code, 1, id);
      assert.match(r.stderr, /this is a notice; it takes no answer/);
      assert.equal(bytes(store), before);
    }
  });
});

describe("#129 AC4: a store written by the old version", () => {
  const at = daysAgo(1);
  const noChoicesKey = (() => {
    const { choices: _c, ...rest } = oldEv("no-choices-key", at);
    return rest;
  })();
  const noKind = (() => {
    const { kind: _k, ...rest } = oldEv("no-kind", at);
    return rest;
  })();
  const fixture: Ev[] = [
    oldEv("plain", at),
    noChoicesKey,
    oldEv("seen", at),
    { type: "seen", id: "seen", at },
    oldEv("answered", at),
    answerEv("answered", at),
    oldEv("deleted", at),
    deletedEv("deleted", at),
    oldEv("choice", at, { choices: ["a", "b"] }),
    oldEv("task", at, { kind: "task" }),
    oldEv("taken", at, { kind: "task" }),
    takenEv("taken", at),
    noKind,
  ];

  test("no-choice questions read as notices; answered, deleted, choice questions and tasks as before", async () => {
    const store = seed(fixture);
    const before = bytes(store);
    const got = Object.fromEntries((await full(store)).map((m) => [m.id, [m.kind, m.state]]));
    assert.deepEqual(got, {
      plain: ["notice", "closed"],
      "no-choices-key": ["notice", "closed"],
      seen: ["notice", "closed"],
      answered: ["question", "answered"],
      deleted: ["question", "deleted"],
      choice: ["question", "open"],
      task: ["task", "open"],
      taken: ["task", "taken"],
      "no-kind": [undefined, "open"],
    });
    assert.deepEqual((await full(store, ["--open"])).map((m) => m.id).sort(), ["choice", "no-kind", "task"]);
    assert.equal(bytes(store), before, "no migration: reading does not rewrite");
  });

  test("8-day-old: the old no-choice question is removed, the old choice question and tasks stay", async () => {
    const store = seed([
      oldEv("plain", daysAgo(8)),
      oldEv("fresh", daysAgo(6)),
      oldEv("choice", daysAgo(8), { choices: ["a"] }),
      oldEv("task", daysAgo(8), { kind: "task" }),
    ]);
    assert.deepEqual(await deleteOld(store), { removed: 1 });
    assert.deepEqual(await ids(store), ["choice", "fresh", "task"]);
  });
});

describe("#129 AC5: retention through delete --old and a listen start", () => {
  const fixture = () =>
    seed([
      ...finished("8", 8),
      ...finished("6", 6),
      ...stillOpen(30),
      // the newest event counts, not the creation time
      taskEv("taken-late", daysAgo(8)),
      takenEv("taken-late", daysAgo(6)),
      msgEv("answered-late", daysAgo(20)),
      answerEv("answered-late", daysAgo(6)),
      noticeEv("seen-late", daysAgo(20)),
      { type: "seen", id: "seen-late", at: daysAgo(6) },
      // no valid time: keep
      noticeEv("no-time", "not a date"),
    ]);
  const expected = [
    "answered-6",
    "answered-late",
    "closed-6",
    "deleted-6",
    "no-time",
    "open-choice",
    "open-question",
    "open-task",
    "seen-late",
    "taken-6",
    "taken-late",
  ];
  const dropped = /(answered|deleted|closed|taken)-8"/;

  test("delete --old removes all lines of the 8-day-old finished messages only", async () => {
    const store = fixture();
    const before = bytes(store).split("\n");
    assert.deepEqual(await deleteOld(store), { removed: 4 });
    assert.equal(bytes(store), before.filter((l) => !dropped.test(l)).join("\n"), "kept lines unchanged, in order");
    assert.deepEqual(await ids(store), expected);
    assert.deepEqual(leftovers(store), []);
  });

  test("a listen start does the same cleanup and prints nothing on stdout", async () => {
    const store = fixture();
    const before = bytes(store).split("\n");
    const r = await run(store, ["listen", "--session", "nobody", "--timeout", "0"]);
    assert.equal(r.code, 2, r.stderr);
    assert.equal(r.stdout, "");
    assert.equal(bytes(store), before.filter((l) => !dropped.test(l)).join("\n"));
    assert.deepEqual(await ids(store), expected);
    assert.deepEqual(leftovers(store), []);
  });

  test("a listen that gets a message prints only that message", async () => {
    const store = seed(finished("8", 8));
    const l = start(store, ["listen", "--session", "job", "--timeout", "10"]);
    await sleep(700);
    assert.equal((await run(store, ["inbox", "do it", "--session", "job"])).code, 0);
    const r = await l.done;
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout.trim().split("\n").length, 1);
    assert.equal(JSON.parse(r.stdout).text, "do it");
    assert.ok(!("v" in JSON.parse(r.stdout)), "v reaches listen output");
    assert.equal((await full(store)).length, 1, "the old ones were removed");
  });

  test("listen with a bad argument exits 1 and does not clean up", async () => {
    const store = seed(finished("8", 8));
    const before = bytes(store);
    for (const args of [
      ["listen", "--account", "X"],
      ["listen", "--timeout", "-1"],
    ]) {
      assert.equal((await run(store, args)).code, 1);
      assert.equal(bytes(store), before);
    }
  });
});

describe("#129 AC6: large store and parallel processes", () => {
  // 4,000 removable and 1,000 unremovable messages.
  function large(): { store: string; keep: string[] } {
    const evs: Ev[] = [];
    const keep: string[] = [];
    for (let i = 0; i < 5000; i++) {
      const id = `m${i}`;
      if (i % 5 === 0) {
        keep.push(id);
        evs.push(i % 10 === 0 ? msgEv(id, daysAgo(8)) : taskEv(id, daysAgo(8)));
      } else if (i % 5 === 1) evs.push(noticeEv(id, daysAgo(8)));
      else if (i % 5 === 2) evs.push(msgEv(id, daysAgo(8)), answerEv(id, daysAgo(8)));
      else if (i % 5 === 3) evs.push(msgEv(id, daysAgo(8)), deletedEv(id, daysAgo(8)));
      else evs.push(taskEv(id, daysAgo(8)), takenEv(id, daysAgo(8)));
    }
    return { store: seed(evs), keep };
  }

  test("delete --old removes 4,000 of 5,000 in under 5 seconds", async () => {
    const { store, keep } = large();
    const t0 = Date.now();
    assert.deepEqual(await deleteOld(store), { removed: 4000 });
    assert.ok(Date.now() - t0 < 5000, `took ${Date.now() - t0} ms`);
    assert.deepEqual(await ids(store), [...keep].sort());
  });

  test("messages written during the cleanup all arrive; several listeners rewrite the store once", async () => {
    const { store, keep } = large();
    const writers = Array.from({ length: 16 }, (_, i) => async () => {
      await sleep(i * 30);
      return run(store, ["inbox", `during ${i}`, "--session", "writer"]);
    });
    const [listeners, written] = await Promise.all([
      Promise.all(Array.from({ length: 4 }, () => hooked(store, ["listen", "--session", "nobody", "--timeout", "0"]))),
      Promise.all(writers.map((w) => w())),
    ]);
    for (const l of listeners) assert.equal(l.code, 2, l.stderr);
    for (const w of written) assert.equal(w.code, 0, w.stderr);
    const newIds = written.map((w) => JSON.parse(w.stdout).id as string);
    assert.deepEqual(await ids(store), [...keep, ...newIds].sort());
    const log = fs.readFileSync(`${store}.hooklog`, "utf8").split("\n");
    assert.equal(count(log, "renamed"), 1, "exactly one listener rewrites");
    assert.deepEqual(leftovers(store), []);
  });

  test("delete --old and listen starts at the same time lose nothing", async () => {
    const { store, keep } = large();
    const results = await Promise.all([
      run(store, ["delete", "--old"]),
      run(store, ["listen", "--session", "a", "--timeout", "0"]),
      run(store, ["delete", "--old"]),
      run(store, ["listen", "--session", "b", "--timeout", "0"]),
      run(store, ["inbox", "parallel", "--session", "writer"]),
    ]);
    assert.deepEqual(
      results.map((r) => r.code),
      [0, 2, 0, 2, 0],
      results.map((r) => r.stderr).join(""),
    );
    const id = JSON.parse(results[4].stdout).id as string;
    assert.deepEqual(await ids(store), [...keep, id].sort());
    assert.deepEqual(leftovers(store), []);
  });
});

describe("#129 AC7: empty, missing, unreadable and failing", () => {
  test("missing store: delete --old and listen remove nothing and create no file or folder", async () => {
    const store = newStore();
    assert.deepEqual(await deleteOld(store), { removed: 0 });
    const r = await run(store, ["listen", "--timeout", "0"]);
    assert.equal(r.code, 2, r.stderr);
    assert.equal(r.stderr, "");
    assert.equal(fs.existsSync(path.dirname(store)), false);
  });

  test("empty store and a store with nothing to remove are not rewritten", async () => {
    for (const evs of [[], [...finished("6", 6), ...stillOpen(8)]]) {
      const store = seed(evs);
      const past = new Date(Date.now() - 3_600_000);
      fs.utimesSync(store, past, past);
      const before = { text: bytes(store), mtime: fs.statSync(store).mtimeMs };
      const d = await hooked(store, ["delete", "--old"]);
      assert.equal(d.code, 0, d.stderr);
      assert.deepEqual(JSON.parse(d.stdout), { removed: 0 });
      assert.equal((await hooked(store, ["listen", "--session", "nobody", "--timeout", "0"])).code, 2);
      assert.equal(bytes(store), before.text);
      assert.equal(fs.statSync(store).mtimeMs, before.mtime);
      assert.ok(!fs.existsSync(`${store}.hooklog`), "a temporary file or rename happened");
    }
  });

  test("nothing to remove: a lock held by another process does not delay or warn", async () => {
    const store = seed(stillOpen(8));
    holdLock(store);
    try {
      for (const args of [
        ["delete", "--old"],
        ["listen", "--session", "nobody", "--timeout", "0"],
      ]) {
        const s = start(store, args);
        const timer = setTimeout(() => s.child.kill(), 4000);
        const r = await s.done;
        clearTimeout(timer);
        assert.notEqual(r.code, null, `${args[0]} waited for the lock`);
        assert.equal(r.stderr, "");
      }
    } finally {
      freeLock(store);
    }
  });

  test("unreadable lines are kept", async () => {
    const junk = ["{this is not json", "null", '{"no":"shape"}'];
    const open = msgEv("open", daysAgo(8));
    const store = seed([junk[0], ...finished("8", 8), junk[1], open, junk[2]]);
    assert.deepEqual(await deleteOld(store), { removed: 4 });
    assert.equal(bytes(store), toText([junk[0], junk[1], open, junk[2]]));
  });

  const removable = () => seed([...finished("8", 8), msgEv("open", daysAgo(8))]);
  const assertUntouched = (store: string, before: string) => {
    assert.equal(bytes(store), before, "old bytes intact");
    assert.deepEqual(leftovers(store), [], "no temporary file or lock left");
  };

  for (const code of ["EPERM", "EBUSY", "EACCES"]) {
    test(`a rename that always fails with ${code}: delete --old retries, exits 1, the old file is intact`, async () => {
      const store = removable();
      const before = bytes(store);
      const r = await hooked(store, ["delete", "--old"], {
        HQ_TEST_RENAME_FAILS: "always",
        HQ_TEST_RENAME_CODE: code,
      });
      assert.equal(r.code, 1, r.stdout);
      assert.equal(r.stdout, "");
      const tries = count(r.log, "rename-failed");
      assert.ok(tries >= 5 && tries <= 6, `${tries} rename attempts`);
      assertUntouched(store, before);
    });

    test(`a rename that fails twice with ${code} and then works succeeds`, async () => {
      const store = removable();
      const r = await hooked(store, ["delete", "--old"], { HQ_TEST_RENAME_FAILS: "2", HQ_TEST_RENAME_CODE: code });
      assert.equal(r.code, 0, r.stderr);
      assert.deepEqual(JSON.parse(r.stdout), { removed: 4 });
      assert.equal(count(r.log, "renamed"), 1);
      assert.deepEqual(await ids(store), ["open"]);
      assert.deepEqual(leftovers(store), []);
    });
  }

  test("listen with a failing rename warns on stderr, keeps the store and still listens", async () => {
    const store = removable();
    const before = bytes(store);
    const pending = hooked(store, ["listen", "--session", "job", "--timeout", "15"], {
      HQ_TEST_RENAME_FAILS: "always",
    });
    await sleep(1500);
    assert.equal(bytes(store), before, "old bytes intact");
    assert.equal((await run(store, ["inbox", "still here", "--session", "job"])).code, 0);
    const r = await pending;
    assert.equal(r.code, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).text, "still here");
    assert.equal(r.stdout.trim().split("\n").length, 1);
    assert.match(r.stderr, /^warning: /m);
    assert.equal(r.stderr.trim().split("\n").length, 1, r.stderr);
    assert.ok(bytes(store).startsWith(before), "nothing was removed");
    assert.deepEqual(leftovers(store), []);
  });

  test("a temporary file that cannot be written leaves the old file intact", async () => {
    const store = removable();
    const before = bytes(store);
    const d = await hooked(store, ["delete", "--old"], { HQ_TEST_TMP_WRITE_FAILS: "1" });
    assert.equal(d.code, 1);
    assert.equal(count(d.log, "tmp-failed"), 1);
    assertUntouched(store, before);
    const l = await hooked(store, ["listen", "--session", "nobody", "--timeout", "0"], {
      HQ_TEST_TMP_WRITE_FAILS: "1",
    });
    assert.equal(l.code, 2, l.stderr);
    assert.match(l.stderr, /warning: /);
    assertUntouched(store, before);
  });

  const late = () => JSON.stringify(taskEv("late", daysAgo(0)));

  test("a message appended between the check and the rename is not overwritten", async () => {
    const store = removable();
    const before = bytes(store);
    const r = await hooked(store, ["delete", "--old"], {
      HQ_TEST_CHANGE_AFTER_TMP: "append",
      HQ_TEST_APPEND_LINE: late(),
    });
    assert.equal(count(r.log, "tmp-written"), 1, "the hook did not fire");
    assert.equal(r.code, 1, r.stdout);
    assert.equal(count(r.log, "renamed"), 0);
    assert.ok(bytes(store).startsWith(before));
    assert.ok((await ids(store)).includes("late"), "the new message was lost");
    assert.deepEqual(leftovers(store), []);
  });

  test("a changed modification time alone stops the rename", async () => {
    const store = removable();
    const before = bytes(store);
    const r = await hooked(store, ["delete", "--old"], { HQ_TEST_CHANGE_AFTER_TMP: "touch" });
    assert.equal(count(r.log, "tmp-written"), 1, "the hook did not fire");
    assert.equal(r.code, 1, r.stdout);
    assert.equal(count(r.log, "renamed"), 0);
    assertUntouched(store, before);
  });

  test("a message appended between two rename attempts is not overwritten", async () => {
    const store = removable();
    const r = await hooked(store, ["delete", "--old"], {
      HQ_TEST_RENAME_FAILS: "1",
      HQ_TEST_CHANGE_ON_RENAME_FAIL: "1",
      HQ_TEST_APPEND_LINE: late(),
    });
    assert.equal(r.code, 1, r.stdout);
    assert.equal(count(r.log, "rename-failed"), 1);
    assert.equal(count(r.log, "renamed"), 0);
    assert.ok((await ids(store)).includes("late"), "the new message was lost");
    assert.deepEqual(leftovers(store), []);
  });

  test("busy lock: listen --timeout 1 warns, exits 2 within about 10 s and leaves the store unchanged", async () => {
    const store = removable();
    const before = bytes(store);
    holdLock(store);
    try {
      const t0 = Date.now();
      const s = start(store, ["listen", "--session", "nobody", "--timeout", "1"]);
      const timer = setTimeout(() => s.child.kill(), 15_000);
      const r = await s.done;
      clearTimeout(timer);
      assert.equal(r.code, 2, r.stderr);
      assert.ok(Date.now() - t0 < 12_000, `took ${Date.now() - t0} ms`);
      assert.match(r.stderr, /warning: /);
      assert.equal(r.stdout, "");
      assert.equal(bytes(store), before);
      assert.ok(fs.existsSync(`${store}.lock`), "the other process keeps its lock");
    } finally {
      freeLock(store);
    }
  });

  test("a message appended while the cleanup waits for the lock is kept", async () => {
    const store = removable();
    holdLock(store);
    const s = start(store, ["delete", "--old"]);
    await sleep(1000);
    fs.appendFileSync(store, `${late()}\n`);
    freeLock(store);
    const r = await s.done;
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(await ids(store), ["late", "open"]);
  });

  test("a task that arrives while listen waits for the cleanup lock is still taken", async () => {
    const store = removable();
    holdLock(store);
    const s = start(store, ["listen", "--session", "s", "--timeout", "10"]);
    await sleep(1000);
    fs.appendFileSync(store, `${late()}\n`);
    freeLock(store);
    const r = await s.done;
    assert.equal(r.code, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).id, "late");
  });

  test("another process cleaned while this one waited for the lock: no second rewrite", async () => {
    const store = removable();
    holdLock(store);
    const pending = hooked(store, ["delete", "--old"]);
    await sleep(1000);
    fs.writeFileSync(store, toText([msgEv("open", daysAgo(8))]));
    freeLock(store);
    const r = await pending;
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), { removed: 0 });
    assert.equal(count(r.log, "renamed"), 0);
  });

  for (const code of ["EPERM", "EBUSY"]) {
    test(`a read that fails twice with ${code} (a rename in progress) is retried`, async () => {
      const store = seed(stillOpen(1));
      const r = await hooked(store, ["list"], { HQ_TEST_READ_FAILS: "2", HQ_TEST_READ_CODE: code });
      assert.equal(count(r.log, "read-failed"), 2, "the hook did not fire twice");
      assert.equal(r.code, 0, r.stderr);
      assert.equal(r.stdout.trim().split("\n").length, 3);
    });
  }
});

describe("#129 AC9: dry run", () => {
  test("a question without choices, answered with free text, is returned by wait <id>", async () => {
    const store = newStore();
    const id = await send(store, "which name?");
    const w = start(store, ["wait", id, "--timeout", "10"]);
    await sleep(500);
    const a = await run(store, ["answer", "--from", "phone", id, "--", "call it Kettő 🎉"], {
      HQ_CHANNEL_TRUST_FROM: "1",
    });
    assert.equal(a.code, 0, a.stderr);
    const r = await w.done;
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), { id, answer: { text: "call it Kettő 🎉", from: "phone" } });
  });
});

// ---------------------------------------------------------------------------------------------------------
// #128: the next listener picks up waiting tasks of at most 24 hours; older ones are mentioned once.
// ---------------------------------------------------------------------------------------------------------

type Waiting = Full & { waited?: boolean; seenBy?: string[] };

const HOUR = 3_600_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const minutesAgo = (m: number) => ago(m * 60_000);
const hoursAgo = (h: number) => ago(h * HOUR);
const task = (id: string, at: string, extra: Ev = {}) => msgEv(id, at, { kind: "task", ...extra });
const seenEv = (id: string, session?: string): Ev => ({ type: "seen", id, session, at: ago(0) });

/** One look. Returns the printed task, or null when there was nothing (exit 2). */
async function look(store: string, args: string[] = ["--session", "s"]): Promise<Waiting | null> {
  const r = await run(store, ["listen", ...args, "--timeout", "0"]);
  if (r.code === 2) {
    assert.equal(r.stdout, "");
    return null;
  }
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout.trim().split("\n").length, 1);
  return JSON.parse(r.stdout) as Waiting;
}
const lookId = async (store: string, args?: string[]) => (await look(store, args))?.id ?? null;
const takenEvents = (store: string) => events(store).filter((e) => e.type === "taken");

/** Resolves when a listener on this store has written its presence file, so it has started. */
async function listening(store: string): Promise<void> {
  const dir = path.join(path.dirname(store), "presence");
  for (let i = 0; i < 600; i++) {
    if (fs.existsSync(dir) && fs.readdirSync(dir).some((f) => f.endsWith(".json"))) return;
    await sleep(100);
  }
  assert.fail("the listener did not start");
}

async function unreported(store: string, session = "s", args: string[] = []): Promise<Waiting[]> {
  return (await list(store, ["--open", "--unreported", "--session", session, ...args])) as Waiting[];
}
const unreportedIds = async (store: string, session = "s", args: string[] = []) =>
  (await unreported(store, session, args)).map((m) => m.id);

async function seen(store: string, session: string, idList: string[]) {
  const r = await run(store, ["seen", "--session", session, ...idList]);
  assert.equal(r.code, 0, r.stderr);
  return { ...(JSON.parse(r.stdout) as { recorded: number }), stderr: r.stderr };
}

describe("#128 AC1: waiting tasks are taken", () => {
  test("a task created 5 minutes before listen starts is taken by it, with waited: true", async () => {
    const store = seed([task("early", minutesAgo(5), { session: "s" })]);
    const m = await look(store);
    assert.equal(m?.id, "early");
    assert.equal(m?.state, "taken");
    assert.equal(m?.waited, true);
    assert.equal(takenEvents(store).length, 1);
    const stored = (await full(store))[0] as Waiting;
    assert.equal(stored.state, "taken");
    assert.ok(!("waited" in stored), "waited is only part of the listen output");
  });

  test("three waiting tasks are taken by three calls, oldest first", async () => {
    const store = seed([
      task("middle", minutesAgo(20)),
      task("newest", minutesAgo(10)),
      task("oldest", minutesAgo(30)),
    ]);
    for (const id of ["oldest", "middle", "newest"]) assert.equal(await lookId(store), id);
    assert.equal(await lookId(store), null);
  });

  test("a task that arrives while listen waits is printed with waited: false", async () => {
    const store = newStore();
    const l = start(store, ["listen", "--session", "s", "--timeout", "60"]);
    await listening(store);
    assert.equal((await run(store, ["inbox", "while waiting", "--session", "s"])).code, 0);
    const r = await l.done;
    assert.equal(r.code, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).text, "while waiting");
    assert.equal(JSON.parse(r.stdout).waited, false);
  });
});

describe("#128 AC2: the 24 hour limit", () => {
  test("a task 23 hours 59 minutes old is taken", async () => {
    const store = seed([task("almost", ago(24 * HOUR - 60_000))]);
    assert.equal(await lookId(store), "almost");
  });

  test("a task older than 24 hours, or without a valid time, is not taken and stays open", async () => {
    const store = seed([task("too-old", ago(24 * HOUR + 60_000)), task("no-time", "not a time")]);
    const before = bytes(store);
    assert.equal(await lookId(store), null);
    assert.equal(bytes(store), before);
    assert.ok((await full(store)).every((m) => m.state === "open"));
  });

  test("an old task does not block a younger one", async () => {
    const store = seed([task("too-old", hoursAgo(25)), task("young", hoursAgo(1))]);
    assert.equal(await lookId(store), "young");
    assert.equal(await lookId(store), null);
  });
});

describe("#128 AC3: exactly once", () => {
  test("20 listeners started together on 20 waiting tasks print every task exactly once", async () => {
    const all = Array.from({ length: 20 }, (_, i) => `t${i}`);
    const store = seed(all.map((id, i) => task(id, minutesAgo(40 - i), { session: "" })));
    const results = await Promise.all(all.map((_, i) => look(store, ["--session", `job ${i}`])));
    assert.deepEqual(results.map((m) => m?.id ?? "none").sort(), [...all].sort());
    assert.deepEqual(
      takenEvents(store)
        .map((e) => e.id)
        .sort(),
      [...all].sort(),
    );
  });

  test("5 listeners on one waiting task: one gets it", async () => {
    const store = seed([task("only", minutesAgo(5), { session: "" })]);
    const results = await Promise.all(Array.from({ length: 5 }, (_, i) => look(store, ["--session", `job ${i}`])));
    assert.deepEqual(
      results.filter(Boolean).map((m) => m?.id),
      ["only"],
    );
    assert.equal(takenEvents(store).length, 1);
  });

  test("the choice is made again under the lock: a task taken meanwhile is skipped for the next one", async () => {
    const store = seed([task("first", minutesAgo(10)), task("second", minutesAgo(5))]);
    holdLock(store);
    const l = start(store, ["listen", "--session", "s", "--timeout", "30"]);
    try {
      await listening(store);
      await sleep(500);
      fs.appendFileSync(store, `${JSON.stringify(takenEv("first", ago(0)))}\n`);
    } finally {
      freeLock(store);
    }
    const r = await l.done;
    assert.equal(r.code, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).id, "second");
  });

  test("another listener's taken event that comes first: the task is not printed", async () => {
    const store = seed([task("raced", minutesAgo(5))]);
    const hook = pathToFileURL(path.join(REPO, "tests", "tools", "fixtures", "taken-first.ts")).href;
    const log = `${store}.hooklog`;
    const child = spawn(process.execPath, ["--import", hook, RELAY, "listen", "--session", "s", "--timeout", "0"], {
      env: childEnv(store, { HQ_TEST_HOOK_LOG: log }),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    child.stdout.on("data", (d: Buffer) => {
      stdout += d.toString("utf8");
    });
    const code = await new Promise<number | null>((res) => child.on("close", res));
    assert.ok(fs.existsSync(log), "the listener did not try to take the waiting task");
    assert.equal(stdout, "");
    assert.equal(code, 2);
  });
});

describe("#128 AC4: which tasks fit", () => {
  test("--account P takes account P and no account, never account C", async () => {
    const store = seed([
      task("for-c", minutesAgo(30), { account: "C" }),
      task("for-none", minutesAgo(20)),
      task("for-p", minutesAgo(10), { account: "P" }),
    ]);
    const args = ["--session", "s", "--account", "P"];
    assert.equal(await lookId(store, args), "for-none");
    assert.equal(await lookId(store, args), "for-p");
    assert.equal(await lookId(store, args), null);
    assert.equal((await full(store)).find((m) => m.id === "for-c")?.state, "open");
  });

  test("another session name's task is not taken; the own name is compared loosely; no session fits", async () => {
    const store = seed([
      task("other", minutesAgo(30), { session: "Project L" }),
      task("own", minutesAgo(20), { session: "  project   c (x)" }),
      task("nobody", minutesAgo(10), { session: "" }),
    ]);
    const args = ["--session", "Project C"];
    assert.equal(await lookId(store, args), "own");
    assert.equal(await lookId(store, args), "nobody");
    assert.equal(await lookId(store, args), null);
  });

  test("a listener without --session takes an older task only if it has no session", async () => {
    const store = seed([task("has-session", minutesAgo(30)), task("free", minutesAgo(20), { session: "" })]);
    assert.equal(await lookId(store, []), "free");
    assert.equal(await lookId(store, []), null);
    assert.equal(await lookId(store, ["--account", "P"]), null);
  });

  test("a listener without --session still takes a phone task for a session created after its start", async () => {
    const store = seed([task("older", minutesAgo(30), { from: "phone" })]);
    const l = start(store, ["listen", "--timeout", "4"]);
    // without a session the listener also writes a presence file
    await listening(store);
    const r0 = await run(store, ["inbox", "newer", "--from", "phone", "--session", "s"], {
      HQ_CHANNEL_TRUST_FROM: "1",
    });
    assert.equal(r0.code, 0, r0.stderr);
    const r = await l.done;
    assert.equal(r.code, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).text, "newer");
    assert.equal(JSON.parse(r.stdout).waited, false);
  });
});

describe("#128 AC5: a task is handed out at most once", () => {
  test("taken, answered and deleted tasks are never taken", async () => {
    const store = seed([
      task("taken", minutesAgo(50)),
      takenEv("taken", minutesAgo(49)),
      task("answered", minutesAgo(40)),
      answerEv("answered", minutesAgo(39)),
      task("deleted", minutesAgo(30)),
      deletedEv("deleted", minutesAgo(29)),
      task("open", minutesAgo(20)),
    ]);
    assert.equal(await lookId(store), "open");
    assert.equal(await lookId(store), null);
  });

  test("after the taking listener was killed the task is not taken again", async () => {
    const store = seed([task("once", minutesAgo(5))]);
    const l = start(store, ["listen", "--session", "s", "--timeout", "30"]);
    l.child.stdout.once("data", () => l.child.kill("SIGKILL"));
    const r = await l.done;
    assert.notEqual(r.stdout, "", "the waiting task was not taken");
    assert.equal(JSON.parse(r.stdout).id, "once");
    assert.equal(await lookId(store), null);
    assert.equal((await full(store))[0].state, "taken");
  });
});

describe("#128 AC6: a waiting machine task", () => {
  test("is printed with from: machine", async () => {
    const store = seed([task("m", hoursAgo(3), { from: "machine" })]);
    const m = await look(store);
    assert.equal(m?.from, "machine");
    assert.equal(m?.waited, true);
  });
});

describe("#128 AC7: tasks older than 24 hours are mentioned once per session name", () => {
  const mixed = () =>
    seed([
      task("old-own", hoursAgo(30), { session: "Project C" }),
      task("old-free", hoursAgo(26), { session: "" }),
      task("old-other", hoursAgo(26), { session: "Project L" }),
      task("old-c", hoursAgo(26), { session: "", account: "C" }),
      task("old-p", hoursAgo(26), { session: "", account: "P" }),
      task("young", hoursAgo(1), { session: "" }),
      task("old-taken", hoursAgo(26), { session: "" }),
      takenEv("old-taken", hoursAgo(25)),
      msgEv("old-question", hoursAgo(26), { session: "Project C" }),
      task("old-notime", "not a time", { session: "" }),
    ]);

  test("list --unreported prints the fitting open tasks older than 24 hours, in store order, read only", async () => {
    const store = mixed();
    const before = bytes(store);
    assert.deepEqual(await unreportedIds(store, "Project C", ["--account", "C"]), [
      "old-own",
      "old-free",
      "old-c",
      "old-notime",
    ]);
    assert.equal(bytes(store), before);
    const first = (await unreported(store, "Project C"))[0];
    assert.equal(first.text, "old-own");
    assert.equal(first.from, "machine");
    assert.equal(first.state, "open");
  });

  test("once recorded by seen it is not listed again for that name, however it is written, after restarts", async () => {
    const store = seed([task("a", hoursAgo(30), { session: "" }), task("b", hoursAgo(26), { session: "" })]);
    assert.deepEqual(await unreportedIds(store, "Project C"), ["a", "b"]);
    assert.equal((await seen(store, "Project C", ["a", "b"])).recorded, 2);
    assert.deepEqual(await unreportedIds(store, "Project C"), []);
    assert.deepEqual(await unreportedIds(store, "  project   c (laptop)"), []);
    assert.equal(await lookId(store, ["--session", "Project C"]), null);
    assert.equal((await run(store, ["delete", "--old"])).code, 0);
    assert.deepEqual(await unreportedIds(store, "Project C"), []);
  });

  test("another session name is told its own once", async () => {
    const store = seed([task("a", hoursAgo(30), { session: "" })]);
    await seen(store, "Project C", ["a"]);
    assert.deepEqual(await unreportedIds(store, "Other P"), ["a"]);
    await seen(store, "Other P", ["a"]);
    assert.deepEqual(await unreportedIds(store, "Other P"), []);
    assert.deepEqual(((await full(store))[0] as Waiting).seenBy, ["Project C", "Other P"]);
  });

  test("seen writes one event per message with session name and time, and changes no state", async () => {
    const store = seed([task("a", hoursAgo(30)), task("b", hoursAgo(26))]);
    const t0 = Date.now();
    assert.equal((await seen(store, "  s  ", ["a", "b", "a"])).recorded, 2);
    const added = events(store).filter((e) => e.type === "seen");
    assert.deepEqual(
      added.map((e) => [e.id, e.session]),
      [
        ["a", "s"],
        ["b", "s"],
      ],
    );
    for (const e of added) {
      assert.ok(Date.parse(e.at as string) >= t0 - 1000, `at: ${e.at}`);
      assert.ok(!("v" in e));
    }
    const open = (await full(store, ["--open"])) as Waiting[];
    assert.deepEqual(
      open.map((m) => [m.id, m.state, m.seen, m.seenBy]),
      [
        ["a", "open", true, ["s"]],
        ["b", "open", true, ["s"]],
      ],
    );
  });

  test("recording twice changes nothing", async () => {
    const store = seed([task("a", hoursAgo(30))]);
    await seen(store, "s", ["a"]);
    const before = bytes(store);
    assert.equal((await seen(store, "S", ["a"])).recorded, 0);
    assert.equal(bytes(store), before);
  });

  test("two seen calls at the same time record each message once", async () => {
    const store = seed([task("a", hoursAgo(30)), task("b", hoursAgo(30))]);
    const [x, y] = await Promise.all([seen(store, "s", ["a", "b"]), seen(store, "s", ["a", "b"])]);
    assert.equal(x.recorded + y.recorded, 2);
    assert.equal(events(store).filter((e) => e.type === "seen").length, 2);
  });

  test("an unknown id is skipped with a note on stderr, the others are recorded", async () => {
    const store = seed([task("a", hoursAgo(30))]);
    const r = await seen(store, "s", ["nope", "a"]);
    assert.equal(r.recorded, 1);
    assert.match(r.stderr, /no message with id nope/);
    assert.deepEqual(await unreportedIds(store), []);
  });

  test("a seen event without a session sets only seen", async () => {
    const store = seed([task("a", hoursAgo(30)), seenEv("a")]);
    const m = (await full(store))[0] as Waiting;
    assert.equal(m.seen, true);
    assert.deepEqual(m.seenBy, []);
    assert.deepEqual(await unreportedIds(store), ["a"]);
  });

  for (const [name, args] of [
    ["list --unreported without --session", ["list", "--open", "--unreported"]],
    ["list --unreported with a blank --session", ["list", "--unreported", "--session", "  "]],
    ["seen without --session", ["seen", "a"]],
    ["seen with a blank --session", ["seen", "--session", " ", "a"]],
    ["seen without an id", ["seen", "--session", "s"]],
    ["--unreported with listen", ["listen", "--unreported", "--session", "s", "--timeout", "0"]],
  ] as [string, string[]][]) {
    test(`${name}: exit 1, nothing written`, async () => {
      const store = seed([task("a", hoursAgo(30))]);
      const before = bytes(store);
      const r = await run(store, args);
      assert.equal(r.code, 1, r.stdout);
      assert.equal(r.stdout, "");
      assert.doesNotMatch(r.stderr, /unknown (option|command)/);
      assert.equal(bytes(store), before);
    });
  }
});

describe("#128 AC8: empty, missing and large stores", () => {
  test("missing store: --unreported prints nothing and seen records nothing; no file or folder", async () => {
    const store = newStore();
    const l = await run(store, ["list", "--open", "--unreported", "--session", "s"]);
    assert.equal(l.code, 0, l.stderr);
    assert.equal(l.stdout, "");
    assert.equal((await seen(store, "s", ["nope"])).recorded, 0);
    assert.equal(fs.existsSync(path.dirname(store)), false);
  });

  test("empty store: --unreported prints nothing, exit 0", async () => {
    const store = seed([]);
    assert.deepEqual(await unreported(store), []);
    assert.equal(bytes(store), "");
  });

  // The 2 s limit of one listen on this store is measured by npm run test:perf.
  test("5,000 messages with 1,000 waiting tasks: one listen takes the oldest fresh one", async () => {
    const evs: Ev[] = [];
    for (let i = 0; i < 4000; i++) evs.push(noticeEv(`n${i}`, hoursAgo(2)));
    for (let i = 0; i < 1000; i++) evs.push(task(`w${i}`, minutesAgo(1000 - i)));
    const store = seed(evs);
    assert.equal(await lookId(store), "w0");
    assert.equal(takenEvents(store).length, 1);
  });

  test("1,000 old tasks are all listed, and 100 ids are recorded by one seen call", async () => {
    const all = Array.from({ length: 1000 }, (_, i) => `o${i}`);
    const store = seed(all.map((id) => task(id, hoursAgo(30))));
    assert.deepEqual(await unreportedIds(store), all);
    assert.equal((await seen(store, "s", all.slice(0, 100))).recorded, 100);
    assert.deepEqual(await unreportedIds(store), all.slice(100));
  });
});

describe("#128 AC9: --help", () => {
  test("names --unreported and the seen command, and no longer only new tasks", async () => {
    const r = await run(newStore(), ["--help"]);
    assert.match(r.stderr, /--unreported/);
    assert.match(r.stderr, /^\s+seen --session <name> <id>/m);
    assert.match(r.stderr, /24 hours/);
    assert.doesNotMatch(r.stderr, /Wait for a new incoming task/);
  });
});
