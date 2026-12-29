// Channel store (#110, #112): types, path, complete-lines split and fold, shared by relay.ts (the CLI),
// relay-server.ts (the HTTP relay) and the Messages page (#121) so all see the same message states. Pure; node: modules only (D9).
import os from "node:os";
import path from "node:path";

export interface Answer {
  text: string;
  from: string;
  at: string;
}
export interface Msg {
  id: string;
  session: string;
  account: string | null;
  text: string;
  choices: string[];
  from: string;
  created: string;
  // "closed": only notices. They take no answer.
  state: "open" | "taken" | "answered" | "deleted" | "closed";
  kind?: string; // question | notice | task; missing in the oldest stores
  answer: Answer | null;
  takenBy: string | null;
  seen: boolean;
  seenBy: string[]; // session names that were told about it (#128)
  [key: string]: unknown;
}
export type Ev = Record<string, unknown> & { type: string; id: string };

export const storePath = (): string =>
  process.env.HQ_CHANNEL_STORE || path.join(os.homedir(), ".headquarters", "channel", "store.jsonl");

export const TASK_MAX_AGE_MS = 86_400_000; // 24 hours (D30)

export function isTask(m: Pick<Msg, "kind" | "from">): boolean {
  return m.kind === "task" || (m.kind === undefined && m.from !== "machine");
}
// false for an invalid time: such a task is never taken, it is mentioned instead
export const isFreshTask = (m: Pick<Msg, "created">, now: number): boolean =>
  now - Date.parse(m.created) <= TASK_MAX_AGE_MS;

// Session names compare without case, extra spaces and a trailing part in brackets.
export function normSession(s: string): string {
  return s
    .trim()
    .replace(/\s*\([^)]*\)$/, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

// The lines up to the last "\n" (an unterminated last line is a write in progress and is ignored), without
// empty lines. `end` is the BYTE offset after the last "\n"; `lastLine` is the last non-empty line ("" if none).
export function completeLines(buf: Buffer): { lines: string[]; end: number; lastLine: string } {
  const cut = buf.lastIndexOf(0x0a);
  if (cut < 0) return { lines: [], end: 0, lastLine: "" };
  const lines = buf
    .subarray(0, cut)
    .toString("utf8")
    .split("\n")
    .filter((l) => l !== "");
  return { lines, end: cut + 1, lastLine: lines.at(-1) ?? "" };
}

// One line of the store as an event, or null when it is unreadable.
function parseEvent(line: string): Ev | null {
  try {
    const ev = JSON.parse(line) as Ev;
    return typeof ev === "object" && ev !== null && typeof ev.type === "string" && typeof ev.id === "string"
      ? ev
      : null;
  } catch {
    return null;
  }
}

function foldEvents(events: Ev[]): Map<string, Msg> {
  const msgs = new Map<string, Msg>();
  // Questions without choices written before #129 (no "v"): they were replies, so they read as notices.
  const oldReplies: Msg[] = [];
  for (const ev of events) {
    if (ev.type === "message") {
      if (msgs.has(ev.id)) continue;
      const { type: _t, v, ...rest } = ev;
      const msg = {
        session: "",
        account: null,
        text: "",
        choices: [],
        from: "machine",
        created: "",
        ...rest,
        state: rest.kind === "notice" ? "closed" : "open",
        answer: null,
        takenBy: null,
        seen: false,
        seenBy: [],
      } as Msg;
      msgs.set(ev.id, msg);
      const current = typeof v === "number" && v >= 2;
      if (!current && msg.kind === "question" && !msg.choices?.length) oldReplies.push(msg);
      continue;
    }
    const m = msgs.get(ev.id);
    if (!m) continue;
    if (ev.type === "answer" && m.state !== "answered" && m.state !== "deleted" && m.state !== "closed") {
      m.answer = { text: String(ev.text), from: String(ev.from), at: String(ev.at) };
      m.state = "answered";
    } else if (ev.type === "taken" && m.state === "open") {
      m.state = "taken";
      m.takenBy = String(ev.by);
    } else if (ev.type === "seen") {
      m.seen = true;
      if (typeof ev.session === "string" && ev.session !== "" && !m.seenBy.includes(ev.session))
        m.seenBy.push(ev.session);
    } else if (ev.type === "deleted") {
      m.state = "deleted";
      m.deletedAt = String(ev.at);
    }
  }
  // Only after the last event: an answered or deleted one keeps its kind and state.
  for (const m of oldReplies) {
    if (m.state !== "open") continue;
    m.kind = "notice";
    m.state = "closed";
  }
  return msgs;
}

export function fold(lines: string[]): { msgs: Map<string, Msg>; corrupt: number } {
  const events = lines.map(parseEvent).filter((ev) => ev !== null);
  return { msgs: foldEvents(events), corrupt: lines.length - events.length };
}

const OLD_MS = 7 * 86_400_000;
const FINISHED: ReadonlySet<Msg["state"]> = new Set(["answered", "deleted", "closed", "taken"]);

// The lines that stay after removing every finished message whose newest event is older than 7 days (#129).
// `removed` counts messages. Open ones, messages without a valid time and unreadable lines stay.
export function dropOld(lines: string[], now: number): { keep: string[]; removed: number } {
  const parsed = lines.map((line) => ({ line, ev: parseEvent(line) }));
  const events = parsed.map((p) => p.ev).filter((ev) => ev !== null);
  const newest = new Map<string, number>();
  for (const ev of events) {
    const t = Date.parse(String(ev.created ?? ev.at ?? ""));
    if (Number.isFinite(t)) newest.set(ev.id, Math.max(newest.get(ev.id) ?? t, t));
  }
  const drop = new Set<string>();
  for (const m of foldEvents(events).values())
    if (FINISHED.has(m.state) && now - (newest.get(m.id) ?? now) > OLD_MS) drop.add(m.id);
  return { keep: parsed.filter((p) => p.ev === null || !drop.has(p.ev.id)).map((p) => p.line), removed: drop.size };
}
