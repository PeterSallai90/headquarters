// #121, ADR 0021 rules 8 to 10: threads, ids, marks, order, paging and cuts. Pure; every answer is built
// field by field.
import { createHash } from "node:crypto";
import type {
  ChannelMessage,
  MessageAccount,
  MessageTextAnswer,
  MessageThreadHead,
  MessageThreadRow,
} from "../../shared/api.ts";
import { isFreshTask, isTask, type Msg, normSession } from "./store-read.ts";

const PAGE = 50;
const TEXT_MAX = 2000;
const LINE_MAX = 200;

export interface ThreadCursor {
  ms: number;
  id: string;
}

/** `<ms>.<thread id>` of the last row shown, or null when it has another form. */
export function parseThreadCursor(value: string): ThreadCursor | null {
  const m = /^(-?\d{1,16})\.([0-9a-f]{32})$/.exec(value);
  return m?.[1] && m[2] ? { ms: Number(m[1]), id: m[2] } : null;
}

export interface Thread {
  id: string;
  /** Every message of the thread, oldest first, the deleted ones too (a cursor may point at one). */
  all: Msg[];
  /** The messages that are shown; never empty. */
  shown: Msg[];
  anyAccount: MessageAccount | null;
  named: boolean;
}

const account = (value: unknown): MessageAccount | null =>
  value === "C" || value === "P" || value === "L" ? value : null;

const msOf = (m: Msg): number => Date.parse(m.created);
/** For the order inside a thread an invalid time counts as oldest. */
const orderKey = (m: Msg): number => {
  const ms = msOf(m);
  return Number.isNaN(ms) ? Number.NEGATIVE_INFINITY : ms;
};
const compare = <T extends number | string>(a: T, b: T): number => (a < b ? -1 : a > b ? 1 : 0);

const isoTime = (value: string): string | null => {
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
};

/** At most `max` characters, never half of a surrogate pair. */
function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  const last = text.charCodeAt(max - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}
const oneLine = (text: string): string => cut(text.replace(/\s+/g, " ").trim(), LINE_MAX);

export function buildThreads(messages: Msg[]): Thread[] {
  const names = new Map<string, string>(); // each different session name is normalized once
  const groups = new Map<string, { all: Msg[]; anyAccount: MessageAccount | null; named: boolean }>();
  for (const m of messages) {
    let name = names.get(m.session);
    if (name === undefined) {
      name = normSession(m.session);
      names.set(m.session, name);
    }
    const anyAccount = name === "" ? account(m.account) : null;
    const key = name === "" ? `any:${anyAccount ?? ""}` : `session:${name}`;
    const group = groups.get(key);
    if (group) group.all.push(m);
    else groups.set(key, { all: [m], anyAccount, named: name !== "" });
  }
  const threads: Thread[] = [];
  for (const [key, group] of groups) {
    group.all.sort((a, b) => compare(orderKey(a), orderKey(b))); // stable: equal times keep the file order
    const shown = group.all.filter((m) => m.state !== "deleted");
    if (shown.length === 0) continue;
    threads.push({ ...group, shown, id: createHash("sha256").update(key).digest("hex").slice(0, 32) });
  }
  return threads;
}

const newest = (t: Thread): Msg => t.shown[t.shown.length - 1] as Msg;

function head(t: Thread): MessageThreadHead {
  if (!t.named) return { id: t.id, title: null, account: t.anyAccount };
  const withAccount = t.shown.findLast((m) => account(m.account) !== null);
  return { id: t.id, title: oneLine(newest(t).session), account: account(withAccount?.account) };
}

const isOpenQuestion = (m: Msg): boolean => !isTask(m) && m.kind === "question" && m.state === "open";

function markOf(m: Msg, now: number): ChannelMessage["mark"] {
  if (m.state !== "open") return null;
  if (isTask(m)) return isFreshTask(m, now) ? "not-picked-up" : "too-old";
  return m.kind === "question" ? "waiting-answer" : null;
}

export function pageOfThreads(
  threads: Thread[],
  before: ThreadCursor | null,
  now: number,
): { threads: MessageThreadRow[]; next: string | null } {
  const sorted = threads.map((t) => ({ t, ms: msOf(newest(t)) || 0 }));
  sorted.sort((a, b) => compare(b.ms, a.ms) || compare(a.t.id, b.t.id));
  const rest = before ? sorted.filter((e) => e.ms < before.ms || (e.ms === before.ms && e.t.id > before.id)) : sorted;
  const page = rest.slice(0, PAGE);
  const last = page.at(-1);
  return {
    threads: page.map(({ t }) => ({
      ...head(t),
      time: isoTime(newest(t).created),
      preview: oneLine(newest(t).text),
      openQuestion: t.shown.some(isOpenQuestion),
      openTask: t.shown.some((m) => isTask(m) && markOf(m, now) === "not-picked-up"),
    })),
    next: last && rest.length > PAGE ? `${last.ms}.${last.t.id}` : null,
  };
}

const answeredBy = (from: string): "phone" | "voice" | "pc" => (from === "phone" || from === "voice" ? from : "pc");

function senderOf(m: Msg): ChannelMessage["sender"] {
  if (!isTask(m)) return "session";
  if (m.from === "phone") return "you-phone";
  return m.from === "voice" ? "you-voice" : "automated";
}

function toMessage(m: Msg, now: number): ChannelMessage {
  const text = cut(m.text, TEXT_MAX);
  const choices = m.choices.map((c) => cut(c, TEXT_MAX));
  const answer = m.answer ? { text: cut(m.answer.text, TEXT_MAX), by: answeredBy(m.answer.from) } : null;
  return {
    id: m.id,
    sender: senderOf(m),
    time: isoTime(m.created),
    text,
    choices,
    answer,
    cut:
      text !== m.text ||
      choices.some((c, i) => c !== m.choices[i]) ||
      (answer !== null && answer.text !== m.answer?.text),
    mark: markOf(m, now),
  };
}

/** The newest 50 messages before the message `before`; `reset` when that one is gone from the thread. */
export function pageOfMessages(
  t: Thread,
  before: string | null,
  now: number,
): { thread: MessageThreadHead; messages: ChannelMessage[]; older: string | null; reset: boolean } {
  const index = before === null ? -1 : t.all.findIndex((m) => m.id === before);
  const earlier = index < 0 ? t.shown : t.all.slice(0, index).filter((m) => m.state !== "deleted");
  const page = earlier.slice(-PAGE);
  return {
    thread: head(t),
    messages: page.map((m) => toMessage(m, now)),
    older: earlier.length > page.length ? (page[0]?.id ?? null) : null,
    reset: before !== null && index < 0,
  };
}

export function fullText(m: Msg): Extract<MessageTextAnswer, { ok: true }> {
  return { ok: true, text: m.text, choices: [...m.choices], answer: m.answer?.text ?? null };
}
