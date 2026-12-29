// Listener presence (#118, ADR 0014): one small file per running `listen` in presence/ next to the store, so
// the CLI and the relay can tell whether a session is listening. It prints nothing and never touches the
// store. node: modules and store.ts only (D9).
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { storePath } from "./store.ts";

export interface Listener {
  session: string;
  account: "" | "C" | "P" | "L";
  pid: number;
  startId?: string; // of a listener that the channel starter's session started (#154)
}

const MAX_FILE_BYTES = 4096;
const READ_TRIES = 3;
const WRITE_TRIES = 5;
const RETRY_MS = 50;
const BUSY = ["EPERM", "EBUSY", "EACCES"]; // Windows: a read, rename or removal can collide with another one

export const presenceDir = (): string => path.join(path.dirname(storePath()), "presence");

function settingMs(name: string, defaultSeconds: number): number {
  const v = process.env[name];
  if (v === undefined) return defaultSeconds * 1000;
  const n = Number(v); // "" is 0 and so refused
  if (!(n > 0 && n <= 86_400)) throw new Error(`${name} must be a number of seconds above 0 and at most 86400`);
  return n * 1000;
}
export const heartbeatMs = (): number => settingMs("HQ_CHANNEL_HEARTBEAT_SECONDS", 30);
export const staleMs = (): number => settingMs("HQ_CHANNEL_STALE_SECONDS", 90);

const errorCode = (e: unknown): string => (e as NodeJS.ErrnoException).code ?? "";

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0); // signal 0 only asks
    return true;
  } catch (e) {
    return errorCode(e) === "EPERM"; // it exists but belongs to someone else
  }
}

interface Content {
  who: Listener;
  beat: number;
  mtimeMs: number;
}

const positive = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0;

// null: not a presence file. "busy": it could not be opened just now.
function readPresence(file: string): Content | "busy" | null {
  for (let attempt = 1; ; attempt++) {
    try {
      const st = fs.statSync(file);
      if (!st.isFile() || st.size > MAX_FILE_BYTES) return null;
      const data = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown> | null;
      if (typeof data !== "object" || data === null) return null;
      const { v, session, account, pid, beat, startId } = data;
      if (v !== 1 || typeof session !== "string" || !positive(pid) || !positive(beat)) return null;
      if (account !== "" && account !== "C" && account !== "P" && account !== "L") return null;
      const who: Listener = { session, account, pid };
      if (typeof startId === "string") who.startId = startId;
      return { who, beat, mtimeMs: st.mtimeMs };
    } catch (e) {
      if (!BUSY.includes(errorCode(e))) return null;
      if (attempt >= READ_TRIES) return "busy"; // no pause: the relay must not block
    }
  }
}

interface Seen {
  who: Listener;
  beat: number;
  seenAt: number; // the last look, monotonic
  recentAt: number; // when the listener was last known to beat, monotonic
}

// The liveness rule of ADR 0014, point 13. A reader remembers what it saw, on its own monotonic clock; the
// wall clock only judges the file time at a first look (or after a long gap).
export function createReader(
  stale: number,
  deps: Partial<{ mono(): number; wall(): number; alive(pid: number): boolean }> = {},
): { live(dir: string): Listener[] } {
  const mono = deps.mono ?? (() => performance.now());
  const wall = deps.wall ?? (() => Date.now());
  const alive = deps.alive ?? processExists;
  let memory = new Map<string, Seen>();

  function look(file: string, prev: Seen | undefined, now: number): Seen | undefined {
    const content = readPresence(file);
    if (content === "busy") return prev && alive(prev.who.pid) ? prev : undefined;
    if (content === null || !alive(content.who.pid)) return undefined;
    const { who, beat, mtimeMs } = content;
    let recentAt: number;
    if (prev && beat === prev.beat) recentAt = prev.recentAt;
    else if (prev && now - prev.seenAt < stale) recentAt = now;
    else {
      const age = Math.abs(wall() - mtimeMs);
      recentAt = age < stale ? now - age : Number.NEGATIVE_INFINITY;
    }
    return { who, beat, seenAt: now, recentAt };
  }

  return {
    live(dir) {
      let names: string[] = [];
      try {
        names = fs.readdirSync(dir).filter((n) => n.endsWith(".json"));
      } catch {
        /* no folder: nobody listens */
      }
      const now = mono();
      const next = new Map<string, Seen>(); // files that are gone are forgotten
      const found: Listener[] = [];
      for (const name of names) {
        const seen = look(path.join(dir, name), memory.get(name), now);
        if (!seen) continue;
        next.set(name, seen);
        if (now - seen.recentAt < stale) found.push(seen.who);
      }
      memory = next;
      return found;
    },
  };
}

// For the listener only (it pauses): runs fn again while the file is busy.
function whileBusy(fn: () => void): void {
  for (let attempt = 1; ; attempt++) {
    try {
      fn();
      return;
    } catch (e) {
      if (attempt >= WRITE_TRIES || !BUSY.includes(errorCode(e))) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RETRY_MS);
    }
  }
}

// The presence file of this process. onFail gets an error code only (a message would hold the path).
export function createWriter(
  dir: string,
  who: { session: string; account: string; startId?: string },
  heartbeat: number,
  onFail: (code: string) => void,
): { beat(): void; tick(): void; remove(): void } {
  const id = randomUUID();
  const file = path.join(dir, `${id}.json`);
  const tmp = path.join(dir, `${id}.tmp`);
  let count = 0;
  let lastMono = 0;
  let lastWall = 0;

  const discard = (f: string): void => {
    try {
      whileBusy(() => fs.rmSync(f, { force: true }));
    } catch {
      /* a leftover is never shown once this process is gone, and the cleanup removes it */
    }
  };
  function beat(): void {
    count += 1;
    lastMono = performance.now();
    lastWall = Date.now();
    try {
      fs.mkdirSync(dir, { recursive: true });
      const { session, account, startId } = who;
      const at = new Date().toISOString();
      const content = { v: 1, session, account, pid: process.pid, beat: count, at, startId }; // no id: left out
      fs.writeFileSync(tmp, JSON.stringify(content), "utf8");
      whileBusy(() => fs.renameSync(tmp, file)); // a reader never sees half a file
    } catch (e) {
      discard(tmp);
      onFail(errorCode(e) || "UNKNOWN");
    }
  }
  return {
    beat,
    // Beats when the interval passed, or at once after the wall clock jumped against the monotonic one (clock
    // change, standby), so that the file time is right again for a reader's first look.
    tick() {
      const passed = performance.now() - lastMono;
      if (passed >= heartbeat || Math.abs(Date.now() - lastWall - passed) >= heartbeat) beat();
    },
    remove() {
      discard(file);
      discard(tmp);
    },
  };
}

// Removes crash leftovers: presence and temporary files whose time is at least `stale` away from now.
export function cleanPresence(dir: string, stale: number): void {
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    if (!name.endsWith(".json") && !name.endsWith(".tmp")) continue;
    const file = path.join(dir, name);
    try {
      const st = fs.statSync(file);
      if (st.isFile() && Math.abs(Date.now() - st.mtimeMs) >= stale) fs.rmSync(file, { force: true });
    } catch {
      /* gone or busy: the next cleanup sees it again */
    }
  }
}
