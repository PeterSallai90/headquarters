// Channel relay CLI (#110): a local message store so Claude sessions and the owner's phone can talk.
// Run: node tools/channel/relay.ts <command> ...   (TypeScript run directly by Node; node: modules only, D9)
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { completeLines, type Ev, fold, type Msg, storePath } from "./store.ts";

const HELP = `Headquarters channel relay

Usage: node tools/channel/relay.ts <command> ...

Commands
  send "<text>" --session <name> [--choice X ...]   Ask a question (max 6 choices). Prints {"id":"..."}.
  wait <id> [--timeout <seconds>]                   Wait for the answer. Prints {"id","answer":{"text","from"}}.
  listen [--session <name>] [--account C|P|L] [--timeout <seconds>]
                                                    Wait for a new incoming task, take it, print the message.
  list [--open]                                     Print one message per line (JSON lines).
  answer <id> "<text>" [--from phone|voice]         Record the answer (the first answer wins).
  answer --stdin [--from phone|voice] -- <id>       The same, the text is all of standard input.
  inbox "<text>" [--from phone|voice] [--session <name>] [--account C|P|L]
                                                    Create a new incoming task message.
  inbox --stdin [--from phone|voice] [--session <name>] [--account C|P|L]
                                                    The same, the text is all of standard input.
  delete <id>                                       Mark a message deleted.
  delete --old                                      Remove answered/deleted messages older than 7 days.

Text from other people or machines: put it after a bare -- (for example: send --session s -- "<text>"),
so that text starting with -- is never read as an option.
--stdin (inbox and answer only): the text is all of standard input, strict UTF-8, at most 100 KB; it cannot
be combined with a text on the command line. Use it for long text (a Windows command line is limited) and
so the text never shows in the process list.

Output: stdout is exactly one JSON value (JSON lines for list); notes go to stderr.
Exit codes: 0 ok, 1 error or refused, 2 timeout (nothing arrived).

Store: HQ_CHANNEL_STORE (default <home>/.headquarters/channel/store.jsonl), one JSON event per line.

Origin (--from): every message and answer carries from = phone | machine | voice. --from is honoured
only when the environment variable HQ_CHANNEL_TRUST_FROM=1 is set (only the relay sets it); otherwise
send, answer and inbox always record "machine", whatever --from says. This is a convention for the
rules that treat machine text as data, not a security boundary against the local user.
`;

const MAX_TEXT_BYTES = 102_400;
const MAX_CHOICES = 6;
const STALE_LOCK_MS = 30_000;
const LOCK_GIVE_UP_MS = 60_000;
const OLD_MS = 7 * 86_400_000;
const POLL_MS = 200;
const ORIGINS = ["phone", "machine", "voice"];
const ACCOUNTS = ["C", "P", "L"];

class Fail extends Error {}

const trusted = (): boolean => process.env.HQ_CHANNEL_TRUST_FROM === "1";
const nowIso = (): string => new Date().toISOString();
const sleepSync = (ms: number): void => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

function normSession(s: string): string {
  return s
    .trim()
    .replace(/\s*\([^)]*\)$/, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function readLines(file: string): string[] {
  let raw: Buffer;
  try {
    raw = fs.readFileSync(file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Fail(`cannot read the store: ${(e as Error).message}`);
  }
  return completeLines(raw).lines; // an unterminated last line is a write in progress and is ignored
}

let warnedCorrupt = false;
function load(file: string): Map<string, Msg> {
  const { msgs, corrupt } = fold(readLines(file));
  if (corrupt > 0 && !warnedCorrupt) {
    warnedCorrupt = true;
    process.stderr.write(`warning: skipped ${corrupt} unreadable line(s) in the store\n`);
  }
  return msgs;
}

function withLock<T>(file: string, fn: () => T): T {
  const lock = `${file}.lock`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
  } catch (e) {
    throw new Fail(`cannot create the store folder: ${(e as Error).message}`);
  }
  const t0 = Date.now();
  let noLockRetries = 0;
  for (;;) {
    try {
      const fd = fs.openSync(lock, "wx");
      fs.writeSync(fd, String(process.pid));
      fs.closeSync(fd);
      break;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== "EEXIST" && !(code === "EPERM" && process.platform === "win32"))
        throw new Fail(`cannot write the store: ${(e as Error).message}`);
      try {
        const age = Date.now() - fs.statSync(lock).mtimeMs;
        noLockRetries = 0; // a lock file exists, so this is a busy lock, not a denied folder
        if (age > STALE_LOCK_MS) {
          const aside = `${lock}.stale-${process.pid}`;
          fs.renameSync(lock, aside); // only one process wins this rename
          if (Date.now() - fs.statSync(aside).mtimeMs <= STALE_LOCK_MS) {
            // we moved a fresh lock that someone else just created: put it back
            try {
              fs.linkSync(aside, lock); // fails with EEXIST if a third process took the lock meanwhile
            } catch {
              /* theirs stays */
            }
            fs.rmSync(aside, { force: true });
            continue;
          }
          fs.rmSync(aside, { force: true });
          continue;
        }
      } catch (e2) {
        const c2 = (e2 as NodeJS.ErrnoException).code;
        if (c2 !== "ENOENT") throw new Fail(`cannot write the store: ${(e2 as Error).message}`);
        if (code === "EPERM") {
          // no lock file exists, so the folder really denies writes (not a busy lock)
          if (++noLockRetries > 10) throw new Fail(`cannot write the store: ${(e as Error).message}`);
          sleepSync(50);
        }
        continue; // lock vanished (another process made progress)
      }
      if (Date.now() - t0 > LOCK_GIVE_UP_MS) throw new Fail("the store is locked by another process; try again");
      sleepSync(25 + Math.floor(Math.random() * 40));
    }
  }
  try {
    return fn();
  } finally {
    fs.rmSync(lock, { force: true });
  }
}

function append(file: string, events: Record<string, unknown>[]): void {
  try {
    let prefix = "";
    try {
      const size = fs.statSync(file).size;
      if (size > 0) {
        const fd = fs.openSync(file, "r");
        try {
          const b = Buffer.alloc(1);
          fs.readSync(fd, b, 0, 1, size - 1);
          if (b[0] !== 0x0a) prefix = "\n"; // a crashed writer left a half line
        } finally {
          fs.closeSync(fd);
        }
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    fs.appendFileSync(file, prefix + events.map((e) => `${JSON.stringify(e)}\n`).join(""), "utf8");
  } catch (e) {
    throw new Fail(`cannot write the store: ${(e as Error).message}`);
  }
}

interface Args {
  stdinText?: string;
  pos: string[];
  opt: Map<string, string[]>;
  flags: Set<string>;
}
function parseArgs(argv: string[]): Args {
  const valued = new Set(["session", "choice", "timeout", "account", "from"]);
  const known = new Set([...valued, "open", "old", "stdin"]);
  const a: Args = { pos: [], opt: new Map(), flags: new Set() };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === "--") {
      a.pos.push(...argv.slice(i + 1));
      break;
    }
    if (!t.startsWith("--") || t.length === 2) {
      a.pos.push(t);
      continue;
    }
    const name = t.slice(2);
    if (!known.has(name)) throw new Fail(`unknown option ${t}`);
    if (!valued.has(name)) {
      a.flags.add(name);
      continue;
    }
    i += 1;
    if (i >= argv.length) throw new Fail(`option ${t} needs a value`);
    a.opt.set(name, [...(a.opt.get(name) ?? []), argv[i]]);
  }
  return a;
}
const one = (a: Args, n: string): string | undefined => a.opt.get(n)?.at(-1);

function checkText(text: string | undefined, what: string): string {
  if (text === undefined) throw new Fail(`missing ${what}`);
  if (Buffer.byteLength(text, "utf8") > MAX_TEXT_BYTES) throw new Fail(`${what} is longer than 100 KB`);
  return text;
}
// The text of inbox/answer: from the command line (position `at`) or, with --stdin, all of standard input.
function textArg(a: Args, at: number, what: string): string {
  if (a.flags.has("stdin")) {
    if (a.pos[at] !== undefined) throw new Fail("give the text either on the command line or with --stdin, not both");
    return checkText(a.stdinText, what);
  }
  return checkText(a.pos[at], what);
}
function origin(a: Args): string {
  const v = one(a, "from");
  if (!trusted() || v === undefined) return "machine";
  if (!ORIGINS.includes(v)) throw new Fail("--from must be phone, machine or voice");
  return v;
}
function account(a: Args): string | null {
  const v = one(a, "account");
  if (v === undefined) return null;
  if (!ACCOUNTS.includes(v)) throw new Fail("--account must be C, P or L");
  return v;
}
function timeoutMs(a: Args): number | null {
  const v = one(a, "timeout");
  if (v === undefined) return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new Fail("--timeout must be a number of seconds");
  return n * 1000;
}
const out = (v: unknown): void => {
  process.stdout.write(`${JSON.stringify(v)}\n`);
};

function newMessage(a: Args, text: string, kind: "question" | "task", session: string, choices: string[]) {
  return {
    type: "message",
    id: randomUUID(),
    session,
    account: account(a),
    text,
    choices,
    from: origin(a),
    created: nowIso(),
    kind,
  };
}

function poll<T>(a: Args, probe: () => T | undefined): T | null {
  const limit = timeoutMs(a);
  const t0 = Date.now();
  for (;;) {
    const r = probe();
    if (r !== undefined) return r;
    if (limit !== null && Date.now() - t0 >= limit) return null;
    sleepSync(limit === null ? POLL_MS : Math.max(1, Math.min(POLL_MS, limit - (Date.now() - t0))));
  }
}

function cmdSend(a: Args, file: string): number {
  const text = checkText(a.pos[1], "text");
  const session = one(a, "session");
  if (!session?.trim()) throw new Fail("send needs --session <name>");
  const choices = a.opt.get("choice") ?? [];
  if (choices.length > MAX_CHOICES) throw new Fail(`at most ${MAX_CHOICES} choices`);
  const ev = newMessage(a, text, "question", session, choices);
  withLock(file, () => {
    if (choices.length > 0) {
      const key = normSession(session);
      for (const m of load(file).values())
        if (m.state === "open" && m.choices.length > 0 && normSession(m.session) === key)
          throw new Fail("this session already has an open question with choices; answer or delete it first");
    }
    append(file, [ev]);
  });
  out({ id: ev.id });
  return 0;
}

function cmdWait(a: Args, file: string): number {
  const id = a.pos[1];
  if (!id) throw new Fail("wait needs an id");
  timeoutMs(a);
  const m = poll(a, () => {
    const msg = load(file).get(id);
    if (!msg) throw new Fail(`no message with id ${id}`);
    if (msg.state === "deleted") throw new Fail("the message was deleted");
    return msg.answer ? msg : undefined;
  });
  if (!m?.answer) return 2;
  out({ id, answer: { text: m.answer.text, from: m.answer.from } });
  return 0;
}

function incoming(m: Msg): boolean {
  return m.kind === "task" || (m.kind === undefined && m.from !== "machine");
}

function cmdListen(a: Args, file: string): number {
  const startMs = Date.now() - process.uptime() * 1000;
  const session = one(a, "session");
  const key = session === undefined ? null : normSession(session);
  const acc = account(a);
  timeoutMs(a);
  const quiet = new Set<string>();
  const m = poll(a, () => {
    const found = [...load(file).values()].find(
      (x) =>
        x.state === "open" &&
        incoming(x) &&
        Date.parse(x.created) >= startMs &&
        (acc === null || x.account === acc) &&
        (key === null
          ? x.from === "phone" || x.from === "voice" || x.session === ""
          : x.session === "" || normSession(x.session) === key) &&
        !quiet.has(x.id),
    );
    if (!found) return undefined;
    const taken = withLock(file, () => {
      const cur = load(file).get(found.id);
      if (cur?.state !== "open") return null;
      const by = `listener-${process.pid}`;
      append(file, [{ type: "taken", id: cur.id, by, at: nowIso() }]);
      return { ...cur, state: "taken", takenBy: by };
    });
    if (!taken) quiet.add(found.id);
    return taken ?? undefined;
  });
  if (!m) return 2;
  out(m);
  return 0;
}

function cmdList(a: Args, file: string): number {
  const all = [...load(file).values()].filter((m) => !a.flags.has("open") || m.state === "open");
  if (all.length > 0) process.stdout.write(`${all.map((m) => JSON.stringify(m)).join("\n")}\n`);
  return 0;
}

function cmdAnswer(a: Args, file: string): number {
  const id = a.pos[1];
  if (!id) throw new Fail("answer needs an id");
  const text = textArg(a, 2, "answer text");
  const from = origin(a);
  withLock(file, () => {
    const m = load(file).get(id);
    if (!m) throw new Fail(`no message with id ${id}`);
    if (m.state === "answered") throw new Fail("this message already has an answer; the first answer stays");
    if (m.state === "deleted") throw new Fail("this message was deleted");
    append(file, [{ type: "answer", id, text, from, at: nowIso() }]);
  });
  out({ id });
  return 0;
}

function cmdInbox(a: Args, file: string): number {
  const text = textArg(a, 1, "text");
  const ev = newMessage(a, text, "task", one(a, "session") ?? "", []);
  withLock(file, () => append(file, [ev]));
  out({ id: ev.id });
  return 0;
}

function cmdDelete(a: Args, file: string): number {
  if (a.flags.has("old")) {
    let removed = 0;
    withLock(file, () => {
      const lines = readLines(file);
      const { msgs } = fold(lines);
      const last = new Map<string, number>();
      for (const line of lines) {
        try {
          const ev = JSON.parse(line) as Ev;
          const t = Date.parse(String(ev.created ?? ev.at ?? ""));
          if (Number.isFinite(t)) last.set(ev.id, Math.max(last.get(ev.id) ?? 0, t));
        } catch {}
      }
      const drop = new Set<string>();
      for (const m of msgs.values())
        if ((m.state === "answered" || m.state === "deleted") && Date.now() - (last.get(m.id) ?? Date.now()) > OLD_MS)
          drop.add(m.id);
      removed = drop.size;
      if (removed === 0) return;
      const keep = lines.filter((line) => {
        try {
          return !drop.has((JSON.parse(line) as Ev).id);
        } catch {
          return true;
        }
      });
      const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.tmp`);
      try {
        fs.writeFileSync(tmp, keep.length > 0 ? `${keep.join("\n")}\n` : "", "utf8");
        fs.renameSync(tmp, file);
      } catch (e) {
        fs.rmSync(tmp, { force: true });
        throw new Fail(`cannot rewrite the store: ${(e as Error).message}`);
      }
    });
    out({ removed });
    return 0;
  }
  const id = a.pos[1];
  if (!id) throw new Fail("delete needs an id or --old");
  withLock(file, () => {
    const m = load(file).get(id);
    if (!m) throw new Fail(`no message with id ${id}`);
    if (m.state !== "deleted") append(file, [{ type: "deleted", id, at: nowIso() }]);
  });
  out({ id });
  return 0;
}

// All of standard input, strict UTF-8, at most MAX_TEXT_BYTES. An async loop (not readFileSync(0), which can
// fail with EAGAIN on pipes). Stops reading after one byte over the limit.
async function readStdinText(): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of process.stdin) {
    chunks.push(chunk as Buffer);
    total += (chunk as Buffer).length;
    if (total > MAX_TEXT_BYTES) throw new Fail("the text on standard input is longer than 100 KB");
  }
  try {
    // ignoreBOM: keep a leading BOM as part of the text instead of dropping it silently
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks));
  } catch {
    throw new Fail("standard input is not valid UTF-8");
  }
}

async function main(argv: string[]): Promise<number> {
  const cmd = argv[0];
  if (cmd === undefined || cmd === "help" || cmd === "--help" || cmd === "-h") {
    process.stderr.write(HELP);
    return cmd === undefined ? 1 : 0;
  }
  const a = parseArgs(argv);
  const file = storePath();
  const cmds: Record<string, (a: Args, f: string) => number> = {
    send: cmdSend,
    wait: cmdWait,
    listen: cmdListen,
    list: cmdList,
    answer: cmdAnswer,
    inbox: cmdInbox,
    delete: cmdDelete,
  };
  const fn = cmds[cmd];
  if (!fn) throw new Fail(`unknown command "${cmd}" (run with --help)`);
  if (a.flags.has("stdin")) {
    if (cmd !== "inbox" && cmd !== "answer") throw new Fail("--stdin works only with inbox and answer");
    // refuse a positional text before reading, so a forgotten pipe never waits
    if (a.pos[cmd === "inbox" ? 1 : 2] !== undefined) textArg(a, cmd === "inbox" ? 1 : 2, "text");
    a.stdinText = await readStdinText();
  }
  return fn(a, file);
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (e) {
  process.stderr.write(`error: ${e instanceof Fail ? e.message : (e as Error).message}\n`);
  process.exitCode = 1;
}
