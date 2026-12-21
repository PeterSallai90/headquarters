// Channel relay (#112): the long-poll cursor and "what changed since" as pure functions (ADR 0014).
// Cursor "v1.<end>.<h>": `end` is the byte offset after the last complete line of the store, `h` the first
// 16 hex characters of the SHA-256 of that line ("" for an empty store). It depends only on the file, so it
// survives a restart; after a rewrite (delete --old) the line is looked up by its hash.
import crypto from "node:crypto";
import { completeLines } from "./store.ts";

const CURSOR_RE = /^v1\.(0|[1-9]\d{0,14})\.([0-9a-f]{16})?$/;

const lineHash = (line: string): string => crypto.createHash("sha256").update(line).digest("hex").slice(0, 16);

export function makeCursor(end: number, lastLine: string): string {
  return `v1.${end}.${lastLine === "" ? "" : lineHash(lastLine)}`;
}

export function parseCursor(s: string): { end: number; hash: string } | null {
  if (typeof s !== "string") return null;
  const m = CURSOR_RE.exec(s);
  if (!m) return null;
  return { end: Number(m[1]), hash: m[2] ?? "" };
}

// The non-empty line that ends at byte offset `end` (the byte before `end` must be "\n"), or null.
function lineEndingAt(buf: Buffer, end: number): string | null {
  if (end <= 0 || end > buf.length || buf[end - 1] !== 0x0a) return null;
  let stop = end - 1; // index of the "\n" that ends the line
  while (stop > 0 && buf[stop - 1] === 0x0a) stop -= 1; // skip empty lines
  if (stop === 0) return null;
  const start = buf.lastIndexOf(0x0a, stop - 1) + 1;
  return buf.subarray(start, stop).toString("utf8");
}

function idsOf(lines: string[]): string[] {
  const seen = new Set<string>();
  for (const line of lines) {
    try {
      const ev = JSON.parse(line) as { type?: unknown; id?: unknown };
      if (typeof ev === "object" && ev !== null && typeof ev.type === "string" && typeof ev.id === "string")
        seen.add(ev.id);
    } catch {
      /* an unreadable line carries no id */
    }
  }
  return [...seen];
}

export function changesSince(buf: Buffer, cursor: string): { ids: string[]; cursor: string; reset: boolean } {
  const cur = completeLines(buf);
  const now = makeCursor(cur.end, cur.lastLine);
  const c = parseCursor(cursor);
  if (!c) return { ids: [], cursor: now, reset: true };
  // 1. fast path: the cursor's line is still at its offset
  if (c.end <= cur.end) {
    if (c.end === 0 && c.hash === "") return { ids: idsOf(cur.lines), cursor: now, reset: false };
    const line = lineEndingAt(buf, c.end);
    if (line !== null && c.hash !== "" && lineHash(line) === c.hash) {
      const after = completeLines(buf.subarray(c.end)).lines;
      return { ids: idsOf(after), cursor: now, reset: false };
    }
  }
  // 2. after a rewrite: look for the line by its hash, from the end backwards
  if (c.hash !== "") {
    for (let i = cur.lines.length - 1; i >= 0; i--) {
      if (lineHash(cur.lines[i]) === c.hash) return { ids: idsOf(cur.lines.slice(i + 1)), cursor: now, reset: false };
    }
  }
  // 3. the line is gone
  return { ids: [], cursor: now, reset: true };
}
