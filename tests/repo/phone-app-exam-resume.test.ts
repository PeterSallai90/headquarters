// The guide for the saved round of "Exam practice" (#175, criterion 18).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const guide = readFileSync(new URL("../../docs/phone-app.md", import.meta.url), "utf8");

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

test("AC18 the guide no longer says that a closed quiz or mock is lost", () => {
  assert.doesNotMatch(section(/^## Exam practice$/), /(quiz|mock( exam)?) is lost/i);
});

test("AC18 the guide lists the saved round under what is stored", () => {
  assert.match(section(/^## What is stored on the phone$/), /saved round/i);
});

test("AC18 the guide has a phone check for closing the app and for a restart", () => {
  const check = section(/^### 21\./);
  assert.match(check, /swipe/i);
  assert.match(check, /restart/i);
  assert.match(check, /Time ran out/);
});
