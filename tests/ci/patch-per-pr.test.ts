// #104 AC1-AC4, AC5, AC9, AC11: static checks of the workflow, docs and agent rules for the PATCH-per-PR rule.
// Run: node --test tests/ci/patch-per-pr.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

const root = path.resolve(import.meta.dirname, "..", "..");
const read = (rel: string): string => {
  const p = path.join(root, rel);
  assert.ok(fs.existsSync(p), `missing file: ${rel}`);
  return fs.readFileSync(p, "utf8");
};
const code = (t: string): string =>
  t
    .split("\n")
    .filter((l) => !l.trim().startsWith("#"))
    .join("\n");

test("AC5 the version check on pull requests into develop compares with develop's package.json", () => {
  const w = code(read(".github/workflows/version-check.yml"));
  assert.match(w, /--against-ref/);
  assert.match(w, /develop/);
  assert.match(w, /--against-tags/); // main keeps its rule (AC6)
  assert.doesNotMatch(w, /pull_request_target/);
});

test("AC9 the release workflow still tags and stops with 'version not raised'", () => {
  const t = code(read(".github/workflows/release.yml"));
  assert.match(t, /version not raised/);
  assert.match(t, /gh release create|releases\/create|createRelease/);
});

test("AC1 decisions.md: D20 replaces D19, D19 stays and is marked replaced", () => {
  const rows = read("docs/decisions.md")
    .split("\n")
    .filter((l) => /^\| D\d+ /.test(l));
  const d19 = rows.find((l) => l.startsWith("| D19 "));
  const d20 = rows.find((l) => l.startsWith("| D20 "));
  assert.ok(d19, "D19 must stay in the file");
  assert.match(d19, /replaced by D20/i);
  assert.ok(d20, "D20 missing");
  assert.match(d20, /2026-12-20/);
  assert.match(d20, /#104/);
  assert.match(d20, /D19/);
  assert.match(d20, /PATCH/);
  assert.match(d20, /other (managed )?projects|Cozy Aquarium|Don.t Give Up/i);
});

test("AC2 release.md states the new rule and drops 'changes only in the release pull request'", () => {
  const t = read("docs/release.md");
  assert.match(t, /0\.MINOR\.PATCH/);
  assert.match(t, /every pull request/i);
  assert.match(t, /test round/i);
  assert.match(t, /needs:owner/);
  assert.match(t, /resets? PATCH to 0/i);
  assert.match(t, /rebase/i);
  assert.match(t, /package\.json/);
  assert.match(t, /-beta/);
  assert.doesNotMatch(t, /changes only in the release pull request/i);
  assert.doesNotMatch(t, /only in the release pull request/i);
});

test("AC3 release.md keeps tag vX.Y.Z and the GitHub Release for the release PR; main may skip numbers", () => {
  const t = read("docs/release.md");
  assert.match(t, /vX\.Y\.Z/);
  assert.match(t, /GitHub Release/i);
  assert.match(t, /skip/i);
  assert.match(t, /other tags/i);
});

test("AC4 the rule section of release.md has no Headquarters-only terms; project details are in a separate section", () => {
  const t = read("docs/release.md");
  const heads = [...t.matchAll(/^#{1,3} .+$/gm)];
  assert.ok(heads.length >= 3, "release.md needs separate sections");
  const rule = heads.find((h) => /rule|number|version/i.test(h[0]));
  assert.ok(rule, "no rule section heading");
  const start = (rule.index ?? 0) + rule[0].length;
  const next = heads.find((h) => (h.index ?? 0) > start);
  const section = t.slice(start, next?.index ?? t.length);
  assert.doesNotMatch(section, /Headquarters|orchestrator|cockpit|tools\/release/i);
  assert.match(t, /^#{1,3} .*(project|specific)/im);
});

test("AC11 the developer and orchestrator rules say to raise PATCH in the PR and in each test-round fix commit", () => {
  for (const f of [".claude/agents/developer.md", ".claude/orchestrator.md"]) {
    const t = read(f);
    assert.match(t, /PATCH/, f);
    assert.match(t, /test.round/i, f);
  }
});
