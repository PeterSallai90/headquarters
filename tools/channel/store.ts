// Channel store (#110, #112): types, path, complete-lines split and fold, shared by relay.ts (the CLI) and
// relay-server.ts (the HTTP relay) so both see the same message states. Pure; node: modules only (D9).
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
  state: "open" | "taken" | "answered" | "deleted";
  answer: Answer | null;
  takenBy: string | null;
  seen: boolean;
  [key: string]: unknown;
}
export type Ev = Record<string, unknown> & { type: string; id: string };

export const storePath = (): string =>
  process.env.HQ_CHANNEL_STORE || path.join(os.homedir(), ".headquarters", "channel", "store.jsonl");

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

export function fold(lines: string[]): { msgs: Map<string, Msg>; corrupt: number } {
  const msgs = new Map<string, Msg>();
  let corrupt = 0;
  for (const line of lines) {
    let ev: Ev;
    try {
      ev = JSON.parse(line);
      if (typeof ev !== "object" || ev === null || typeof ev.type !== "string" || typeof ev.id !== "string")
        throw new Error("shape");
    } catch {
      corrupt += 1;
      continue;
    }
    if (ev.type === "message") {
      if (msgs.has(ev.id)) continue;
      const { type: _t, ...rest } = ev;
      msgs.set(ev.id, {
        session: "",
        account: null,
        text: "",
        choices: [],
        from: "machine",
        created: "",
        ...rest,
        state: "open",
        answer: null,
        takenBy: null,
        seen: false,
      } as Msg);
      continue;
    }
    const m = msgs.get(ev.id);
    if (!m) continue;
    if (ev.type === "answer" && m.state !== "answered" && m.state !== "deleted") {
      m.answer = { text: String(ev.text), from: String(ev.from), at: String(ev.at) };
      m.state = "answered";
    } else if (ev.type === "taken" && m.state === "open") {
      m.state = "taken";
      m.takenBy = String(ev.by);
    } else if (ev.type === "seen") m.seen = true;
    else if (ev.type === "deleted") {
      m.state = "deleted";
      m.deletedAt = String(ev.at);
    }
  }
  return { msgs, corrupt };
}
