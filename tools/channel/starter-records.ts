// What the channel starter started (#119, ADR 0018 rules 7 and 8): one small file per account in starter/
// next to the store, and an empty "<id>.heard" mark once the session's listener ran. relay.ts loads this file,
// so it stays small. node: modules and store.ts only (D9).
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
}

const MAX_BYTES = 4096;
const TRIES = 5;
const RETRY_MS = 50;
const BUSY = ["EPERM", "EBUSY", "EACCES"]; // Windows: a read, rename or removal can collide with another one
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/; // it is part of file names

export const starterDir = (): string => path.join(path.dirname(storePath()), "starter");
const recordFile = (account: Account): string => path.join(starterDir(), `${account}.json`);
const heardFile = (id: string): string => path.join(starterDir(), `${id}.heard`);
export const outputFile = (id: string): string => path.join(starterDir(), `${id}.out`);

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

/** Called by `listen` after its first beat. Never throws: listening matters more. */
export function markHeard(session: string, account: string): void {
  try {
    const known = ACCOUNTS.find((a) => a === account);
    const record = known ? readRecord(known) : null;
    if (record && normSession(record.session) === normSession(session)) fs.writeFileSync(heardFile(record.id), "");
  } catch {
    // no mark
  }
}

/** Removes leftover launcher output, marks and temporary files that belong to no record. */
export function removeOrphans(): void {
  try {
    const known = new Set(ACCOUNTS.map((a) => readRecord(a)?.id));
    for (const name of fs.readdirSync(starterDir())) {
      const id = /^(.+)\.(?:out|heard)$/.exec(name)?.[1];
      // records are written without a pause, so a temporary file seen here is left from a crash
      if (name.endsWith(".tmp") || (id !== undefined && !known.has(id)))
        fs.rmSync(path.join(starterDir(), name), { force: true });
    }
  } catch {
    // busy: the next start sees them again
  }
}
