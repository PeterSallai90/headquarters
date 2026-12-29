// #121, ADR 0021: the only file in src/ that imports from tools/. Reads the channel store (read only, no
// lock), folds it and leaves out messages whose fields have a wrong type.
import { setTimeout as delay } from "node:timers/promises";
import { completeLines, fold, type Msg } from "../../../tools/channel/store.ts";

export { isFreshTask, isTask, normSession, storePath } from "../../../tools/channel/store.ts";
export type { Msg };

export type ReadFile = (file: string) => Promise<Buffer>;
export type StoreRead = { ok: true; messages: Msg[]; someUnreadable: boolean } | { ok: false };

export const MESSAGE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const RETRY_MS = 50;

const errorCode = (err: unknown): unknown => (err as { code?: unknown } | null)?.code;

const isWellTyped = (m: Msg): boolean =>
  MESSAGE_ID.test(m.id) &&
  typeof m.session === "string" &&
  typeof m.text === "string" &&
  typeof m.from === "string" &&
  typeof m.created === "string" &&
  Array.isArray(m.choices) &&
  m.choices.every((c) => typeof c === "string");

// The CLI may be replacing the file (Windows): those two codes are tried once more.
async function readOnceMore(file: string, readFile: ReadFile): Promise<Buffer> {
  try {
    return await readFile(file);
  } catch (err) {
    const code = errorCode(err);
    if (code !== "EPERM" && code !== "EBUSY") throw err;
    await delay(RETRY_MS);
    return readFile(file);
  }
}

/** The messages in the order of the file. Never throws; the log line holds the system's error code only. */
export async function readStore(file: string, readFile: ReadFile): Promise<StoreRead> {
  try {
    let content: Buffer;
    try {
      content = await readOnceMore(file, readFile);
    } catch (err) {
      if (errorCode(err) !== "ENOENT") throw err;
      content = Buffer.alloc(0);
    }
    const { msgs, corrupt } = fold(completeLines(content).lines);
    const all = [...msgs.values()];
    const messages = all.filter(isWellTyped);
    return { ok: true, messages, someUnreadable: corrupt > 0 || messages.length < all.length };
  } catch (err) {
    const code = errorCode(err);
    const logged = typeof code === "string" && /^[A-Z_]{1,40}$/.test(code) ? code : "UNKNOWN";
    console.error(`Channel store read failed: ${logged}`);
    return { ok: false };
  }
}
