// #98 AC6, AC7: the version rule is written down in one place and the release steps name it.
// Run: node --test tests/repo/release-docs.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

const root = path.resolve(import.meta.dirname, "..", "..");
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), "utf8");

test("AC6 orchestrator release rules name the version step and the field", () => {
  const t = read(".claude/orchestrator.md");
  assert.match(t, /version/i);
  assert.match(t, /package\.json/);
  assert.match(t, /release pull request/i);
});

test("AC6 the number rule is in one place: docs/release.md", () => {
  assert.ok(fs.existsSync(path.join(root, "docs", "release.md")), "docs/release.md missing");
  const t = read("docs/release.md");
  assert.match(t, /MAJOR\.MINOR\.PATCH/);
  assert.match(t, /0\.1\.0/);
  assert.match(t, /-s ours/);
  assert.match(t, /v\d?X\.Y\.Z|vX\.Y\.Z/);
  assert.match(t, /package\.json/);
});

test("AC7 docs/decisions.md has a new row for the version scheme", () => {
  const rows = read("docs/decisions.md")
    .split("\n")
    .filter((l) => /^\| D\d+ /.test(l));
  const row = rows.find((l) => /semantic version/i.test(l) && /#98/.test(l));
  assert.ok(row, "no D-row about semantic versioning from issue #98");
  assert.match(row, /0\.MINOR\.PATCH/);
  assert.match(row, /M0/);
});
