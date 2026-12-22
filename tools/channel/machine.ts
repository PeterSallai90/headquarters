// Which PC this is (#120, ADR 0014): a random id and an optional label in a small local file. The relay
// creates the file once and never overwrites it. Messages are fixed texts: never the content or the real path.
// node: modules and files in tools/ only (D9).
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { refuseInsideRepo } from "./outside-repo.ts";

export interface Machine {
  id: string;
  label: string;
}

const MAX_BYTES = 4096;
const MAX_LABEL = 40;
const READ_RETRIES = 5;
const UUID4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const LOCATION = "Location: HQ_RELAY_MACHINE, default <home>/.headquarters/channel/machine.json";

export const defaultMachineFile = (): string => path.join(os.homedir(), ".headquarters", "channel", "machine.json");

const failure = (text: string): Error => new Error(`${text}. ${LOCATION}`);
const invalid = (reason: string): Error =>
  new Error(
    `the machine file is invalid (${reason}). Correct it, or delete it to get a new id (the phone then sees ` +
      `a new PC). ${LOCATION}`,
  );

const pause = (ms: number): void => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// At most MAX_BYTES + 1 bytes; null when the file does not exist.
function readBytes(file: string): Buffer | null {
  for (let attempt = 0; ; attempt++) {
    let fd: number | undefined;
    try {
      fd = fs.openSync(file, "r");
      const buf = Buffer.alloc(MAX_BYTES + 1);
      let size = 0;
      let n = 1;
      while (n > 0 && size < buf.length) {
        n = fs.readSync(fd, buf, size, buf.length - size, null);
        size += n;
      }
      return buf.subarray(0, size);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === "ENOENT") return null;
      // an editor or a virus scanner may hold the file for a moment
      if ((code === "EPERM" || code === "EBUSY") && attempt < READ_RETRIES) {
        pause(50);
        continue;
      }
      throw failure("the machine file cannot be read");
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }
}

function parse(bytes: Buffer): Machine {
  if (bytes.length > MAX_BYTES) throw invalid("larger than 4096 bytes");
  let v: unknown;
  try {
    // drops a byte order mark, and refuses another encoding instead of returning a broken label
    v = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw invalid("not JSON in UTF-8");
  }
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw invalid("not a JSON object");
  const { id, label = "" } = v as { id?: unknown; label?: unknown };
  if (typeof id !== "string" || !UUID4.test(id)) throw invalid("the id is missing or not a random UUID");
  if (typeof label !== "string" || [...label].length > MAX_LABEL || /\p{Cc}/u.test(label) || !label.isWellFormed())
    throw invalid("the label must be text of at most 40 characters without control characters");
  return { id: id.toLowerCase(), label };
}

/** null when the file does not exist. Throws when it is invalid. Never writes. */
export function readMachine(file: string): Machine | null {
  try {
    refuseInsideRepo(file, "machine file");
  } catch (e) {
    throw failure((e as Error).message);
  }
  const bytes = readBytes(file);
  return bytes === null ? null : parse(bytes);
}

// Writes a complete temporary file and links it into place: atomic, and it never replaces a file.
function create(file: string): void {
  const tmp = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const fd = fs.openSync(tmp, "wx", 0o600);
    try {
      fs.writeFileSync(fd, `${JSON.stringify({ id: crypto.randomUUID(), label: "" }, null, 2)}\n`);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    try {
      fs.linkSync(tmp, file);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; // EEXIST: another relay was first
    }
  } catch {
    throw failure("the machine file cannot be created");
  } finally {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // a leftover temporary file is harmless
    }
  }
}

export function loadOrCreateMachine(file: string): Machine {
  const found = readMachine(file);
  if (found) return found;
  create(file);
  const made = readMachine(file);
  if (!made) throw failure("the machine file cannot be read");
  return made;
}
