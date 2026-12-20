// #104 AC5-AC8, AC13: the version check for pull requests into develop. Usage under test:
//   node tools/release/check-version.ts <dir> --against-ref <ref>
// <dir> is the checked-out PR branch; <ref> (for example origin/develop or develop) holds the base. Only the
// package.json of that ref is read (git show <ref>:package.json). Exit 0 = pass; exit 1 = fail with a message that
// names both numbers and says to raise PATCH / rebase. Fixture git repositories in a temp folder only.
// Run: node --test tests/tools/check-version-develop.test.ts
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const root = path.resolve(import.meta.dirname, "..", "..");
const script = path.join(root, "tools", "release", "check-version.ts");
const pkg = (v: unknown) => JSON.stringify({ name: "x", version: v });

function git(dir: string, ...a: string[]) {
  const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=noreply", "-c", "commit.gpgsign=false", ...a], {
    cwd: dir,
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
}
/** develop holds `base` (null = no package.json); the checked-out branch "feature" holds `branch`. */
function fixture(base: string | null, branch: string | null, tags: string[] = []): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hq-vdev-"));
  git(dir, "init", "-q", "-b", "develop");
  if (base !== null) fs.writeFileSync(path.join(dir, "package.json"), base);
  else fs.writeFileSync(path.join(dir, "README.md"), "x");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base");
  for (const t of tags) git(dir, "tag", t);
  git(dir, "switch", "-q", "-c", "feature");
  if (branch !== null) fs.writeFileSync(path.join(dir, "package.json"), branch);
  else fs.rmSync(path.join(dir, "package.json"), { force: true });
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--allow-empty", "-m", "change");
  return dir;
}
function run(dir: string, ref = "develop") {
  const r = spawnSync(process.execPath, [script, dir, "--against-ref", ref], { encoding: "utf8" });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

test("AC5 a PATCH higher than develop passes", () => {
  assert.equal(run(fixture(pkg("0.1.4"), pkg("0.1.5"))).code, 0);
});

test("AC5 a MINOR release (MINOR up, PATCH reset to 0) passes", () => {
  assert.equal(run(fixture(pkg("0.1.37"), pkg("0.2.0"))).code, 0);
});

test("AC5 the comparison is numeric: 0.1.10 is higher than 0.1.9 and 0.1.100 higher than 0.1.37", () => {
  assert.equal(run(fixture(pkg("0.1.9"), pkg("0.1.10"))).code, 0);
  assert.equal(run(fixture(pkg("0.1.37"), pkg("0.1.100"))).code, 0);
  assert.equal(run(fixture(pkg("0.1.100"), pkg("0.1.99"))).code, 1);
  assert.equal(run(fixture(pkg("0.2.0"), pkg("0.10.0"))).code, 0);
});

test("AC5 a PR that does not touch the version (equal) fails, naming both numbers and what to do", () => {
  const r = run(fixture(pkg("0.1.4"), pkg("0.1.4")));
  assert.equal(r.code, 1);
  assert.match(r.out, /package\.json/);
  assert.match(r.out, /0\.1\.4/);
  assert.match(r.out, /PATCH/);
  assert.match(r.out, /rebase/i);
});

test("AC5 a lower version fails and the message names both numbers", () => {
  const r = run(fixture(pkg("0.1.9"), pkg("0.1.3")));
  assert.equal(r.code, 1);
  assert.match(r.out, /0\.1\.9/);
  assert.match(r.out, /0\.1\.3/);
});

test("AC5 an invalid version on the PR branch fails", () => {
  for (const v of ["0.1.5-beta", "01.2.3", "1.2", "x"]) {
    const r = run(fixture(pkg("0.1.4"), pkg(v)));
    assert.equal(r.code, 1, v);
    assert.match(r.out, /package\.json/);
  }
  assert.equal(run(fixture(pkg("0.1.4"), JSON.stringify({ name: "x" }))).code, 1);
  assert.equal(run(fixture(pkg("0.1.4"), null)).code, 1);
});

test("AC7 develop has no package.json: fails with a clear message, never passes silently", () => {
  const r = run(fixture(null, pkg("0.1.5")));
  assert.equal(r.code, 1);
  assert.match(r.out, /develop/i);
  assert.match(r.out, /package\.json/);
});

test("AC7 develop has an invalid or missing version: fails", () => {
  for (const base of [pkg("not-a-version"), JSON.stringify({ name: "x" }), "{ not json"]) {
    const r = run(fixture(base, pkg("0.1.5")));
    assert.equal(r.code, 1, base);
    assert.match(r.out, /package\.json/);
  }
});

test("AC7 the base ref cannot be found (not fetched): fails with a message naming the ref", () => {
  const r = run(fixture(pkg("0.1.4"), pkg("0.1.5")), "origin/develop");
  assert.equal(r.code, 1);
  assert.match(r.out, /origin\/develop/);
});

test("AC7 the folder is not a git repository: fails", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hq-vdev-"));
  fs.writeFileSync(path.join(dir, "package.json"), pkg("0.1.5"));
  assert.equal(run(dir).code, 1);
});

test("AC8 two PRs with the same number: after the first merges the second fails, after a higher number it passes", () => {
  // develop was 0.1.4; both PRs took 0.1.5. The first merged, so develop is now 0.1.5.
  const dir = fixture(pkg("0.1.5"), pkg("0.1.5"));
  assert.equal(run(dir).code, 1);
  fs.writeFileSync(path.join(dir, "package.json"), pkg("0.1.6"));
  git(dir, "commit", "-q", "-am", "take the next free number");
  assert.equal(run(dir).code, 0);
});

test("AC13 only package.json of the base is read: 300 tags and a long history stay fast and tags are ignored", () => {
  const tags = Array.from({ length: 300 }, (_, i) => `v0.1.${i}`);
  const dir = fixture(pkg("0.1.4"), pkg("0.1.5"), tags);
  const t0 = Date.now();
  const r = run(dir);
  assert.equal(r.code, 0, r.out);
  assert.ok(Date.now() - t0 < 5000, "check took too long");
});

test("AC6 --against-tags (into main) keeps its rule: higher than the highest tag, develop version not needed", () => {
  const dir = fixture(pkg("0.1.100"), pkg("0.2.0"), ["v0.1.0", "v0.1.99", "v0.1.100"]);
  const ok = spawnSync(process.execPath, [script, dir, "--against-tags"], { encoding: "utf8" });
  assert.equal(ok.status, 0);
  const dir2 = fixture(pkg("0.1.100"), pkg("0.1.37"), ["v0.1.100"]);
  const bad = spawnSync(process.execPath, [script, dir2, "--against-tags"], { encoding: "utf8" });
  assert.equal(bad.status, 1);
});
