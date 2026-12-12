// Reads the questions of an owner-question comment (docs/question-format.md). Pure: no I/O, no DOM, no Node API.
// It only extracts text; it never follows or acts on it. Patterns are anchored per line and the input is capped,
// so the run time stays linear on untrusted text.

export const MAX_QUESTIONS = 50;
export const MAX_OPTIONS = 26; // a..z, follows from the letters
export const MAX_INPUT_CHARS = 65_536; // GitHub's comment limit; text after it is ignored

export interface QuestionOption {
  letter: string; // "a".."z", always lower-case
  text: string;
  recommended: boolean;
}
export interface Question {
  number: number; // 1..n in order of appearance
  text: string;
  options: QuestionOption[];
  why: string | null;
  freeForm?: true; // free-form fallback with a number marker: the UI shows a "Question N" label, not "N."
  intro?: string; // free-form fallback only: lines written before the question, shown once as context
}

const HEADER = /^\s*(?:\*\*)?owner questions?\s*\(\d{1,2}\)\s*:?/i;
const STRONG = /^\s*(?:#{1,6}\s+)?(?:\*\*)?Q\d{1,2}[.):](?:\*\*)?(?:\s+|$)/i;
const WEAK = /^\s*(?:#{1,6}\s+)?(?:\*\*)?(?:question\s+\d{1,2}|\d{1,2}[.)])(?:\*\*)?[.:)]?(?:\s+|$)/i;
const WHY = /^\s*(?:\*\*)?why(?:\*\*)?\s*:/i;
const OPTION = /^\s*(?:[-*+]\s+)?(?:\*\*)?(?:option\s+)?(?:\(([a-z])\)|([a-z])[.):])(?:\*\*)?[.):]?(?:\s+|$)/i;
const INLINE_SRC = "(?<![\\p{L}\\p{N}])(?:\\(([a-zA-Z])\\)|([a-zA-Z])\\))(?=\\s)";
const SENTENCE_TAIL = /[.!?]\s+(?:recommend|why\s*:)/i;
const OPTION_WORD = /\boption\s+([a-z])\b/gi;
const NOT_RECOMMENDED = /(?<!\bnot\s)\brecommended\b/i;
const RECOMMENDATION =
  /\brecommendation\b[^:\n]{0,60}:\s*(?:option\s+([a-z])\b|\(([a-z])\)|([a-z])(?=[.,;)](?:\s|$)|\s*$))/gi;
const MARK = "(recommended)";

interface Opt {
  letter: string;
  lines: string[];
  raw: string[];
}
interface Draft {
  kind: "strong" | "weak" | "implicit";
  head: string; // the written start line (weak drafts fold back as text)
  text: string[];
  options: Opt[];
  why: string | null;
  scope: string[];
  intro?: string[];
}

const nextLetter = (l: string): string => String.fromCharCode(l.charCodeAt(0) + 1);

function stripTrail(s: string): string {
  let t = s.trimEnd();
  for (let n = 0; n < 3; n++) {
    const last = t.at(-1);
    if (last === "," || last === ";") {
      t = t.slice(0, -1).trimEnd();
      continue;
    }
    const lower = t.slice(-4).toLowerCase();
    if (lower.endsWith(" or") || lower.endsWith(" and")) {
      t = t.slice(0, lower.endsWith(" or") ? -3 : -4).trimEnd();
      continue;
    }
    break;
  }
  return t;
}

/** Inline markers `(a) x (b) y` or `a) x, b) y`: only when they run a, b, ... consecutively, at least two. */
function splitInline(line: string): { prefix: string; segs: { letter: string; text: string }[] } | null {
  const re = new RegExp(INLINE_SRC, "gu");
  const marks: { start: number; end: number; letter: string }[] = [];
  let expected = "a";
  for (let m = re.exec(line); m !== null; m = re.exec(line)) {
    const letter = (m[1] ?? m[2] ?? "").toLowerCase();
    if (letter !== expected) break;
    marks.push({ start: m.index, end: m.index + m[0].length, letter });
    expected = nextLetter(expected);
  }
  if (marks.length < 2) return null;
  const segs = marks.map((mk, i) => {
    const next = marks[i + 1];
    let text = line.slice(mk.end, next ? next.start : line.length);
    if (!next) {
      const cut = text.search(SENTENCE_TAIL);
      if (cut >= 0) text = text.slice(0, cut + 1);
    }
    return { letter: mk.letter, text: stripTrail(text.trim()) };
  });
  return { prefix: line.slice(0, marks[0]?.start ?? 0).trim(), segs };
}

function endIndexWithoutTail(s: string): number {
  let e = s.length;
  while (e > 0 && ".* \t\r\n".includes(s.charAt(e - 1))) e--;
  return e;
}

function markRecommended(d: Draft, options: QuestionOption[]): void {
  // Rule 1: the whole option text ends with "(recommended)"; the marker is removed.
  let any = false;
  for (const o of options) {
    const e = endIndexWithoutTail(o.text);
    if (e >= MARK.length && o.text.slice(e - MARK.length, e).toLowerCase() === MARK) {
      o.recommended = true;
      o.text = o.text.slice(0, e - MARK.length).trimEnd();
      any = true;
    }
  }
  if (any) return;
  // Rule 2: "(recommended)" or the word anywhere in the option, not preceded by "not".
  for (const o of options) {
    if (NOT_RECOMMENDED.test(o.text)) {
      o.recommended = true;
      any = true;
    }
  }
  if (any) return;
  // Rule 3: a line "Recommendation: b." in the question's scope names an option.
  for (const line of d.scope) {
    for (const m of line.matchAll(RECOMMENDATION)) {
      const letter = (m[1] ?? m[2] ?? m[3] ?? "").toLowerCase();
      const hit = options.find((o) => o.letter === letter);
      if (hit) hit.recommended = true;
    }
  }
}

function build(drafts: Draft[]): Question[] {
  return drafts.map((d, i) => {
    const options = d.options.map((o) => ({ letter: o.letter, text: o.lines.join("\n"), recommended: false }));
    markRecommended(d, options);
    let text = d.text.join("\n").trim();
    if (text === "" && d.kind === "weak") text = d.head; // a bare marker is shown as written, never blank
    const q: Question = { number: i + 1, text, options, why: d.why };
    const intro = d.intro?.join("\n").trim();
    if (intro) q.intro = intro;
    if (d.kind === "weak") q.freeForm = true;
    return q;
  });
}

function parseOptionWords(text: string): Question[] {
  const letters = new Set<string>();
  let first = -1;
  for (const m of text.matchAll(OPTION_WORD)) {
    if (first < 0) first = m.index;
    letters.add((m[1] ?? "").toLowerCase());
  }
  const sorted = [...letters].sort();
  if (sorted.length < 2 || sorted.some((l, i) => l.charCodeAt(0) !== 97 + i)) return [];
  const draft: Draft = {
    kind: "implicit",
    head: "",
    text: [text.slice(0, first).trim()],
    options: sorted.map((letter) => ({ letter, lines: [], raw: [] })),
    why: null,
    scope: text.split("\n"),
  };
  return build([draft]);
}

export function parseQuestions(comment: string): Question[] {
  const input = comment.length > MAX_INPUT_CHARS ? comment.slice(0, MAX_INPUT_CHARS) : comment;
  const committed: Draft[] = [];
  let cur: Draft | null = null;
  let pending: string[] = [];
  let orphans: string[] = []; // context lines (e.g. a numbered list) that open no question; they join the next one
  const st: { lastOpt: Opt | null } = { lastOpt: null };

  const finish = (d: Draft | null): void => {
    if (!d) return;
    if (d.options.length < 2) {
      const back = [...d.text, ...d.options.flatMap((o) => o.raw)];
      if (d.kind === "strong") {
        d.text = back;
        d.options = [];
      } else {
        const prev = committed.at(-1);
        if (prev && prev.options.length === 0) prev.text.push(...(d.kind === "weak" ? [d.head, ...back] : back));
        else if (!prev) {
          const rest = d.kind === "weak" && d.text[0] !== undefined && d.head.endsWith(d.text[0]) ? 1 : 0;
          orphans.push(...(d.kind === "weak" ? [d.head, ...d.text.slice(rest)] : back));
        }
        return;
      }
    }
    if (committed.length < MAX_QUESTIONS) committed.push(d);
  };
  const start = (kind: Draft["kind"], head: string, text: string[]): Draft => ({
    kind,
    head,
    text,
    options: [],
    why: null,
    scope: [head, ...text].filter((s) => s !== ""),
  });
  const close = (): void => {
    if (cur) cur.scope.push(...pending);
    else orphans.push(...pending);
    finish(cur);
    cur = null;
    pending = [];
  };
  const addOptions = (letter: string, prefix: string, items: { letter: string; text: string }[], raw: string): void => {
    if (letter === "a" && (!cur || cur.options.length > 0)) {
      finish(cur);
      cur = start("implicit", "", [...orphans, ...pending, ...(prefix ? [prefix] : [])]);
      orphans = [];
      pending = [];
    } else {
      if (letter === "a" && cur && orphans.length > 0) {
        if (cur.kind === "weak" && !orphans.some((l) => WEAK.test(l))) cur.intro = orphans;
        else {
          // A numbered context list: the weak head ("2. bar") is context too, so it stays as written.
          if (cur.kind === "weak") {
            if (cur.text[0] !== undefined && cur.head.endsWith(cur.text[0])) cur.text.shift();
            cur.text.unshift(cur.head);
          }
          cur.text.unshift(...orphans);
        }
        orphans = [];
      }
      if (cur && prefix) cur.text.push(prefix);
    }
    if (!cur) return;
    cur.scope.push(...pending, raw);
    pending = [];
    for (const it of items) {
      const o: Opt = { letter: it.letter, lines: it.text ? [it.text] : [], raw: [raw] };
      cur.options.push(o);
      st.lastOpt = o;
    }
  };

  for (const rawLine of input.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "") {
      st.lastOpt = null;
      continue;
    }
    if (HEADER.test(rawLine)) {
      st.lastOpt = null;
      continue;
    }
    const strong = STRONG.exec(rawLine);
    const weak = strong ? null : WEAK.exec(rawLine);
    const lead = strong ?? weak;
    if (lead) {
      close();
      const rest = rawLine.slice(lead[0].length).trim();
      cur = start(strong ? "strong" : "weak", line, rest ? [rest] : []);
      st.lastOpt = null;
      continue;
    }
    if (WHY.test(rawLine)) {
      st.lastOpt = null;
      if (cur) {
        const why = rawLine.slice(rawLine.indexOf(":") + 1).trim();
        cur.why = why === "" ? null : why;
        cur.scope.push(line);
      }
      continue;
    }
    const inline = splitInline(line);
    if (inline) {
      addOptions("a", inline.prefix, inline.segs, line);
      continue;
    }
    const om = OPTION.exec(rawLine);
    if (om) {
      const letter = (om[1] ?? om[2] ?? "").toLowerCase();
      const last = cur?.options.at(-1);
      const fits = letter === "a" || (last !== undefined && letter === nextLetter(last.letter));
      if (fits) {
        addOptions(letter, "", [{ letter, text: line.slice(om[0].trimStart().length).trim() }], line);
        continue;
      }
    }
    if (st.lastOpt && /^[ \t]/.test(rawLine)) {
      st.lastOpt.lines.push(line);
      st.lastOpt.raw.push(line);
      cur?.scope.push(line);
      continue;
    }
    st.lastOpt = null;
    if (cur && cur.options.length === 0) {
      cur.text.push(line);
      cur.scope.push(line);
    } else {
      pending.push(line);
    }
  }
  close();

  const questions = build(committed);
  return questions.length > 0 ? questions : parseOptionWords(input);
}

// ---- Answer text (#58): one block "n. x" per question inside the owner's answer box ----

export const CUSTOM_VALUE = "CUSTOM RESPONSE ";
const BLOCK_START = /^(\d{1,3})\.(?:\s|$)/;

interface Block {
  n: number;
  start: number; // first line
  end: number; // one past the last line (the next block's first line, or the end)
}

function findBlocks(lines: string[]): Block[] {
  const blocks: Block[] = [];
  let open: Block | undefined;
  lines.forEach((line, i) => {
    const m = BLOCK_START.exec(line);
    if (!m) return;
    if (open) open.end = i;
    open = { n: Number(m[1]), start: i, end: lines.length };
    blocks.push(open);
  });
  return blocks;
}

/** The choice written in a block's first line: "custom", or the trimmed value (lower-case). */
function choiceOfLine(line: string): string {
  const rest = line.slice(line.indexOf(".") + 1).trim();
  return rest.startsWith(CUSTOM_VALUE.trim()) ? "custom" : rest.toLowerCase();
}

/** Current choice per question number, read from the text (first block of a number wins). */
export function currentChoices(text: string): Map<number, string> {
  const lines = text.split("\n");
  const out = new Map<number, string>();
  for (const b of findBlocks(lines)) if (!out.has(b.n)) out.set(b.n, choiceOfLine(lines[b.start] ?? ""));
  return out;
}

/** Sets the block of question n to `n. value`; other text stays as it is. Returns the new text. */
export function applyAnswer(text: string, n: number, value: string, count: number): string {
  if (n < 1 || n > count) return text;
  const line = `${n}. ${value}`;
  const lines = text.split("\n");
  const blocks = findBlocks(lines);
  const own = blocks.find((b) => b.n === n);
  if (own) {
    if (choiceOfLine(lines[own.start] ?? "") === choiceOfLine(line)) return text;
    lines.splice(own.start, own.end - own.start, line);
    return lines.join("\n");
  }
  const later = blocks.find((b) => b.n > n);
  if (later) {
    lines.splice(later.start, 0, line);
    return lines.join("\n");
  }
  return text === "" || text.endsWith("\n") ? text + line : `${text}\n${line}`;
}
