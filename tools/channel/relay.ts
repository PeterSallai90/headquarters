// Channel relay CLI (#110): a local message store so Claude sessions and the owner's phone can talk.
// Run: node tools/channel/relay.ts <command> ...   (TypeScript run directly by Node; node: modules only, D9)
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { cleanPresence, createReader, createWriter, heartbeatMs, presenceDir, staleMs } from "./presence.ts";
import { shutdownWatch } from "./shutdown.ts";
import { isStartId, isStopped, markHeard } from "./starter-records.ts";
import { completeLines, dropOld, fold, isFreshTask, isTask, type Msg, normSession, storePath } from "./store.ts";

const HELP = `Headquarters channel relay

Usage: node tools/channel/relay.ts <command> ...

Commands
  send "<text>" --session <name> [--choice X ...]   Ask a question (max 6 choices). Prints {"id":"..."}.
  send --notice "<text>" --session <name>           Tell something that needs no answer. Prints {"id":"..."}.
  wait <id> [--timeout <seconds>]                   Wait for the answer. Prints {"id","answer":{"text","from"}}.
  listen [--session <name>] [--account C|P|L] [--start-id <id>] [--timeout <seconds>]
                                                    Take the oldest open incoming task that fits and is at most
                                                    24 hours old, or wait for one; print the message.
                                                    When the PC shuts down soon: exit 3, no task taken.
  list [--open]                                     Print one message per line (JSON lines).
  list --unreported --session <name> [--account C|P|L]
                                                    Print the open tasks older than 24 hours that fit and were not
                                                    yet told to this session name. Changes nothing.
  seen --session <name> <id> [<id> ...]             Record that this session name was told about these messages.
                                                    Prints {"recorded":<number>}.
  answer <id> "<text>" [--from phone|voice]         Record the answer (the first answer wins).
  answer --stdin [--from phone|voice] -- <id>       The same, the text is all of standard input.
  inbox "<text>" [--from phone|voice] [--session <name>] [--account C|P|L]
                                                    Create a new incoming task message.
  inbox --stdin [--from phone|voice] [--session <name>] [--account C|P|L]
                                                    The same, the text is all of standard input.
  delete <id>                                       Mark a message deleted.
  delete --old                                      Remove answered, deleted, taken and notice messages that
                                                    are older than 7 days. listen does the same when it starts.
                                                    Both also remove presence files left by a crash.

--account X: takes tasks for account X and tasks without an account, never another account's. Without
--account: tasks for any account.

Waiting tasks: listen also takes tasks created before it started, oldest first, one per call. --session X
takes tasks for X and tasks without a session. A listener without --session takes a task from before its start
only if it has no session. A taken task is never handed out again, also when the listener dies. The printed
message has "waited": true when it was created before the listener started. A task older than 24 hours is
never taken; list --unreported and seen are for telling about it once.

Kinds: a question (send) stays open until it is answered or deleted; a notice (send --notice) is closed from
the start, so wait and answer refuse it; a task (inbox) is open until a listener takes it.

Text from other people or machines: put it after a bare -- (for example: send --session s -- "<text>"),
so that text starting with -- is never read as an option.

One listener per session: listen --session is refused (exit 1, "already listening") while a listener with
the same name runs. Names are compared without case, extra spaces and a trailing part in brackets. Without
--session there is no limit. listen --timeout 0 is one look: it obeys the rule and writes no presence file.
Presence: while listen runs it writes a heartbeat every 30 seconds to its own file in presence/ next to the
store, and removes it when it ends. A session or account is "listening" while such a listener runs and beat
within the last 90 seconds, else "stored, nobody listening" (GET /presence of relay-server.ts). Readers
watch a counter move; the time written in the file is never read, so a changed clock does not matter.
Settings for tests only: HQ_CHANNEL_HEARTBEAT_SECONDS (default 30) and HQ_CHANNEL_STALE_SECONDS (default 90,
must be greater than the heartbeat).

Channel starter: a session started from the phone takes its session name, account and the full relay command
from its start message (docs/channel-starter.md). The first run of its listener is noted next to the store.
The command there has --start-id <id> (the id of that start; other commands ignore it). Once the starter has
stopped that session, its listener ends with exit 1 and takes no task: do not start it again.

--stdin (inbox and answer only): the text is all of standard input, strict UTF-8, at most 100 KB; it cannot
be combined with a text on the command line. Use it for long text (a Windows command line is limited) and
so the text never shows in the process list.

Output: stdout is exactly one JSON value (JSON lines for list); notes go to stderr.
Exit codes: 0 ok, 1 error or refused, 2 timeout (nothing arrived), 3 the PC shuts down soon (listen only).

Shutdown signal: on a night before a work day, from the night guard's wrap-up time on, listen ends with exit 3 and
prints {"signal":"shutdown","shutdown":"HH:MM","text":"PC shuts down soon, leave a resumable state"}. It takes
no task and stores nothing. Times and days: the settings of tools/night-guard/night-guard.ts.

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
const CLEANUP_LOCK_WAIT_MS = 5_000; // the cleanup of listen: listening matters more
const CLAIM_LOCK_WAIT_MS = 5_000; // the one-listener check of listen: the same
const END_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"] as const; // SIGHUP: the window was closed
const TRIES = 5; // for reads and renames that collide on Windows
const RETRY_MS = 50;
const NOTICE_NO_ANSWER = "this is a notice; it takes no answer";
const STOPPED = "this session was stopped by the channel starter; do not start its listener again";
const POLL_MS = 200;
const ORIGINS = ["phone", "machine", "voice"];
const ACCOUNTS = ["C", "P", "L"];

class Fail extends Error {}

const trusted = (): boolean => process.env.HQ_CHANNEL_TRUST_FROM === "1";
const nowIso = (): string => new Date().toISOString();
const sleepSync = (ms: number): void => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

// Runs fn again after a short pause while it fails with one of these codes, TRIES times in total.
function retry<T>(codes: string[], fn: () => T): T {
  for (let attempt = 1; ; attempt++) {
    try {
      return fn();
    } catch (e) {
      if (attempt >= TRIES || !codes.includes((e as NodeJS.ErrnoException).code ?? "")) throw e;
      sleepSync(RETRY_MS);
    }
  }
}

function readLines(file: string): string[] {
  let raw: Buffer;
  try {
    // on Windows a read can fail while the cleanup renames the new file over the old one
    raw = retry(["EPERM", "EBUSY"], () => fs.readFileSync(file));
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

function withLock<T>(file: string, fn: () => T, giveUpMs = LOCK_GIVE_UP_MS): T {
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
      if (Date.now() - t0 > giveUpMs) throw new Fail("the store is locked by another process; try again");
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

// Removes old finished messages (dropOld) and returns how many. It runs unattended next to other writers, so
// it rewrites only when there is something to remove, and never over a store that changed since it was read.
function cleanup(file: string, lockWaitMs: number): number {
  // without the lock first: nothing to remove (also an empty or missing store) means no lock and no write
  if (dropOld(readLines(file), Date.now()).removed === 0) return 0;
  return withLock(
    file,
    () => {
      const stamp = (): string => {
        const st = fs.statSync(file, { throwIfNoEntry: false });
        return st ? `${st.size}:${st.mtimeMs}` : "none";
      };
      const before = stamp();
      const { keep, removed } = dropOld(readLines(file), Date.now());
      if (removed === 0) return 0; // another process cleaned meanwhile
      const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.tmp`);
      try {
        // flush: the PC may be switched off right after
        fs.writeFileSync(tmp, keep.length > 0 ? `${keep.join("\n")}\n` : "", { encoding: "utf8", flush: true });
        retry(["EPERM", "EBUSY", "EACCES"], () => {
          // our lock can be broken as stale (PC standby): then newer messages may be in the store
          if (stamp() !== before) throw new Error("it changed during the cleanup; try again");
          fs.renameSync(tmp, file);
        });
      } catch (e) {
        fs.rmSync(tmp, { force: true });
        throw new Fail(`cannot rewrite the store: ${(e as Error).message}`);
      }
      return removed;
    },
    lockWaitMs,
  );
}

interface Args {
  stdinText?: string;
  pos: string[];
  opt: Map<string, string[]>;
  flags: Set<string>;
}
function parseArgs(argv: string[]): Args {
  const valued = new Set(["session", "choice", "timeout", "account", "from", "start-id"]);
  const known = new Set([...valued, "open", "old", "stdin", "notice", "unreported"]);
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

function newMessage(a: Args, text: string, kind: "question" | "notice" | "task", session: string, choices: string[]) {
  return {
    type: "message",
    v: 2, // the format of #129: tells a new question without choices from an old reply (store.ts)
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

// Waits between two looks with a timer, so signal handlers can run there (and only there).
async function poll<T>(a: Args, probe: () => T | undefined): Promise<T | null> {
  const limit = timeoutMs(a);
  const t0 = Date.now();
  for (;;) {
    const r = probe();
    if (r !== undefined) return r;
    if (limit !== null && Date.now() - t0 >= limit) return null;
    await delay(limit === null ? POLL_MS : Math.max(1, Math.min(POLL_MS, limit - (Date.now() - t0))));
  }
}

function cmdSend(a: Args, file: string): number {
  const text = checkText(a.pos[1], "text");
  const session = one(a, "session");
  if (!session?.trim()) throw new Fail("send needs --session <name>");
  const choices = a.opt.get("choice") ?? [];
  if (choices.length > MAX_CHOICES) throw new Fail(`at most ${MAX_CHOICES} choices`);
  const ev = newMessage(a, text, a.flags.has("notice") ? "notice" : "question", session, choices);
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

async function cmdWait(a: Args, file: string): Promise<number> {
  const id = a.pos[1];
  if (!id) throw new Fail("wait needs an id");
  timeoutMs(a);
  const m = await poll(a, () => {
    const msg = load(file).get(id);
    if (!msg) throw new Fail(`no message with id ${id}`);
    if (msg.state === "deleted") throw new Fail("the message was deleted");
    if (msg.state === "closed") throw new Fail(NOTICE_NO_ANSWER);
    return msg.answer ? msg : undefined;
  });
  if (!m?.answer) return 2;
  out({ id, answer: { text: m.answer.text, from: m.answer.from } });
  return 0;
}

// Which tasks fit: shared by listen and list --unreported, so the two cannot drift apart.
const fitsSession = (m: Msg, key: string): boolean => m.session === "" || normSession(m.session) === key;

// Claims the session for this listener and writes its first beat. Returns the process id of the listener that
// already has the session, or undefined. Check and beat happen under a lock of their own (not the store's), so
// of several listeners started at once exactly one stays. No lock without a session name or for a single look.
function claim(
  key: string | null,
  stale: number,
  writer: { beat(): void } | null,
  warn: (code: string) => void,
): number | undefined {
  const check = (): number | undefined => {
    const other = key
      ? createReader(stale)
          .live(presenceDir())
          // a listener of a stopped session is on its way out and does not hold the session name
          .find((l) => l.pid !== process.pid && normSession(l.session) === key && !isStopped(l.startId))
      : undefined;
    if (!other) writer?.beat();
    return other?.pid;
  };
  if (!key || !writer) return check();
  try {
    return withLock(path.join(presenceDir(), "listen"), check, CLAIM_LOCK_WAIT_MS);
  } catch {
    const holder = check(); // listening matters more than presence
    warn("EBUSY"); // shown only if the beat did not already warn with its own code
    return holder;
  }
}

// A listener with an account takes messages for it or for no account; one without takes any.
const fitsAccount = (m: Msg, acc: string | null): boolean => acc === null || !m.account || m.account === acc;

// The one fixed line of exit code 3 (ADR 0014 rule 30); nothing from the store is in it.
function shutdownSignal(shutdown: string): number {
  out({ signal: "shutdown", shutdown, text: "PC shuts down soon, leave a resumable state" });
  return 3;
}

async function cmdListen(a: Args, file: string): Promise<number> {
  const startMs = Date.now() - process.uptime() * 1000;
  const session = one(a, "session");
  const key = session === undefined ? null : normSession(session);
  const acc = account(a);
  const startId = one(a, "start-id");
  if (startId !== undefined && !isStartId(startId)) throw new Fail("--start-id must be the id from the start message");
  const stopped = (): boolean => isStopped(startId);
  const single = timeoutMs(a) === 0;
  const heartbeat = heartbeatMs();
  const stale = staleMs();
  if (stale <= heartbeat) throw new Fail("HQ_CHANNEL_STALE_SECONDS must be greater than HQ_CHANNEL_HEARTBEAT_SECONDS");
  // before anything is touched: a due signal leaves the store and the presence files as they are
  const shutdownDue = await shutdownWatch(() => {
    process.stderr.write("warning: the night guard cannot be checked; this listener gets no shutdown signal\n");
  });
  const dueNow = shutdownDue();
  if (dueNow !== null) return shutdownSignal(dueNow);
  if (stopped()) throw new Fail(STOPPED);
  try {
    cleanup(file, CLEANUP_LOCK_WAIT_MS);
  } catch (e) {
    process.stderr.write(`warning: old messages were not removed: ${(e as Error).message}\n`);
  }
  cleanPresence(presenceDir(), stale);
  let warned = false;
  const warn = (code: string): void => {
    if (warned) return;
    warned = true;
    process.stderr.write(`warning: presence cannot be written (${code}); this session may show as not listening\n`);
  };
  const who = { session: session?.trim() ?? "", account: acc ?? "", startId };
  const writer = single ? null : createWriter(presenceDir(), who, heartbeat, warn);
  const holder = claim(key, stale, writer, warn);
  if (holder !== undefined) throw new Fail(`this session is already listening (process ${holder})`);
  // a session the channel starter opened has listened now (#119)
  if (writer && session !== undefined && acc !== null) markHeard(session, acc, startId);

  // The oldest open task this listener may take, or undefined.
  const pick = (msgs: Map<string, Msg>): Msg | undefined => {
    const now = Date.now();
    let oldest: Msg | undefined;
    for (const x of msgs.values()) {
      if (x.state !== "open" || !isTask(x) || !isFreshTask(x, now) || !fitsAccount(x, acc)) continue;
      const fits =
        key === null
          ? x.session === "" || (Date.parse(x.created) >= startMs && (x.from === "phone" || x.from === "voice"))
          : fitsSession(x, key);
      if (fits && (!oldest || Date.parse(x.created) < Date.parse(oldest.created))) oldest = x;
    }
    return oldest;
  };
  const take = (): Msg | undefined => {
    if (!pick(load(file))) return undefined; // without the lock: an idle listener never locks
    return withLock(file, () => {
      const cur = pick(load(file)); // again: another listener may have taken it meanwhile
      if (!cur) return undefined;
      // after the store was read, under its lock: a task sent after the stop answered is never taken
      if (stopped()) throw new Fail(STOPPED);
      const by = `listener-${process.pid}`;
      append(file, [{ type: "taken", id: cur.id, by, at: nowIso() }]);
      // the first taken event wins: our lock can be broken as stale (PC standby)
      const after = load(file).get(cur.id);
      return after?.takenBy === by ? after : undefined;
    });
  };
  const probe = (): { msg: Msg } | { shutdown: string } | undefined => {
    const shutdown = shutdownDue(); // first, so that from wrap-up on nothing is taken
    if (shutdown !== null) return { shutdown };
    if (stopped()) throw new Fail(STOPPED);
    writer?.tick();
    const msg = take();
    return msg && { msg };
  };

  const stop = (signal: NodeJS.Signals): void => {
    writer?.remove();
    process.exit(128 + os.constants.signals[signal]);
  };
  if (writer) for (const s of END_SIGNALS) process.on(s, stop);
  let found: Awaited<ReturnType<typeof probe>> | null;
  try {
    found = await poll(a, probe);
  } finally {
    writer?.remove();
    for (const s of END_SIGNALS) process.off(s, stop);
  }
  if (!found) return 2;
  if ("shutdown" in found) return shutdownSignal(found.shutdown);
  out({ ...found.msg, waited: Date.parse(found.msg.created) < startMs });
  return 0;
}

function sessionName(a: Args, what: string): string {
  const session = one(a, "session")?.trim();
  if (!session) throw new Fail(`${what} needs --session <name>`);
  return session;
}

const toldTo = (m: Msg, key: string): boolean => m.seenBy.some((n) => normSession(n) === key);

// Which messages list prints.
function listFilter(a: Args): (m: Msg) => boolean {
  if (!a.flags.has("unreported")) return (m) => !a.flags.has("open") || m.state === "open";
  const key = normSession(sessionName(a, "list --unreported"));
  const acc = account(a);
  const now = Date.now();
  return (m) =>
    m.state === "open" &&
    isTask(m) &&
    fitsSession(m, key) &&
    fitsAccount(m, acc) &&
    !isFreshTask(m, now) &&
    !toldTo(m, key);
}

function cmdList(a: Args, file: string): number {
  const all = [...load(file).values()].filter(listFilter(a));
  if (all.length > 0) process.stdout.write(`${all.map((m) => JSON.stringify(m)).join("\n")}\n`);
  return 0;
}

function cmdSeen(a: Args, file: string): number {
  const session = sessionName(a, "seen");
  const key = normSession(session);
  const ids = [...new Set(a.pos.slice(1))];
  if (ids.length === 0) throw new Fail("seen needs at least one id");
  const look = (): { todo: string[]; unknown: string[] } => {
    const msgs = load(file);
    return {
      todo: ids.filter((id) => {
        const m = msgs.get(id);
        return m !== undefined && !toldTo(m, key);
      }),
      unknown: ids.filter((id) => !msgs.has(id)),
    };
  };
  // without the lock first: nothing to record means no lock, no folder and no write
  let found = look();
  let recorded = 0;
  if (found.todo.length > 0) {
    withLock(file, () => {
      found = look(); // again: another call may have recorded them meanwhile
      recorded = found.todo.length;
      const at = nowIso();
      if (recorded > 0)
        append(
          file,
          found.todo.map((id) => ({ type: "seen", id, session, at })),
        );
    });
  }
  for (const id of found.unknown) process.stderr.write(`note: no message with id ${id}\n`);
  out({ recorded });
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
    if (m.state === "closed") throw new Fail(NOTICE_NO_ANSWER);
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
    heartbeatMs(); // an invalid setting is refused here too
    cleanPresence(presenceDir(), staleMs());
    out({ removed: cleanup(file, LOCK_GIVE_UP_MS) });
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
  const cmds: Record<string, (a: Args, f: string) => number | Promise<number>> = {
    send: cmdSend,
    wait: cmdWait,
    listen: cmdListen,
    list: cmdList,
    answer: cmdAnswer,
    inbox: cmdInbox,
    delete: cmdDelete,
    seen: cmdSeen,
  };
  const fn = cmds[cmd];
  if (!fn) throw new Fail(`unknown command "${cmd}" (run with --help)`);
  if (a.flags.has("notice")) {
    if (cmd !== "send") throw new Fail("--notice works only with send");
    if (a.opt.has("choice")) throw new Fail("a notice takes no answer: use --notice or --choice, not both");
  }
  if (a.flags.has("unreported") && cmd !== "list") throw new Fail("--unreported works only with list");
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
