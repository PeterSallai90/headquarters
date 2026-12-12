// #58: applyAnswer(text, n, value, count) and the numbered-context note from the #57 review.
// Run: node --test tests/shared/apply-answer.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { applyAnswer, parseQuestions } from "../../src/shared/questions.ts";

const CUSTOM = "CUSTOM RESPONSE ";

test("AC2 an empty box gets the line `n. x`", () => {
  assert.equal(applyAnswer("", 2, "b", 3), "2. b");
});
test("AC2 the custom value keeps its trailing space", () => {
  assert.equal(applyAnswer("", 3, CUSTOM, 3), "3. CUSTOM RESPONSE ");
});
test("AC3 every order of answering three questions gives the blocks in numeric order", () => {
  const orders = [
    [1, 2, 3],
    [1, 3, 2],
    [2, 1, 3],
    [2, 3, 1],
    [3, 1, 2],
    [3, 2, 1],
  ];
  for (const order of orders) {
    let t = "";
    for (const n of order) t = applyAnswer(t, n, "abc"[n - 1] ?? "a", 3);
    assert.equal(t, "1. a\n2. b\n3. c", `order ${order.join(",")}`);
  }
});
test("AC3 text before the first block is kept in place", () => {
  assert.equal(applyAnswer("My intro\n\n", 2, "b", 3), "My intro\n\n2. b");
  assert.equal(applyAnswer("My intro", 1, "a", 3), "My intro\n1. a");
  assert.equal(applyAnswer("My intro\n\n2. b", 1, "a", 3), "My intro\n\n1. a\n2. b");
});
test("AC4 a block is replaced alone; the others stay character for character", () => {
  assert.equal(applyAnswer("Intro\n\n1. a\n2. b\n3. a", 2, "c", 3), "Intro\n\n1. a\n2. c\n3. a");
  assert.equal(
    applyAnswer("  odd  spacing\n1. a  \n2. b\n3. my own words  ", 2, "c", 3),
    "  odd  spacing\n1. a  \n2. c\n3. my own words  ",
  );
});
test("AC4 a block runs to the next line that starts with a number and a dot", () => {
  assert.equal(applyAnswer("1. CUSTOM RESPONSE hi\nmore words\nand more\n2. b", 1, "a", 2), "1. a\n2. b");
});
test("AC4 the last block runs to the end of the text", () => {
  assert.equal(applyAnswer("1. a\n2. CUSTOM RESPONSE x\ny", 2, "b", 2), "1. a\n2. b");
});
test("AC4 clicking the same option again changes nothing", () => {
  const t = "Intro\n1. a\n2. b\n\n";
  assert.equal(applyAnswer(t, 1, "a", 2), t);
  assert.equal(applyAnswer("1. a\n2. b", 2, "b", 2), "1. a\n2. b");
});
test("AC4 an option replaces a custom block including the owner's words, and the reverse", () => {
  assert.equal(applyAnswer("1. CUSTOM RESPONSE keep it short\n2. b", 1, "c", 2), "1. c\n2. b");
  assert.equal(applyAnswer("1. a\n2. b", 1, CUSTOM, 2), "1. CUSTOM RESPONSE \n2. b");
});
test("AC5 a block typed by hand is replaced like any other", () => {
  assert.equal(applyAnswer("Hello\n2. a", 2, "c", 3), "Hello\n2. c");
});
test("AC4 a line that merely contains a number does not end a block", () => {
  assert.equal(applyAnswer("1. a\nversion 2. beta\n2. b", 1, "c", 2), "1. c\n2. b");
});
test("AC4 a line containing `2.` is not block 2", () => {
  assert.equal(applyAnswer("1. a\nversion 2. beta", 2, "b", 2), "1. a\nversion 2. beta\n2. b");
});
test("AC4 a block runs over lines that contain a number and a dot mid-line", () => {
  assert.equal(applyAnswer("1. CUSTOM RESPONSE do it\nas in step 2. of the plan\n2. b", 1, "a", 2), "1. a\n2. b");
});
test("AC8 a 60,000-character box is edited without loss", () => {
  const head = `${"x".repeat(29_990)}\n`;
  const tail = `3. ${"y".repeat(29_990)}`;
  const t = `${head}1. a\n${tail}`;
  assert.equal(t.length > 59_000, true);
  assert.equal(applyAnswer(t, 1, "b", 3), `${head}1. b\n${tail}`);
  assert.equal(applyAnswer(t, 2, "c", 3), `${head}1. a\n2. c\n${tail}`);
});
test("#57 note: a numbered context list stays in the question text, options still found", () => {
  const q = parseQuestions("Context:\n1. foo\n2. bar\nOptions:\na) x\nb) y");
  assert.equal(q.length, 1);
  assert.deepEqual(
    q[0]?.options.map((o) => o.letter),
    ["a", "b"],
  );
  assert.equal(q[0]?.text, "Context:\n1. foo\n2. bar\nOptions:");
});
