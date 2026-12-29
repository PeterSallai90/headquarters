// Channel relay, HTTP part (#112, ADR 0014): a small locked-down server on this PC so the owner's phone can
// read and write channel messages. Loopback only (`tailscale serve` sits in front), a read key, a write code
// and an attempt lockout (D22). Writes go through the #110 CLI (relay.ts) as a child process, the only place
// that sets HQ_CHANNEL_TRUST_FROM=1. Run: node tools/channel/relay-server.ts --help
// node: modules and files in tools/ only (D9).
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { defaultAppFolder, openPublished, refuseAppFolderInsideRepo } from "./app-release.ts";
import { defaultMachineFile, loadOrCreateMachine } from "./machine.ts";
import { refuseInsideRepo } from "./outside-repo.ts";
import { createReader, heartbeatMs, presenceDir, staleMs } from "./presence.ts";
import { changesSince, makeCursor, parseCursor } from "./relay-events.ts";
import { createStarter, LAUNCH_SECONDS, STARTING_SECONDS } from "./starter.ts";
import { isStopped } from "./starter-records.ts";
import { defaultStarterFile, readStarterSettings } from "./starter-settings.ts";
import { completeLines, fold, type Msg, storePath } from "./store.ts";

const HELP = `Headquarters channel relay, HTTP part

Start:   node tools/channel/relay-server.ts [--port <0..65535>]
Keys:    node tools/channel/relay-server.ts --make-keys    (once; prints the two secrets once)
Starter: node tools/channel/relay-server.ts --check-starter (checks the starter settings; no relay needed)
Help:    node tools/channel/relay-server.ts --help

The relay listens on this PC only (127.0.0.1, ::1 or localhost); any other host exits 1. The phone reaches
it through "tailscale serve", never Funnel. With --port 0 it picks a free port and prints
{"listening":"127.0.0.1:<port>"} as the first line on stdout.

Settings (environment variables; a variable that is set but empty or invalid exits 1)
  HQ_RELAY_HOST             127.0.0.1 (default), ::1 or localhost
  HQ_RELAY_PORT             8787 (default)
  HQ_RELAY_KEYS             keys file, default <home>/.headquarters/channel/relay-keys.json (never in the repository)
  HQ_RELAY_MACHINE          machine file, default <home>/.headquarters/channel/machine.json (never in the
                            repository)
  HQ_RELAY_LOCKOUT_SECONDS  length of the lockout, 1..86400, default 600
  HQ_RELAY_STARTER          starter settings, default <home>/.headquarters/channel/starter.json (never in the
                            repository); read on every request
  HQ_RELAY_APP              folder of the published phone app, default <home>/.headquarters/channel/app
                            (never in the repository); filled by publish-app.ts, read on every request
  HQ_RELAY_STARTING_SECONDS, HQ_RELAY_LAUNCH_SECONDS
                            starter times in whole seconds, default 180 and 30; for tests only
  HQ_CHANNEL_STORE          the message store (see relay.ts), default <home>/.headquarters/channel/store.jsonl
  HQ_CHANNEL_HEARTBEAT_SECONDS, HQ_CHANNEL_STALE_SECONDS
                            presence times (see relay.ts), default 30 and 90; for tests only

Keys file: {"readKey","writeCode"}, each 16..256 printable characters without a space, the two different.
--make-keys creates it with random values (refuses to overwrite) and prints them once: enter them in the app
and do not paste them anywhere else. On Windows the access rules of your user profile apply to the file.

Machine file: {"id":"<random UUID>","label":""} says which PC this is. The relay creates it at its first start
when it is missing and never overwrites it; an invalid one stops the start. "label" is optional (at most 40
characters, no control characters): edit the file, then restart the relay (it is read once, at start).

Headers
  Authorization: Bearer <readKey>     needed for every request
  X-Write-Code: <writeCode>           needed (together with the read key) for POST requests
Keys in the URL are never accepted. The write code alone opens nothing.

Endpoints (JSON in and out, UTF-8; other paths 404, wrong method 405)
  GET  /messages[?open=1&limit=1..500&offset=n]   {"messages":[...],"cursor","nextOffset"}, newest first
  GET  /events?after=<cursor>&wait=0..25          long poll: {"cursor","messages":[...]} (+ "reset":true:
                                                  reload /messages). Without "after": the current cursor.
  POST /message  {"text","session"?,"account"?}   new incoming task, from phone. 201 {"id"}
  POST /answer   {"id","text"}                    record the answer, from phone. 200 {"id"}; 409 if answered
                                                  or deleted ("already answered") or a notice ("not a question")
  POST /delete   {"id"}                           mark deleted. 200 {"id"}
  GET  /presence                                  who is listening: {"sessions":[{"session","account",
                                                  "state"}],"accounts":{"C","P","L"}}
  GET  /info                                      which PC this is: {"machine":{"id","label"}}
  GET  /starter                                   what can be started: {"configured","startFresh",
                                                  "projects":[{"id","name"}],"accounts","models",
                                                  "sessions":[{"id","project","session","account","model",
                                                  "state","started"}]}
  POST /start    {"project","account","model"?}   start a listener session. 201 {"id","state":"starting"}
  POST /stop     {"id"}                           end a session the starter started. 200 {"id"}
  POST /start-fresh {"id"}                        end it and start one with the same project, account and
                                                  model. 201 {"id","state":"starting","stopped":true}
  GET  /app                                       the published phone app: {"app":{"applicationId",
                                                  "versionCode","versionName","size","sha256"}}
  GET  /app/apk                                   the APK file of /app, at most 2 downloads at once
App (publish with: node tools/channel/publish-app.ts): 404 while nothing is published, 500 when the published
files cannot be used, 503 while 2 downloads run. A download that moves no data for 60 seconds is closed.
Starter (set-up and launcher: docs/channel-starter.md): one session per account. "state" is starting, listening,
busy (it listened before) or started, not listening (180 seconds without a listener). /start: 400 project not
listed, account not on this PC or model not valid; 409 already listening, already starting, or "after wrap-up
time" with "shutdown" (the night guard's rule); 502 starter not set up, project folder missing or launcher
failed. /stop: 404 when there is no such started session; it works at any time.
/start-fresh: what /start would refuse (and a model that is no longer offered) is refused before the session
is ended. Every error has "stopped": true when the old session was ended all the same. 404 not found, 500 not
stopped; the other errors are those of /start.
Presence: each running "relay.ts listen" writes a heartbeat every 30 seconds. A state is "listening" while
such a listener runs and beat within the last 90 seconds, else "stored, nobody listening". "sessions" lists
the listening ones that have a session name; one listener per session name (a second one is refused as
already listening). The listener of a session that was stopped here is not shown.
Each message has a "kind" and a "state". Only a question that is open takes an answer. A notice (a reply or
report from a session) has kind "notice" and state "closed". A task is the owner's or a machine's message.
Send text as raw UTF-8 in the JSON (not as \\uXXXX escapes): the body limit is 128 KB, the text limit 100 KB.
Errors are {"error":"<short text>"}: 400 invalid, 401 read key, 403 write code, 404, 405, 409, 413 too large,
429 locked, 500, 502 starter, 503 busy.

Lockout: a wrong read key or a wrong write code is a failed attempt (a missing header is not).
5 failed attempts within 10 minutes lock the relay for 10 minutes: every request gets 429 with Retry-After,
also with the correct keys. The count is global and kept in memory: a restart clears it.

Log: one line per request on stderr (method, route, status); never headers, bodies, queries or keys.
`;

const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);
const BODY_LIMIT = 131_072;
const MAX_TEXT_BYTES = 102_400;
const MAX_FAILS = 5;
const FAIL_WINDOW_MS = 600_000;
const MAX_WAIT_S = 25;
const MAX_WAITERS = 100;
const MAX_CHILDREN = 4;
const MAX_QUEUE = 32;
const CHILD_TIMEOUT_MS = 70_000;
const CHILD_OUT_CAP = 65_536;
const WATCH_MS = 250;
const MAX_DOWNLOADS = 2;
const DOWNLOAD_IDLE_MS = 60_000;
const ID_RE = /^[A-Za-z0-9-]{1,64}$/;
const KEY_RE = /^[\x21-\x7e]{16,256}$/;
const CLI = path.join(import.meta.dirname, "relay.ts");

const ERRORS: Record<number, string> = {
  400: "invalid request",
  401: "unauthorized",
  403: "forbidden",
  404: "not found",
  405: "method not allowed",
  409: "already answered",
  413: "too large",
  429: "locked",
  500: "internal error",
  502: "launcher failed",
  503: "busy",
};

class Reject extends Error {
  status: number;
  more: Record<string, string | boolean>; // further fields of the answer
  // message: a fixed text of this file or of starter.ts, never the CLI's error text (ADR 0014)
  constructor(status: number, message = ERRORS[status] ?? "internal error", more: Reject["more"] = {}) {
    super(message);
    this.status = status;
    this.more = more;
  }
}

export interface Keys {
  readKey: string;
  writeCode: string;
}

const defaultKeysFile = (): string => path.join(os.homedir(), ".headquarters", "channel", "relay-keys.json");

function checkKeys(k: unknown): Keys {
  const o = k as Partial<Keys> | null;
  if (typeof o !== "object" || o === null) throw new Error("not a JSON object");
  const { readKey, writeCode } = o;
  if (typeof readKey !== "string" || typeof writeCode !== "string") throw new Error("readKey or writeCode is missing");
  if (!KEY_RE.test(readKey) || !KEY_RE.test(writeCode))
    throw new Error("each key needs 16 to 256 printable characters without a space");
  if (readKey === writeCode) throw new Error("the read key and the write code must differ");
  return { readKey, writeCode };
}

export function loadKeys(file: string): Keys {
  const hint = "Create the keys with: node tools/channel/relay-server.ts --make-keys";
  try {
    refuseInsideRepo(file, "keys file");
  } catch (e) {
    throw new Error(`${(e as Error).message}. ${hint}`);
  }
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch {
    throw new Error(`the keys file cannot be read. ${hint}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // Fixed text on purpose: the parser's message quotes part of the file, which holds secrets.
    throw new Error(`the keys file is not valid JSON. ${hint}`);
  }
  let keys: Keys;
  try {
    keys = checkKeys(parsed); // its messages are fixed texts without file content
  } catch (e) {
    throw new Error(`the keys file is invalid (${(e as Error).message}). ${hint}`);
  }
  try {
    if (process.platform !== "win32" && (fs.statSync(file).mode & 0o077) !== 0)
      process.stderr.write("warning: the keys file can be read by other users; run chmod 600 on it\n");
  } catch {
    // the permission warning is best effort
  }
  return keys;
}

export function makeKeys(file: string): Keys {
  refuseInsideRepo(file, "keys file");
  const keys: Keys = {
    readKey: crypto.randomBytes(24).toString("base64url"),
    writeCode: crypto.randomBytes(24).toString("base64url"),
  };
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  let fd: number;
  try {
    fd = fs.openSync(file, "wx", 0o600);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST")
      throw new Error("the keys file already exists; not overwritten");
    throw new Error("the keys file cannot be created");
  }
  try {
    fs.writeSync(fd, `${JSON.stringify(keys, null, 2)}\n`);
  } finally {
    fs.closeSync(fd);
  }
  return keys;
}

const sha = (s: string): Buffer => crypto.createHash("sha256").update(s).digest();
const sameSecret = (given: string, digest: Buffer): boolean => crypto.timingSafeEqual(sha(given), digest);

interface Snapshot {
  key: string;
  buf: Buffer;
  cursor: string;
  newestFirst: Msg[];
  byId: Map<string, Msg>;
}
interface Waiter {
  after: string;
  snapKey: string;
  timer: NodeJS.Timeout;
  res: http.ServerResponse;
}
interface CliResult {
  code: number | null;
  stdout: string;
}

export interface RelayOptions {
  host: string;
  port: number;
  keysFile: string;
  machineFile: string; // required, so no caller falls back to the real home folder by accident
  lockoutSeconds: number;
  staleSeconds?: number; // a listener that did not beat for this long is not listening
  log?: (line: string) => void;
  starterFile?: string; // without it the starter is not configured, so no caller reads the home folder by accident
  startingSeconds?: number;
  launchSeconds?: number;
  appFolder?: string; // the published phone app; without it /app and /app/apk answer 404
}

export function createRelay(opts: RelayOptions) {
  const { host, port, keysFile, lockoutSeconds } = opts;
  if (!LOOPBACK.has(host)) throw new Error("the relay only listens on this PC (127.0.0.1, ::1 or localhost)");
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("invalid port");
  if (!Number.isInteger(lockoutSeconds) || lockoutSeconds < 1 || lockoutSeconds > 86_400)
    throw new Error("invalid lockout length");
  const stale = opts.staleSeconds === undefined ? staleMs() : opts.staleSeconds * 1000;
  if (!(stale > 0 && stale <= 86_400_000)) throw new Error("invalid stale limit");
  const presence = createReader(stale); // it remembers the beats it saw, so there is one per relay
  const bindHost = host === "localhost" ? "127.0.0.1" : host;
  const { appFolder } = opts;
  if (appFolder !== undefined) refuseAppFolderInsideRepo(appFolder);
  const keys = loadKeys(keysFile);
  const machine = loadOrCreateMachine(opts.machineFile); // after the keys: no keys, no machine file
  const readDigest = sha(keys.readKey);
  const writeDigest = sha(keys.writeCode);
  const log = opts.log ?? ((line: string) => process.stderr.write(`${line}\n`));

  // ---- lockout (in memory, global) ----
  let failures: number[] = [];
  let lockedUntil = 0;
  const failedAttempt = (): void => {
    const now = Date.now();
    failures = failures.filter((t) => now - t < FAIL_WINDOW_MS);
    failures.push(now);
    if (failures.length >= MAX_FAILS) {
      lockedUntil = now + lockoutSeconds * 1000;
      failures = [];
    }
  };

  // ---- responses ----
  const baseHeaders = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  };
  function send(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    status: number,
    body: unknown,
    extra: Record<string, string> = {},
  ): void {
    if (res.headersSent || res.destroyed) return;
    const headers: Record<string, string> = { ...baseHeaders, ...extra };
    // A request body that was not read must not be drained for ever: answer, then close the connection.
    if (!req.complete) headers.Connection = "close";
    res.writeHead(status, headers);
    res.end(JSON.stringify(body));
    if (!req.complete) req.resume(); // discard what already arrived so closing does not reset the answer away
  }
  const fail = (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    status: number,
    extra?: Record<string, string>,
    error = ERRORS[status] ?? ERRORS[500],
  ) => send(req, res, status, { error }, extra);

  // ---- reading the store (read-only, lock-free) ----
  let cache: Snapshot | null = null;
  async function statKey(file: string): Promise<string> {
    try {
      const st = await fs.promises.stat(file);
      return `${st.size}:${st.mtimeMs}`;
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === "ENOENT" ? "none" : "error";
    }
  }
  const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
  async function readSnapshot(): Promise<Snapshot> {
    const file = storePath();
    const key = await statKey(file);
    if (cache && cache.key === key) return cache;
    let buf: Buffer;
    for (let attempt = 0; ; attempt++) {
      try {
        buf = await fs.promises.readFile(file);
        break;
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code === "ENOENT") {
          buf = Buffer.alloc(0);
          break;
        }
        // on Windows a read can hit EPERM/EBUSY while delete --old renames the file: once more after 50 ms
        if (attempt === 0 && (code === "EPERM" || code === "EBUSY")) {
          await sleep(50);
          continue;
        }
        throw e;
      }
    }
    const { lines, end, lastLine } = completeLines(buf);
    const byId = fold(lines).msgs;
    const snap: Snapshot = {
      key,
      buf,
      cursor: makeCursor(end, lastLine),
      newestFirst: [...byId.values()].reverse(),
      byId,
    };
    cache = snap;
    return snap;
  }

  // ---- the CLI as a child process (the only writer) ----
  let active = 0;
  const queue: (() => void)[] = [];
  function runCli(args: string[], input: string | null): Promise<CliResult> {
    return new Promise((resolve, reject) => {
      const start = () => {
        active += 1;
        let settled = false;
        const done = (r: CliResult | Error) => {
          if (settled) return;
          settled = true;
          clearTimeout(killer);
          active -= 1;
          queue.shift()?.();
          if (r instanceof Error) reject(r);
          else resolve(r);
        };
        const child = spawn(process.execPath, [CLI, ...args], {
          shell: false,
          windowsHide: true,
          env: { ...process.env, HQ_CHANNEL_TRUST_FROM: "1" },
          stdio: ["pipe", "pipe", "pipe"],
        });
        const killer = setTimeout(() => child.kill(), CHILD_TIMEOUT_MS);
        let out = "";
        child.stdout.on("data", (d: Buffer) => {
          if (out.length < CHILD_OUT_CAP) out += d.toString("utf8");
        });
        child.stderr.resume(); // never read or forwarded; drained so the child cannot block
        child.stdin.on("error", () => {});
        child.stdin.end(input === null ? undefined : Buffer.from(input, "utf8"));
        child.on("error", () => done(new Error("cli")));
        child.on("close", (code) => done({ code, stdout: out.slice(0, CHILD_OUT_CAP) }));
      };
      if (active < MAX_CHILDREN) start();
      else if (queue.length < MAX_QUEUE) queue.push(start);
      else reject(new Reject(503));
    });
  }

  // Runs a write command. Exit 0 with {"id"}: the id. Otherwise the store decides the status (never the
  // CLI's error text): unknown id 404; for answer 409 (a notice, or already answered or deleted); else 500.
  async function write(command: "inbox" | "answer" | "delete", args: string[], input: string | null, id?: string) {
    let r: CliResult | null = null;
    try {
      r = await runCli([command, ...args], input);
    } catch (e) {
      if (e instanceof Reject) throw e;
    }
    if (r && r.code === 0) {
      try {
        const parsed = JSON.parse(r.stdout.split("\n")[0]) as { id?: unknown };
        if (typeof parsed.id === "string") return parsed.id;
      } catch {
        /* falls through to 500 */
      }
      throw new Reject(500);
    }
    log(`${new Date().toISOString()} cli ${command} exit ${r ? r.code : "none"}`);
    if (id !== undefined) {
      const m = (await readSnapshot()).byId.get(id);
      if (!m) throw new Reject(404);
      if (command === "answer" && m.state === "closed") throw new Reject(409, "not a question");
      if (command === "answer" && (m.state === "answered" || m.state === "deleted")) throw new Reject(409);
    }
    throw new Reject(500);
  }

  // ---- the channel starter (#119, ADR 0018) ----
  const starter = createStarter({
    settingsFile: opts.starterFile,
    startingSeconds: opts.startingSeconds,
    launchSeconds: opts.launchSeconds,
    live: () => presence.live(presenceDir()),
    // without --from, so the notice is "from machine"
    announce: async (session, account, text) => {
      const args = ["send", "--notice", "--session", session, "--account", account, "--", text];
      if ((await runCli(args, null)).code !== 0) throw new Error("cli");
    },
    log,
  });

  // ---- request body ----
  function readBody(req: http.IncomingMessage): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const declared = Number(req.headers["content-length"] ?? 0);
      if (declared > BODY_LIMIT) return reject(new Reject(413));
      const chunks: Buffer[] = [];
      let total = 0;
      const onData = (d: Buffer) => {
        total += d.length;
        if (total > BODY_LIMIT) {
          cleanup();
          reject(new Reject(413));
          return;
        }
        chunks.push(d);
      };
      const onEnd = () => {
        cleanup();
        resolve(Buffer.concat(chunks));
      };
      const onFail = () => {
        cleanup();
        reject(new Reject(400));
      };
      const cleanup = () => {
        req.off("data", onData);
        req.off("end", onEnd);
        req.off("error", onFail);
        req.off("aborted", onFail);
      };
      req.on("data", onData);
      req.on("end", onEnd);
      req.on("error", onFail);
      req.on("aborted", onFail);
    });
  }

  function parseJsonObject(body: Buffer): Record<string, unknown> {
    let v: unknown;
    try {
      v = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
    } catch {
      throw new Reject(400);
    }
    if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Reject(400);
    return v as Record<string, unknown>;
  }
  function textField(o: Record<string, unknown>): string {
    const t = o.text;
    if (typeof t !== "string" || t === "" || !t.isWellFormed() || Buffer.byteLength(t, "utf8") > MAX_TEXT_BYTES)
      throw new Reject(400);
    return t;
  }
  function idField(o: Record<string, unknown>): string | null {
    if (typeof o.id !== "string") throw new Reject(400);
    return ID_RE.test(o.id) ? o.id : null; // null: no stored id can match, so 404
  }

  // ---- long poll hub ----
  const waiters = new Set<Waiter>();
  let watcher: NodeJS.Timeout | null = null;
  let checking = false;
  function messagesFor(snap: Snapshot, ids: string[]): Msg[] {
    const out: Msg[] = [];
    for (const id of ids) {
      const m = snap.byId.get(id);
      if (m) out.push(m);
    }
    return out;
  }
  function release(w: Waiter): boolean {
    if (!waiters.delete(w)) return false;
    clearTimeout(w.timer);
    if (waiters.size === 0 && watcher) {
      clearInterval(watcher);
      watcher = null;
    }
    return true;
  }
  async function tick(): Promise<void> {
    if (checking || waiters.size === 0) return;
    checking = true;
    try {
      const key = await statKey(storePath());
      if (![...waiters].some((w) => w.snapKey !== key)) return;
      const snap = await readSnapshot();
      for (const w of [...waiters]) {
        if (w.snapKey === snap.key) continue;
        const c = changesSince(snap.buf, w.after);
        if (c.reset || c.ids.length > 0) {
          if (release(w)) sendEvents(w.res, c.cursor, messagesFor(snap, c.ids), c.reset);
        } else w.snapKey = snap.key;
      }
    } catch {
      /* the next tick tries again; waiters still end by their timers */
    } finally {
      checking = false;
    }
  }
  function sendEvents(res: http.ServerResponse, cursor: string, messages: Msg[], reset = false): void {
    if (res.headersSent || res.destroyed) return;
    res.writeHead(200, baseHeaders);
    res.end(JSON.stringify(reset ? { cursor, messages, reset: true } : { cursor, messages }));
  }

  // ---- the published phone app (#117, ADR 0014 rules 36 to 41) ----
  const UNUSABLE = "the published app cannot be used";
  async function published() {
    const p = appFolder === undefined ? "none" : await openPublished(appFolder);
    if (p === "none") throw new Reject(404);
    if (p === "broken") throw new Reject(500, UNUSABLE);
    return p;
  }

  async function getApp(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const { app, apk } = await published();
    await apk.close();
    send(req, res, 200, { app });
  }

  let downloads = 0;
  async function getApk(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (downloads >= MAX_DOWNLOADS) throw new Reject(503);
    downloads += 1;
    let handle: fs.promises.FileHandle | undefined;
    try {
      const { app, apk } = await published();
      handle = apk;
      if (res.destroyed) return;
      res.writeHead(200, {
        ...baseHeaders,
        "Content-Type": "application/vnd.android.package-archive",
        "Content-Length": String(app.size),
      });
      res.setTimeout(DOWNLOAD_IDLE_MS, () => req.socket.destroy());
      const stream = apk.createReadStream({ start: 0, end: app.size - 1 });
      try {
        await pipeline(stream, res);
        // a file that got shorter: the phone must not wait for the rest
        if (stream.bytesRead !== app.size) req.socket.destroy();
      } catch {
        req.socket.destroy(); // the header is out: no second answer
      }
    } finally {
      downloads -= 1;
      await handle?.close().catch(() => {});
    }
  }

  // ---- routes ----
  const ROUTES: Record<string, string> = {
    "/messages": "GET",
    "/events": "GET",
    "/message": "POST",
    "/answer": "POST",
    "/delete": "POST",
    "/presence": "GET",
    "/info": "GET",
    "/starter": "GET",
    "/start": "POST",
    "/stop": "POST",
    "/start-fresh": "POST",
    "/app": "GET",
    "/app/apk": "GET",
  };

  function getPresence(req: http.IncomingMessage, res: http.ServerResponse): void {
    // the listener of a stopped session never counts, also while it has not ended yet
    const live = presence.live(presenceDir()).filter((l) => !isStopped(l.startId));
    const state = (on: boolean): string => (on ? "listening" : "stored, nobody listening");
    const account = (a: string): string => state(live.some((l) => l.account === a));
    const sessions = live
      .filter((l) => l.session !== "")
      .sort((a, b) => a.session.localeCompare(b.session))
      .map((l) => ({ session: l.session, account: l.account, state: state(true) }));
    send(req, res, 200, { sessions, accounts: { C: account("C"), P: account("P"), L: account("L") } });
  }

  async function getMessages(req: http.IncomingMessage, res: http.ServerResponse, q: URLSearchParams) {
    const intParam = (name: string, def: number, min: number, max: number): number => {
      const v = q.get(name);
      if (v === null) return def;
      if (!/^\d{1,9}$/.test(v)) throw new Reject(400);
      const n = Number(v);
      if (n < min || n > max) throw new Reject(400);
      return n;
    };
    const limit = intParam("limit", 200, 1, 500);
    const offset = intParam("offset", 0, 0, 999_999_999);
    const snap = await readSnapshot();
    const list = q.get("open") === "1" ? snap.newestFirst.filter((m) => m.state === "open") : snap.newestFirst;
    const next = offset + limit < list.length ? offset + limit : null;
    send(req, res, 200, { messages: list.slice(offset, offset + limit), cursor: snap.cursor, nextOffset: next });
  }

  async function getEvents(req: http.IncomingMessage, res: http.ServerResponse, q: URLSearchParams) {
    const waitRaw = q.get("wait");
    if (waitRaw !== null && !/^\d{1,9}$/.test(waitRaw)) throw new Reject(400);
    const wait = Math.min(waitRaw === null ? MAX_WAIT_S : Number(waitRaw), MAX_WAIT_S);
    const after = q.get("after");
    if (after !== null && parseCursor(after) === null) throw new Reject(400);
    // Listen for an abort before the first await, so a client that leaves meanwhile leaves no waiter behind.
    let waiter: Waiter | null = null;
    let gone = res.destroyed;
    res.on("close", () => {
      gone = true;
      if (waiter) release(waiter); // res, not req: req "close" fires once the request body was read
    });
    const snap = await readSnapshot();
    if (gone || res.destroyed) return;
    if (after === null) return send(req, res, 200, { cursor: snap.cursor, messages: [] });
    const c = changesSince(snap.buf, after);
    if (c.reset || c.ids.length > 0 || wait === 0) {
      return send(req, res, 200, {
        cursor: c.cursor,
        messages: messagesFor(snap, c.ids),
        ...(c.reset ? { reset: true } : {}),
      });
    }
    if (waiters.size >= MAX_WAITERS) throw new Reject(503);
    const w: Waiter = {
      after,
      snapKey: snap.key,
      res,
      timer: setTimeout(() => {
        if (release(w)) sendEvents(res, after, []);
      }, wait * 1000),
    };
    waiter = w;
    waiters.add(w);
    watcher ??= setInterval(() => void tick(), WATCH_MS);
  }

  async function postMessage(req: http.IncomingMessage, res: http.ServerResponse, o: Record<string, unknown>) {
    const text = textField(o);
    const args = ["--from", "phone", "--stdin"];
    if (o.session !== undefined) {
      const s = o.session;
      // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is refused
      if (typeof s !== "string" || s.length > 200 || /[\u0000-\u001f\u007f]/.test(s)) throw new Reject(400);
      if (s !== "") args.push("--session", s);
    }
    if (o.account !== undefined) {
      if (o.account !== "C" && o.account !== "P" && o.account !== "L") throw new Reject(400);
      args.push("--account", o.account);
    }
    send(req, res, 201, { id: await write("inbox", args, text) });
  }

  async function postAnswer(req: http.IncomingMessage, res: http.ServerResponse, o: Record<string, unknown>) {
    const id = idField(o);
    const text = textField(o);
    if (id === null) throw new Reject(404);
    send(req, res, 200, { id: await write("answer", ["--from", "phone", "--stdin", "--", id], text, id) });
  }

  async function postDelete(req: http.IncomingMessage, res: http.ServerResponse, o: Record<string, unknown>) {
    const id = idField(o);
    if (id === null) throw new Reject(404);
    send(req, res, 200, { id: await write("delete", ["--", id], null, id) });
  }

  async function postStart(req: http.IncomingMessage, res: http.ServerResponse, o: Record<string, unknown>) {
    const r = await starter.start(o);
    if (r.status === 201) return send(req, res, 201, { id: r.id, state: "starting" });
    throw new Reject(r.status, r.error, r.shutdown === undefined ? {} : { shutdown: r.shutdown });
  }

  async function postStop(req: http.IncomingMessage, res: http.ServerResponse, o: Record<string, unknown>) {
    const r = await starter.stop(idField(o));
    if (r.status === 200) return send(req, res, 200, { id: r.id });
    throw new Reject(r.status, r.error);
  }

  async function postStartFresh(req: http.IncomingMessage, res: http.ServerResponse, o: Record<string, unknown>) {
    const r = await starter.startFresh(idField(o));
    if (r.status === 201) return send(req, res, 201, { id: r.id, state: "starting", stopped: true });
    const { status, error, stopped, shutdown } = r;
    throw new Reject(status, error, shutdown === undefined ? { stopped } : { stopped, shutdown });
  }

  async function handle(req: http.IncomingMessage, res: http.ServerResponse, route: string): Promise<void> {
    // 1. locked
    const now = Date.now();
    if (now < lockedUntil) return fail(req, res, 429, { "Retry-After": String(Math.ceil((lockedUntil - now) / 1000)) });
    // 2. route and method
    const wanted = ROUTES[route];
    if (wanted === undefined) return fail(req, res, 404);
    if (req.method !== wanted) return fail(req, res, 405, { Allow: wanted });
    // 3. read key
    const auth = /^bearer ([\x21-\x7e]+)$/i.exec(req.headers.authorization ?? "");
    if (!auth) return fail(req, res, 401);
    if (!sameSecret(auth[1], readDigest)) {
      failedAttempt();
      return fail(req, res, 401);
    }
    // 4. write code (POST routes)
    if (wanted === "POST") {
      const code = req.headers["x-write-code"];
      if (code === undefined) return fail(req, res, 403);
      if (typeof code !== "string" || !sameSecret(code, writeDigest)) {
        failedAttempt();
        return fail(req, res, 403);
      }
    }
    // 5. body and route
    const url = new URL(req.url ?? "/", "http://relay.invalid");
    if (route === "/messages") return getMessages(req, res, url.searchParams);
    if (route === "/events") return getEvents(req, res, url.searchParams);
    if (route === "/presence") return getPresence(req, res);
    if (route === "/info") return send(req, res, 200, { machine });
    if (route === "/starter") return send(req, res, 200, starter.list());
    if (route === "/app") return getApp(req, res);
    if (route === "/app/apk") return getApk(req, res);
    const body = parseJsonObject(await readBody(req));
    if (route === "/message") return postMessage(req, res, body);
    if (route === "/answer") return postAnswer(req, res, body);
    if (route === "/start") return postStart(req, res, body);
    if (route === "/stop") return postStop(req, res, body);
    if (route === "/start-fresh") return postStartFresh(req, res, body);
    return postDelete(req, res, body);
  }

  const METHODS = new Set(["GET", "POST", "OPTIONS", "HEAD", "PUT", "DELETE", "PATCH"]);
  const server = http.createServer((req, res) => {
    const t0 = Date.now();
    let route = "other";
    try {
      const p = new URL(req.url ?? "/", "http://relay.invalid").pathname;
      if (p in ROUTES) route = p;
    } catch {
      /* unparsable: "other" */
    }
    let logged = false;
    const logIt = () => {
      if (logged) return;
      logged = true;
      const method = METHODS.has(req.method ?? "") ? req.method : "OTHER";
      log(`${new Date().toISOString()} ${method} ${route} ${res.statusCode} ${Date.now() - t0}ms`);
    };
    res.once("finish", logIt);
    res.once("close", logIt);
    handle(req, res, route).catch((e: unknown) => {
      if (e instanceof Reject) send(req, res, e.status, { error: e.message, ...e.more });
      else fail(req, res, 500);
    });
  });
  server.headersTimeout = 10_000;
  server.requestTimeout = 30_000;
  server.on("clientError", (_err, socket) => {
    if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
    else socket.destroy();
  });

  return {
    server,
    pendingPolls: (): number => waiters.size,
    listen(): Promise<{ host: string; port: number }> {
      return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, bindHost, () => {
          server.off("error", reject);
          const a = server.address() as AddressInfo;
          if (a.address !== "127.0.0.1" && a.address !== "::1") {
            server.close();
            reject(new Error("the relay did not bind to this PC only"));
            return;
          }
          resolve({ host: a.address, port: a.port });
        });
      });
    },
    close(): Promise<void> {
      for (const w of [...waiters]) release(w);
      return new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
}

// ---- command line ----
function usageError(msg: string): never {
  process.stderr.write(`${msg}\n\nRun with --help for usage.\n`);
  process.exit(1);
}

function envValue(name: string): string | undefined {
  return process.env[name]; // === undefined means not set; "" is set and invalid
}

async function main(argv: string[]): Promise<void> {
  let port: string | undefined;
  let makeKeysMode = false;
  let checkStarterMode = false;
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === "--help" || t === "-h" || t === "help") {
      process.stdout.write(HELP);
      return;
    }
    if (t === "--make-keys") makeKeysMode = true;
    else if (t === "--check-starter") checkStarterMode = true;
    else if (t === "--port") {
      i += 1;
      if (i >= argv.length) usageError("--port needs a number");
      port = argv[i];
    } else usageError(`unknown option ${t}`);
  }

  if (envValue("HQ_CHANNEL_STORE") === "") usageError("HQ_CHANNEL_STORE is set but empty");
  const keysEnv = envValue("HQ_RELAY_KEYS");
  if (keysEnv === "") usageError("HQ_RELAY_KEYS is set but empty");
  const keysFile = keysEnv ?? defaultKeysFile();

  const starterEnv = envValue("HQ_RELAY_STARTER");
  if (starterEnv === "") usageError("HQ_RELAY_STARTER is set but empty");
  const starterFile = starterEnv ?? defaultStarterFile();

  const appEnv = envValue("HQ_RELAY_APP");
  if (appEnv === "") usageError("HQ_RELAY_APP is set but empty");

  if (checkStarterMode) {
    const r = readStarterSettings(starterFile, CLI);
    if (!r.settings) {
      process.stderr.write(`The starter is not set up: ${r.reason}.\n`);
      process.exitCode = 1;
      return;
    }
    const { projects, accounts, models } = r.settings;
    process.stdout.write(
      `The starter settings are valid. Projects: ${projects.length}, accounts: ${accounts.length}, ` +
        `models: ${models.length}.\n`,
    );
    return;
  }

  if (makeKeysMode) {
    try {
      const k = makeKeys(keysFile);
      process.stdout.write(
        `Keys created.\nRead key:   ${k.readKey}\nWrite code: ${k.writeCode}\n` +
          "Enter both in the app now. They are shown only this once: do not paste them anywhere else.\n",
      );
    } catch (e) {
      usageError(`error: ${(e as Error).message}`);
    }
    return;
  }

  const host = envValue("HQ_RELAY_HOST") ?? "127.0.0.1";
  if (!LOOPBACK.has(host)) usageError("HQ_RELAY_HOST must be 127.0.0.1, ::1 or localhost");
  const portEnv = envValue("HQ_RELAY_PORT");
  const portText = port ?? portEnv ?? "8787";
  if (portEnv !== undefined && !/^\d{1,5}$/.test(portEnv)) usageError("HQ_RELAY_PORT must be a number from 0 to 65535");
  if (!/^\d{1,5}$/.test(portText) || Number(portText) > 65535) usageError("the port must be a number from 0 to 65535");
  const lockEnv = envValue("HQ_RELAY_LOCKOUT_SECONDS");
  const lockText = lockEnv ?? "600";
  if (!/^\d{1,6}$/.test(lockText) || Number(lockText) < 1 || Number(lockText) > 86_400)
    usageError("HQ_RELAY_LOCKOUT_SECONDS must be a whole number from 1 to 86400");

  const machineEnv = envValue("HQ_RELAY_MACHINE");
  if (machineEnv === "") usageError("HQ_RELAY_MACHINE is set but empty");

  const seconds = (name: string, fallback: number): number => {
    const v = envValue(name) ?? String(fallback);
    if (!/^\d{1,5}$/.test(v) || Number(v) < 1 || Number(v) > 86_400)
      usageError(`${name} must be a whole number from 1 to 86400`);
    return Number(v);
  };
  const startingSeconds = seconds("HQ_RELAY_STARTING_SECONDS", STARTING_SECONDS);
  const launchSeconds = seconds("HQ_RELAY_LAUNCH_SECONDS", LAUNCH_SECONDS);

  try {
    heartbeatMs(); // the relay does not beat, but an invalid setting is refused here too
    const relay = createRelay({
      host,
      port: Number(portText),
      keysFile,
      machineFile: machineEnv ?? defaultMachineFile(),
      lockoutSeconds: Number(lockText),
      staleSeconds: staleMs() / 1000,
      starterFile,
      appFolder: appEnv ?? defaultAppFolder(),
      startingSeconds,
      launchSeconds,
    });
    const a = await relay.listen();
    process.stdout.write(`${JSON.stringify({ listening: `${a.host === "::1" ? "[::1]" : a.host}:${a.port}` })}\n`);
    // Started by relay-supervisor.ts with an IPC channel: never outlive it (#132).
    if (process.connected) process.on("disconnect", () => process.exit(0));
  } catch (e) {
    usageError(`error: ${(e as Error).message}`);
  }
}

if (import.meta.main) await main(process.argv.slice(2));
