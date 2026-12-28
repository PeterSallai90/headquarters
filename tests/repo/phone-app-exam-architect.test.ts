// #178: the second exam, "Claude Certified Architect - Foundations", in the repository's documents.
// Run: node --test tests/repo/phone-app-exam-architect.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

const REPO = path.join(import.meta.dirname, "../..");
const read = (rel: string): string => fs.readFileSync(path.join(REPO, rel), "utf8");

const ARCHITECT = "Claude Certified Architect - Foundations";
const ASSOCIATE = "Claude Certified Associate - Foundations";

/** The text below a "## " heading, on one line. */
const section = (heading: string): string => {
  const part = read("docs/phone-app.md")
    .split(/^## /m)
    .find((p) => p.startsWith(`${heading}\n`));
  assert.ok(part, `no section "${heading}" in docs/phone-app.md`);
  return part;
};
const flat = (text: string): string => text.replace(/\s+/g, " ");

test("#178 AC2 the second exam is content in its own folder", () => {
  const folder = "phone-app/content/exams";
  assert.deepEqual(JSON.parse(read(`${folder}/exams.json`)).exams, [
    "claude-associate-foundations",
    "claude-architect-foundations",
  ]);
  assert.ok(fs.existsSync(path.join(REPO, folder, "claude-architect-foundations/exam.json")), "no exam.json");
});

test("#178 AC2 a decision row records the exam and the size", () => {
  const row = read("docs/decisions.md")
    .split("\n")
    .find((line) => /^\| D\d+ \|/.test(line) && line.includes(ARCHITECT));
  assert.ok(row, `no row in docs/decisions.md names "${ARCHITECT}"`);
  for (const need of [/150 cards/, /60 (ordinary |quiz )?questions/, /2 mock exams/, /#178/]) assert.match(row, need);
});

test("#178 AC8 the phone app guide names both exams and the number of mock questions of each", () => {
  const doc = flat(section("Exam practice"));
  assert.ok(doc.includes(ASSOCIATE), "the Associate exam is not named");
  assert.ok(doc.includes(ARCHITECT), "the Architect exam is not named");
  assert.match(doc, /\b70 questions\b/);
  assert.match(doc, /\b60 questions\b/);
});

test("#178 AC7 a check by hand covers the first screen with two exams", () => {
  const checks = section("Checks by hand")
    .split(/^### /m)
    .map(flat)
    .filter((c) => c.includes("#178"));
  assert.ok(checks.length > 0, "no check by hand for #178");
  const text = checks.join(" ");
  for (const need of [/Architect/, /largest font/i, /sideways/i, /scroll/i, /Continue/]) assert.match(text, need);
});

test("#195 AC8 the phone app guide no longer says that the Architect exam has its cards only", () => {
  const doc = flat(section("Exam practice"));
  assert.doesNotMatch(doc, /only the cards are there/i);
  assert.match(doc, /\b60 (ordinary |quiz |practice )questions\b/i, "the 60 quiz questions are not named");
});

test("#195 AC7 the check by hand has a saved round under both headings", () => {
  const checks = section("Checks by hand")
    .split(/^### /m)
    .map(flat)
    .filter((c) => c.includes("#178"));
  const text = checks.join(" ");
  assert.doesNotMatch(text, /no questions yet/i);
  assert.match(text, /both headings[^.]*saved|saved[^.]*both headings|"Continue"[^.]*both headings/i);
});

test("#196 AC8 the phone app guide gives the Architect exam its two mock exams of 60 questions", () => {
  const doc = flat(section("Exam practice"));
  assert.doesNotMatch(doc, /no mock exam yet/i);
  assert.doesNotMatch(doc, /mocks? (exams? )?will have/i);
  assert.match(doc, /\b(two|2) mock exams\b[^.]*\b60\b|\b60\b[^.]*\b(two|2) mock exams\b/i);
  const mock = flat(section("Exam practice").split("**Mock exam**")[1]?.split(/^\*\*/m)[0] ?? "");
  for (const need of [/70 questions, 120 minutes/, /\b60 questions\b/, /Architect/]) assert.match(mock, need);
});

test("#196 AC8 no check by hand expects the Architect exam to have no mock exam", () => {
  const checks = section("Checks by hand")
    .split(/^### /m)
    .map(flat)
    .filter((c) => c.includes("#178"));
  assert.ok(checks.length > 0, "no check by hand for #178");
  assert.doesNotMatch(checks.join(" "), /no mock exam yet/i);
});
