// #121: a temporary channel store and an app that reads it. Never the owner's store: the service always
// gets a file in a folder under the system's temp folder.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "../../src/server/app.ts";
import { createMessagesService } from "../../src/server/messages/service.ts";
import { noGh } from "./gh.ts";
import { stubRegistry } from "./registry.ts";

export const PORT = 5193;
export const NOW = new Date("2026-12-29T12:00:00.000Z");
export const HOUR = 3_600_000;
export const HEADERS = { Host: `127.0.0.1:${PORT}` };

/** An ISO time `ms` before NOW. */
export const ago = (ms: number): string => new Date(NOW.getTime() - ms).toISOString();

export const threadId = (key: string): string => crypto.createHash("sha256").update(key).digest("hex").slice(0, 32);
/** The id of the thread of a session; `name` is already normalized. */
export const sessionThread = (name: string): string => threadId(`session:${name}`);
export const anyThread = (account = ""): string => threadId(`any:${account}`);

let counter = 0;

export type Fields = Record<string, unknown>;

/** A message line as the CLI writes it: a notice of session "alpha", one hour old, unless changed. */
export function message(fields: Fields = {}): string {
  return JSON.stringify({
    type: "message",
    v: 2,
    id: `m${++counter}`,
    session: "alpha",
    account: null,
    text: "hello",
    choices: [],
    from: "machine",
    created: ago(HOUR),
    kind: "notice",
    ...fields,
  });
}
export const answerEvent = (id: string, text: string, from: string) =>
  JSON.stringify({ type: "answer", id, text, from, at: ago(0) });
export const takenEvent = (id: string) => JSON.stringify({ type: "taken", id, by: "listener-1", at: ago(0) });
export const deletedEvent = (id: string) => JSON.stringify({ type: "deleted", id, at: ago(0) });

export const tempDir = (): string => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "hq-messages-")));

export const asStore = (lines: string[]): string => lines.map((l) => `${l}\n`).join("");

type Service = Parameters<typeof createMessagesService>[0];

/** An app over its own temporary store. `lines === null`: no store file. */
export function harness(lines: string[] | null = [], opts: { readFile?: Service["readFile"] } = {}) {
  const dir = tempDir();
  const file = path.join(dir, "store.jsonl");
  if (lines !== null) fs.writeFileSync(file, asStore(lines));
  const app = createApp({
    port: () => PORT,
    ui: async (c) => c.html("<h1>Headquarters</h1>"),
    registry: stubRegistry(),
    gh: noGh,
    messages: createMessagesService({ file: () => file, now: () => NOW, ...opts }),
  });
  const get = (url: string, headers: Record<string, string> = {}) =>
    app.request(url, { headers: { ...HEADERS, ...headers } });
  /** The JSON of a 200 answer. */
  const read = async <T = Answer>(url: string): Promise<T> => {
    const res = await get(url);
    if (res.status !== 200) throw new Error(`GET ${url} answered ${res.status}`);
    return (await res.json()) as T;
  };
  return { dir, file, app, get, read };
}

export interface Row {
  id: string;
  title: string | null;
  account: string | null;
  time: string | null;
  preview: string;
  openQuestion: boolean;
  openTask: boolean;
}
export interface Item {
  id: string;
  sender: string;
  time: string | null;
  text: string;
  choices: string[];
  answer: { text: string; by: string } | null;
  cut: boolean;
  mark: string | null;
}
/** Every field of the three answers, so that one test type serves them all. */
export interface Answer {
  ok: boolean;
  code: string;
  threads: Row[];
  next: string | null;
  thread: { id: string; title: string | null; account: string | null };
  messages: Item[];
  older: string | null;
  reset: boolean;
  someUnreadable: boolean;
  text: string;
  choices: string[];
  answer: string | null;
}
