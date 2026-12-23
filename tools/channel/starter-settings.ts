// The settings of the channel starter (#119, ADR 0018 rule 2): starter.json in the channel folder of the user
// profile. It is the boundary of what the phone can start; the relay only reads it. One invalid value makes the
// whole file invalid. Reasons are fixed texts with a field name and index, never a value. node: modules and
// files in tools/ only (D9).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { refuseInsideRepo } from "./outside-repo.ts";
import { ACCOUNTS, type Account } from "./starter-records.ts";
import { normSession } from "./store.ts";

export const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const NAME_RE = /^[\p{L}\p{M}\p{Nd} ._'-]+$/u;
const MAX_NAME = 60;
const MAX_FOLDER = 400;
const MAX_BYTES = 256 * 1024;

export interface Project {
  id: string;
  name: string;
  folder: string;
}
export interface StarterSettings {
  launcher: { program: string; args: string[] };
  accounts: Account[];
  projects: Project[];
  models: string[];
}
export type SettingsResult = { settings: StarterSettings; reason?: never } | { settings?: never; reason: string };

export const defaultStarterFile = (): string => path.join(os.homedir(), ".headquarters", "channel", "starter.json");

class Invalid extends Error {}
const check = (ok: boolean, reason: string): void => {
  if (!ok) throw new Invalid(reason);
};
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const plainText = (v: unknown): v is string => typeof v === "string" && !/\p{Cc}/u.test(v);
function list(v: unknown, field: string): unknown[] {
  check(Array.isArray(v), `${field} must be a list`);
  return v as unknown[];
}

function launcher(v: unknown): StarterSettings["launcher"] {
  check(isObject(v), "launcher must be an object");
  const { program, args } = v as Record<string, unknown>;
  // trailing dots and spaces do not change what Windows runs
  check(
    plainText(program) && path.isAbsolute(program) && !/\.(cmd|bat)[. ]*$/i.test(program),
    "launcher.program must be the full path of a program, not a .cmd or .bat file",
  );
  return {
    program: program as string,
    args: list(args, "launcher.args").map((a, i) => {
      check(plainText(a), `launcher.args[${i}] must be a text without control characters`);
      return a as string;
    }),
  };
}

function projects(v: unknown): Project[] {
  const ids = new Set<string>();
  const names = new Set<string>();
  return list(v, "projects").map((p, i) => {
    check(isObject(p), `projects[${i}] must be an object`);
    const { id, name, folder } = p as Record<string, unknown>;
    check(typeof id === "string" && ID_RE.test(id), `projects[${i}].id must be 1 to 64 of A-Z a-z 0-9 _ -`);
    check(!ids.has(id as string), `projects[${i}].id is used twice`);
    ids.add(id as string);
    check(
      typeof name === "string" && NAME_RE.test(name) && [...name].length <= MAX_NAME && !/^ | $| {2}/.test(name),
      `projects[${i}].name must be 1 to 60 letters, digits, spaces or . _ ' - without a space at an end or twice`,
    );
    const key = normSession(name as string); // two equal names would share one session name
    check(!names.has(key), `projects[${i}].name is used twice`);
    names.add(key);
    check(
      plainText(folder) && folder.length <= MAX_FOLDER && path.isAbsolute(folder),
      `projects[${i}].folder must be the full path of a folder, at most 400 characters`,
    );
    return { id: id as string, name: name as string, folder: folder as string };
  });
}

function validate(v: unknown): StarterSettings {
  check(isObject(v), "the file is not a JSON object");
  const o = v as Record<string, unknown>;
  const program = launcher(o.launcher);
  const accounts: Account[] = [];
  list(o.accounts, "accounts").forEach((a, i) => {
    const known = ACCOUNTS.find((x) => x === a);
    check(known !== undefined && !accounts.includes(known), `accounts[${i}] must be C, P or L, each once`);
    accounts.push(known as Account);
  });
  const models = list(o.models === undefined ? [] : o.models, "models").map((m, i) => {
    check(typeof m === "string" && MODEL_RE.test(m), `models[${i}] is not a model name`);
    return m as string;
  });
  return { launcher: program, accounts, projects: projects(o.projects), models };
}

// At most MAX_BYTES + 1 bytes are read.
function readBytes(file: string): Buffer {
  for (let attempt = 1; ; attempt++) {
    let fd: number | undefined;
    try {
      check(fs.statSync(file).isFile(), "the settings file is not a file");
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
      if (e instanceof Invalid) throw e;
      const code = (e as NodeJS.ErrnoException).code;
      if (code === "ENOENT") throw new Invalid("the settings file does not exist");
      // an editor or a virus scanner may hold the file for a moment
      if ((code === "EPERM" || code === "EBUSY") && attempt < 5) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
        continue;
      }
      throw new Invalid("the settings file cannot be read");
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }
}

/** relayCli: this checkout's relay.ts; it goes into a quoted command of the start message. */
export function readStarterSettings(file: string, relayCli: string): SettingsResult {
  try {
    check(!/["`$!\p{Cc}]/u.test(relayCli), 'the path of this checkout holds one of " ` $ ! or a control character');
    try {
      refuseInsideRepo(file, "starter settings file");
    } catch (e) {
      throw new Invalid((e as Error).message);
    }
    const bytes = readBytes(file);
    check(bytes.length <= MAX_BYTES, "the settings file is larger than 256 KiB");
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    } catch {
      throw new Invalid("the settings file is not JSON in UTF-8");
    }
    return { settings: validate(parsed) };
  } catch (e) {
    return { reason: e instanceof Invalid ? e.message : "the settings file cannot be read" };
  }
}
