// #57: parseQuestions (docs/question-format.md). Run: node --test tests/shared/questions.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { QUESTION_CHARS, REST_CHARS } from "../../src/server/github/decisions.ts";
import { MAX_OPTIONS, MAX_QUESTIONS, parseQuestions } from "../../src/shared/questions.ts";

const letters = (c: string, i = 0) => parseQuestions(c)[i]?.options.map((o) => o.letter) ?? [];
const opt = (letter: string, text: string, recommended = false) => ({ letter, text, recommended });

const EXAMPLE = `Owner questions (3):

Q1. Which name should the new screen have?
a) Inbox (recommended)
b) Mailbox
Why: "Inbox" matches the word the owner already uses.

Q2. May the team file the follow-up issues now?
a) Yes, now
b) Yes, after this issue is merged (recommended)
c) No, the owner files them
   (the owner then gets a short list to copy)

Q3. Anything else the team should know before it starts?
`;

test("AC1 numbers run 1..n in order of appearance, not as written", () => {
  const qs = parseQuestions("Q5. first?\na) x\nb) y\n\nQ9. second?\na) x\nb) y");
  assert.deepEqual(
    qs.map((q) => q.number),
    [1, 2],
  );
});

test("AC1 empty and plain text give no questions", () => {
  assert.deepEqual(parseQuestions(""), []);
  assert.deepEqual(parseQuestions("Thanks, looks fine."), []);
});

test("AC1 at most 50 questions: later ones stay plain text, no crash", () => {
  const text = Array.from({ length: 60 }, (_, i) => `Q${i + 1}. question ${i + 1}?`).join("\n");
  assert.equal(parseQuestions(text).length, MAX_QUESTIONS);
  assert.equal(MAX_QUESTIONS, 50);
});

test("AC1 at most 26 options, then letters starting again make a new question", () => {
  const abc = "abcdefghijklmnopqrstuvwxyz".split("");
  const text = `${abc.map((l) => `${l}) item ${l}`).join("\n")}\na) again\nb) again too`;
  const qs = parseQuestions(text);
  assert.equal(MAX_OPTIONS, 26);
  assert.equal(qs[0]?.options.length, 26);
  assert.equal(qs.length, 2);
  assert.deepEqual(letters(text, 1), ["a", "b"]);
});

test("AC1 letters are lower-case", () => {
  assert.deepEqual(letters("Pick:\nA. one\nB. two"), ["a", "b"]);
});

test("AC2 the standard 3-question example is read exactly as written", () => {
  assert.deepEqual(parseQuestions(EXAMPLE), [
    {
      number: 1,
      text: "Which name should the new screen have?",
      why: '"Inbox" matches the word the owner already uses.',
      options: [opt("a", "Inbox", true), opt("b", "Mailbox")],
    },
    {
      number: 2,
      text: "May the team file the follow-up issues now?",
      why: null,
      options: [
        opt("a", "Yes, now"),
        opt("b", "Yes, after this issue is merged", true),
        opt("c", "No, the owner files them\n(the owner then gets a short list to copy)"),
      ],
    },
    { number: 3, text: "Anything else the team should know before it starts?", why: null, options: [] },
  ]);
});

test("AC3a shapes A. A) - B. **A.** at line start", () => {
  assert.deepEqual(letters("Which?\nA. keep\nB. drop"), ["a", "b"]);
  assert.deepEqual(letters("Which?\nA) keep\nB) drop"), ["a", "b"]);
  assert.deepEqual(letters("Which?\n- A. keep\n- B. drop"), ["a", "b"]);
  assert.deepEqual(letters("Which?\n**A.** keep\n**B.** drop"), ["a", "b"]);
  assert.equal(parseQuestions("Which?\n**A.** keep\n**B.** drop")[0]?.options[1]?.text, "drop");
});

test("AC3b option A anywhere in a one-question comment", () => {
  const qs = parseQuestions("I prefer Option B over option a.\nOption B again");
  assert.equal(qs.length, 1);
  assert.deepEqual(letters("I prefer Option B over option a.\nOption B again"), ["a", "b"]);
});

test("AC3c inline (a) first (b) second", () => {
  const qs = parseQuestions("Should we ship now? (a) ship now (b) wait a week (c) drop it");
  assert.equal(qs.length, 1);
  assert.equal(qs[0]?.text, "Should we ship now?");
  assert.deepEqual(qs[0]?.options, [opt("a", "ship now"), opt("b", "wait a week"), opt("c", "drop it")]);
});

test("AC3d a) first, b) second on one line, comma and semicolon", () => {
  const c = parseQuestions("Which one? a) first, b) second, c) third");
  assert.deepEqual(
    c[0]?.options.map((o) => o.text),
    ["first", "second", "third"],
  );
  const s = parseQuestions("Which one? a) first; b) second");
  assert.deepEqual(
    s[0]?.options.map((o) => o.text),
    ["first", "second"],
  );
});

test("AC3e letters starting again at a begin a new question (two Options blocks)", () => {
  const text = [
    "First question. Options:",
    "a) keep",
    "b) drop (recommended)",
    "Second question. Options:",
    "a) small",
    "b) 4.5 cm or 6 px (recommended)",
  ].join("\n");
  const qs = parseQuestions(text);
  assert.equal(qs.length, 2);
  assert.equal(qs[1]?.text, "Second question. Options:");
  assert.deepEqual(qs[1]?.options[1], opt("b", "4.5 cm or 6 px", true));
  assert.deepEqual(qs[0]?.options[1], opt("b", "drop", true));
});

test("AC3f Question 2, Q2. and 2. followed by options start a new question", () => {
  for (const head of ["Question 2", "Q2.", "2."]) {
    const qs = parseQuestions(`Q1. first?\na) x\nb) y\n\n${head} second?\na) p\nb) q`);
    assert.equal(qs.length, 2, head);
    assert.equal(qs[1]?.text, "second?", head);
    assert.deepEqual(letters(`Q1. first?\na) x\nb) y\n\n${head} second?\na) p\nb) q`, 1), ["a", "b"], head);
  }
});

test("AC4 a single (a) in a sentence is not an option", () => {
  assert.deepEqual(letters("Please see (a) above for context."), []);
});

test("AC4 a) without b) is not an option list; C) D) without a are not options", () => {
  assert.deepEqual(letters("Q1. pick\na) only one"), []);
  assert.deepEqual(letters("Pick one\nC) third\nD) fourth"), []);
});

test("AC4 4.5 cm, 6 px and numbers in an option do not split it", () => {
  const qs = parseQuestions("Q1. Size?\na) 4.5 cm wide\nb) 6 px wide, 2.5 times\n");
  assert.equal(qs.length, 1);
  assert.deepEqual(
    qs[0]?.options.map((o) => o.text),
    ["4.5 cm wide", "6 px wide, 2.5 times"],
  );
});

test("AC4 a question without options is still a question", () => {
  const qs = parseQuestions("Q1. Anything to add?");
  assert.equal(qs.length, 1);
  assert.deepEqual(qs[0]?.options, []);
  assert.equal(qs[0]?.text, "Anything to add?");
});

test("recommended: marker on a continuation line counts and is removed", () => {
  const o = parseQuestions("Q1. x?\na) first\n   more text (recommended)\nb) second")[0]?.options;
  assert.equal(o?.[0]?.recommended, true);
  assert.equal(o?.[0]?.text, "first\nmore text");
  assert.equal(o?.[1]?.recommended, false);
});

test("recommended: marker on the first line with continuation lines still counts", () => {
  const o = parseQuestions("Q1. x?\na) first (recommended)\n   more text\nb) second")[0]?.options;
  assert.equal(o?.[0]?.recommended, true);
  assert.equal(o?.[1]?.recommended, false);
});

test("recommended: 'not recommended' does not mark", () => {
  const o = parseQuestions("Q1. x?\na) first, not recommended\nb) second")[0]?.options;
  assert.equal(o?.[0]?.recommended, false);
});

test("recommended: 'Recommendation: b.' marks b; 'Recommendation: a mix' marks nothing", () => {
  const marked = parseQuestions("Which?\na) one\nb) two\nRecommendation: b.")[0]?.options;
  assert.deepEqual(
    marked?.map((o) => o.recommended),
    [false, true],
  );
  const none = parseQuestions("Which?\na) one\nb) two\nRecommendation: a mix of both")[0]?.options;
  assert.deepEqual(
    none?.map((o) => o.recommended),
    [false, false],
  );
});

test("recommended: inline text ends before a trailing Recommendation sentence", () => {
  const q = parseQuestions("Pick the plan: (a) phases 1 to 3 (b) phases 2 to 5. Recommendation (role): b.")[0];
  assert.equal(q?.options[1]?.text, "phases 2 to 5.");
  assert.equal(q?.options[1]?.recommended, true);
});

test("AC8 5,000 mixed lines parse in under 200 ms and respect the caps", () => {
  const lines: string[] = [];
  for (let i = 0; i < 1000; i++) lines.push(`Q${i}. question ${i}?`, "a) one", "b) two", "free text", "");
  const t = performance.now();
  const qs = parseQuestions(lines.join("\n"));
  assert.ok(performance.now() - t < 200);
  assert.ok(qs.length <= MAX_QUESTIONS && qs.length > 0);
});

test("AC8 one line of 100,000 characters, and pathological lines, parse in under 200 ms", () => {
  const cases = [
    "word ".repeat(20_000),
    `a) ${" ".repeat(100_000)}`,
    "**".repeat(50_000),
    "(a) ".repeat(25_000),
    `Recommendation${"x".repeat(100_000)}`,
    `Q${"1".repeat(100_000)}`,
    "a) x, b) y, ".repeat(8_000),
  ];
  for (const c of cases) {
    const t = performance.now();
    const qs = parseQuestions(c);
    assert.ok(performance.now() - t < 200, c.slice(0, 20));
    assert.ok(qs.length <= MAX_QUESTIONS);
    for (const q of qs) assert.ok(q.options.length <= MAX_OPTIONS);
  }
});

test("AC7 text cut in the middle of an option never throws and keeps the earlier options", () => {
  const qs = parseQuestions("Q1. x?\na) first\nb) second\nc) thi");
  assert.deepEqual(letters("Q1. x?\na) first\nb) second\nc) thi"), ["a", "b", "c"]);
  assert.equal(qs[0]?.options[2]?.text, "thi");
});

test("AC1 inline (a) in prose is not a question", () => {
  assert.deepEqual(parseQuestions("Please see (a) above for context."), []);
});

test("AC7 a ~30,000-character body with options straddling the question/rest split is read through parseQuestions(question + rest)", () => {
  const head = "Q1. Which one?\n" + "x".repeat(QUESTION_CHARS - 40) + "\n";
  const body = head + "a) first\nb) second\nc) third\nd) fourth\n" + "y".repeat(30_000 - 200);
  assert.ok(body.length > QUESTION_CHARS + REST_CHARS - 20_000 && body.length >= 29_000);
  const question = body.slice(0, QUESTION_CHARS);
  const rest = body.slice(QUESTION_CHARS, QUESTION_CHARS + REST_CHARS);
  assert.deepEqual(letters(question + rest), ["a", "b", "c", "d"]);
});

// ---- #62: option shapes carried over from the removed option-finder tests ----

test("#62 AC2 option shapes (a), **A)**, Option a. and option b: at line start", () => {
  assert.deepEqual(letters("Which?\n(a) keep\n(b) drop"), ["a", "b"]);
  assert.deepEqual(letters("**A)** first\noption b: second"), ["a", "b"]);
  assert.deepEqual(letters("Which?\nOption a. keep\nOption b. drop"), ["a", "b"]);
  assert.equal(parseQuestions("Which?\nOption a. keep\nOption b. drop")[0]?.options[1]?.text, "drop");
});

test("#62 AC2 options that do not start at a, markup and no-option text give no options", () => {
  assert.deepEqual(parseQuestions("**C)** third\noption d: fourth"), []);
  assert.deepEqual(parseQuestions("<script>alert(1)</script>\n[x](javascript:alert(1))"), []);
  assert.deepEqual(parseQuestions("Just a question?"), []);
});

// ---- #62: weak number markers are removed from the question text in the free-form fallback ----

const OPTS = "\na) Red\nb) Blue";
const textOf = (c: string) => parseQuestions(c)[0]?.text;

test("#62 AC3 free-form fallback: leading 1. is removed from the question text", () => {
  const qs = parseQuestions(`Some intro\n1. Which colour?${OPTS}`);
  assert.equal(qs.length, 1);
  assert.equal(qs[0]?.number, 1);
  assert.equal(qs[0]?.text, "Which colour?");
  assert.deepEqual(qs[0]?.options, [opt("a", "Red"), opt("b", "Blue")]);
});

test("#62 AC4 the weak markers 1), **1.** and Question 1: are removed from the question text", () => {
  for (const head of ["1)", "**1.**", "Question 1:", "Question 1"]) {
    assert.equal(textOf(`Some intro\n${head} Which colour?${OPTS}`), "Which colour?", head);
  }
});

test("#62 AC6 no intro line: same text, minus the marker", () => {
  for (const head of ["1.", "1)", "**1.**", "Question 1:"]) {
    assert.equal(textOf(`${head} Which colour?${OPTS}`), "Which colour?", head);
  }
});

test("#62 AC7 a marker with no text falls back to the marker as written, never blank", () => {
  assert.equal(textOf(`Some intro\n1.${OPTS}`), "1.");
  assert.equal(textOf(`1.${OPTS}`), "1.");
});

test("#62 AC5 standard format is unchanged", () => {
  const qs = parseQuestions(`Owner questions (1):\n\nQ1. Which colour?${OPTS}\nWhy: because.`);
  assert.equal(qs[0]?.text, "Which colour?");
  assert.equal(qs[0]?.why, "because.");
  assert.equal(qs[0]?.number, 1);
});
