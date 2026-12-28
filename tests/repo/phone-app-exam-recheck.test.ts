// #204: the rules of the recheck of the Associate exam content, in the repository's documents.
// Run: node --test tests/repo/phone-app-exam-recheck.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

const REPO = path.join(import.meta.dirname, "../..");
const read = (rel: string): string => fs.readFileSync(path.join(REPO, rel), "utf8");

test("#204 AC5 a decision row records the rules for a guide and a page that differ", () => {
  const row = read("docs/decisions.md")
    .split("\n")
    .find((line) => /^\| D\d+ \|/.test(line) && line.includes("#204"));
  assert.ok(row, "no row in docs/decisions.md names #204");
  for (const need of [/exam guide/i, /today/i, /advice|recommends/i]) assert.match(row, need);
});
