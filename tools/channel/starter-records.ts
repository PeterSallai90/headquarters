// What the channel starter started (#119, ADR 0018 rules 7 and 8): one small file per account in starter/
// next to the store, and an empty "<id>.heard" mark once the session's listener ran. Once a session has ended,
// an empty "<id>.stopped" mark tells its listener to end, and "<id>.gone" notes a record that a look dropped
// (#154). relay.ts loads this file, so it stays small. node: modules and store.ts only (D9).
import fs from "node:fs";
import path from "node:path";
import { normSession, storePath } from "./store.ts";

export const ACCOUNTS = ["C", "P", "L"] as const;
export type Account = (typeof ACCOUNTS)[number];

export interface StarterRecord {
  v: 1;
  id: string;
  project: string;
  session: string;
  account: Account;
  model: string | null;
  createdAt: string;
  pid: number | null; // both null until the launcher answered
  processStart: string | null;
  tied?: true; // the listen command of its start message has --start-id; missing: started before #154
}

const MAX_BYTES = 4096;
const TRIES = 5;
const RETRY_MS = 50;
const BUSY = ["EPERM", "EBUSY", "EACCES"]; // Windows: a read, rename or removal can collide with another one
const MARK_KEEP_MS = 7 * 24 * 3600 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/; // it is part of file names

export const starterDir = (): string => path.join(path.dirname(storePath()), "starter");
const recordFile = (account: Account): string => path.join(starterDir(), `${account}.json`);
const heardFile = (id: string): string => path.join(starterDir(), `${id}.heard`);
export const outputFile = (id: string): string => path.join(starterDir(), `${id}.out`);
const markFile = (id: string, kind: "stopped" | "gone"): string => path.join(starterDir(), `${id}.${kind}`);
export const isStartId = (id: string): boolean => UUID.test(id);

function whileBusy<T>(fn: () => T): T {
  for (let attempt = 1; ; attempt++) {
    try {
      return fn();
    } catch (e) {
      if (attempt >= TRIES || !BUSY.includes((e as NodeJS.ErrnoException).code ?? "")) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RETRY_MS);
    }
  }
}

function parse(text: string, account: Account): StarterRecord | null {
  let r: Partial<StarterRecord> | null;
  try {
    r = JSON.parse(text) as Partial<StarterRecord> | null;
  } catch {
    return null;
  }
  if (typeof r !== "object" || r === null || r.v !== 1 || r.account !== account) return null;
  const { id, project, session, model, createdAt, pid, processStart } = r;
  if (typeof id !== "string" || !UUID.test(id)) return null;
  if (typeof project !== "string" || typeof session !== "string" || typeof createdAt !== "string") return null;
  if (model !== null && typeof model !== "string") return null;
  const unstarted = pid === null && processStart === null;
  const started = typeof pid === "number" && Number.isInteger(pid) && typeof processStart === "string";
  return unstarted || started ? (r as StarterRecord) : null;
}

/** null when there is no usable record. Throws when the file is there but cannot be read. */
export function readRecord(account: Account): StarterRecord | null {
  const file = recordFile(account);
  try {
    return whileBusy(() => (fs.statSync(file).size > MAX_BYTES ? null : parse(fs.readFileSync(file, "utf8"), account)));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

export function writeRecord(record: StarterRecord): void {
  const file = recordFile(record.account);
  const tmp = path.join(starterDir(), `${record.account}.${record.id}.tmp`);
  fs.mkdirSync(starterDir(), { recursive: true });
  try {
    fs.writeFileSync(tmp, JSON.stringify(record), "utf8");
    whileBusy(() => fs.renameSync(tmp, file));
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

/** Removes the record of this start (never a later one's) and its files. A failure is left for the next look. */
export function removeRecord(record: StarterRecord): void {
  try {
    if (readRecord(record.account)?.id === record.id)
      whileBusy(() => fs.rmSync(recordFile(record.account), { force: true }));
    fs.rmSync(heardFile(record.id), { force: true });
    fs.rmSync(outputFile(record.id), { force: true });
  } catch {
    // busy
  }
}

export const wasHeard = (id: string): boolean => fs.existsSync(heardFile(id));

// A start id comes from a request or a presence file and becomes part of a file name: every mark function checks
// it. Only a mark that is there counts: existsSync is false on any file system error.
const hasMark = (id: string | undefined, kind: "stopped" | "gone"): boolean =>
  id !== undefined && isStartId(id) && fs.existsSync(markFile(id, kind));

function setMark(id: string, kind: "stopped" | "gone"): boolean {
  if (!isStartId(id)) return false;
  try {
    whileBusy(() => {
      fs.mkdirSync(starterDir(), { recursive: true });
      fs.writeFileSync(markFile(id, kind), "");
    });
    return true;
  } catch {
    return false;
  }
}

/** True once the session of this start has ended and a stop was asked for: its listener ends itself. */
export const isStopped = (startId: string | undefined): boolean => hasMark(startId, "stopped");

/** Only after the session's process is known to have ended. Never throws. */
export function markStopped(id: string): void {
  if (!setMark(id, "stopped")) return;
  try {
    fs.rmSync(markFile(id, "gone"), { force: true });
  } catch {
    // left for removeOrphans
  }
}

/** The record is dropped because its process has ended: a later stop may still mark it as stopped. */
export function markGone(id: string): void {
  setMark(id, "gone");
}

export const wasGone = (id: string): boolean => hasMark(id, "gone");

/** Called by `listen` after its first beat. Never throws: listening matters more. */
export function markHeard(session: string, account: string, startId?: string): void {
  try {
    const known = ACCOUNTS.find((a) => a === account);
    const record = known ? readRecord(known) : null;
    if (!record) return;
    // a listener with a start id counts for that start only, never for a later one of the same name
    const its = startId === undefined ? normSession(record.session) === normSession(session) : record.id === startId;
    if (its) fs.writeFileSync(heardFile(record.id), "");
  } catch {
    // no mark
  }
}

/**
 * Removes leftover launcher output, heard marks and temporary files that belong to no record. The stopped and
 * gone marks outlive their record, because the old listener may still need them: they go after 7 days.
 */
export function removeOrphans(): void {
  try {
    const known = new Set(ACCOUNTS.map((a) => readRecord(a)?.id));
    for (const name of fs.readdirSync(starterDir())) {
      const id = /^(.+)\.(?:out|heard)$/.exec(name)?.[1];
      const file = path.join(starterDir(), name);
      const aged = /\.(?:stopped|gone)$/.test(name) && Math.abs(Date.now() - fs.statSync(file).mtimeMs) > MARK_KEEP_MS;
      // records are written without a pause, so a temporary file seen here is left from a crash
      if (name.endsWith(".tmp") || aged || (id !== undefined && !known.has(id))) fs.rmSync(file, { force: true });
    }
  } catch {
    // busy: the next start sees them again
  }
}
