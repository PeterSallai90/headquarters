// #98 AC1-AC5: static checks of the version check job in ci.yml and of the tag workflow.
// Run: node --test tests/ci/release-workflow.test.ts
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
const RELEASE = ".github/workflows/release.yml";
const CHECK = ".github/workflows/version-check.yml"; // separate file: ci.yml's job list is fixed by older tests

test("AC1 package.json carries a valid MAJOR.MINOR.PATCH version (rises with every pull request, #104)", () => {
  assert.match(JSON.parse(read("package.json")).version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
});

test("AC1 version-check.yml runs the version check on pull requests", () => {
  const ci = code(read(CHECK));
  assert.match(ci, /tools\/release\/check-version\.ts/);
  assert.match(ci, /pull_request:/);
  assert.doesNotMatch(ci, /pull_request_target/);
  assert.match(ci, /^permissions:\s*\{\}/m);
});

test("AC2 version-check.yml compares with tags only for pull requests into main", () => {
  const ci = code(read(CHECK));
  assert.match(ci, /--against-tags/);
  assert.match(ci, /github\.base_ref\s*==\s*'main'/);
  // fetch-tags alone is not enough: with the default fetch-depth 1 older tags are not fetched
  assert.match(
    ci,
    /fetch-depth:\s*0\b|git fetch[^\n]*(--tags|\+refs\/tags\/\*:refs\/tags\/\*)/,
    "checkout must fetch full history (fetch-depth: 0) or run an explicit git fetch --tags",
  );
});

test("AC3 the tag workflow runs on a push to main only", () => {
  const t = code(read(RELEASE));
  assert.match(t, /^on:\s*\n\s+push:\s*\n\s+branches:\s*\[\s*main\s*\]/m);
  assert.doesNotMatch(t, /pull_request/);
});

test("AC3 it tags v + the file version and creates a release from the pull request body", () => {
  const t = code(read(RELEASE));
  assert.match(t, /package\.json/);
  assert.match(t, /\bv\$\{?\{?\s*[\w.]*version|"v\$\{?\w+\}?"|v\$\{\{/i);
  assert.match(t, /releases\/create|createRelease|gh release create/);
  assert.match(t, /body/);
  assert.match(t, /github\.sha|GITHUB_SHA|target_commitish|--target/);
});

test("AC4 an existing tag stops it with 'version not raised' and nothing is moved or deleted", () => {
  const t = code(read(RELEASE));
  assert.match(t, /version not raised/);
  assert.doesNotMatch(t, /--force|push\s+-f|deleteRef|git tag -d|git push[^\n]*--delete|updateRef/);
});

test("AC5 least permissions, no pull_request_target, no fork code", () => {
  const t = code(read(RELEASE));
  assert.match(t, /^permissions:\s*\{\}/m);
  assert.match(t, /contents:\s*write/);
  assert.doesNotMatch(t, /(issues|pull-requests|actions|packages|id-token|deployments):\s*write/);
  assert.doesNotMatch(t, /pull_request_target/);
  assert.doesNotMatch(t, /secrets\./);
  assert.doesNotMatch(t, /npm (ci|install)/);
});

test("AC5 actions are pinned to a commit like the other workflows", () => {
  for (const line of read(RELEASE)
    .split("\n")
    .filter((l) => /^\s*-?\s*uses:/.test(l)))
    assert.match(line, /@[0-9a-f]{40}\b/, line);
});
