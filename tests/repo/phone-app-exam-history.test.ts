// The guide, the ADR and the app's wiring for the history of "Exam practice" (#174, criteria 8 and 11).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const guide = read("docs/phone-app.md");

/** The text below one heading, up to the next heading of the same or a higher level, on one line. */
function section(heading: RegExp): string {
  const lines = guide.split("\n");
  const start = lines.findIndex((line) => heading.test(line));
  assert.notEqual(start, -1, `no heading like ${heading}`);
  const level = lines[start].indexOf(" ");
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^#+ /.test(line) && line.indexOf(" ") <= level);
  return rest
    .slice(0, end === -1 ? rest.length : end)
    .join(" ")
    .replace(/\s+/g, " ");
}

test("AC11 the guide describes History and what is stored of a round", () => {
  const text = section(/^## Exam practice$/);
  assert.match(text, /History/);
  assert.match(text, /All rounds/);
  assert.match(text, /No results yet|No history yet/);
  assert.match(text, /correct[^.]*per domain|per domain[^.]*correct/i);
});

test("AC11 the guide lists the history under what is stored", () => {
  assert.match(section(/^## What is stored on the phone$/), /history/i);
});

test("AC11 the guide has a phone check for the history", () => {
  const check = section(/^### 22\./);
  assert.match(check, /History/);
  assert.match(check, /All rounds/);
  assert.match(check, /Repeat/);
});

test("AC8 ADR 0019 names the history file and the score of an ended round", () => {
  const adr = read("docs/adr/0019-exam-practice-content-and-results.md");
  assert.match(adr, /\.history\.json/);
  assert.match(adr, /"score"/);
});

test("AC8 the app keeps the history in the folder of the results, outside any backup", () => {
  const graph = read("phone-app/app/src/main/kotlin/app/headquarters/mobile/AppGraph.kt");
  assert.match(graph, /val examFolder = File\(context\.noBackupFilesDir, "exam-practice"\)/);
  assert.match(graph, /HistoryStore\(examFolder\)/);
});
