// #98 AC1, AC2, AC9: the CI version check as a command, tested on fixture folders and fixture git
// repositories in a temporary directory. Usage under test:
//   node tools/release/check-version.ts <dir> [--against-tags]
// Exit 0 = pass; exit 1 = fail with a message that names package.json. Run: node --test tests/tools/check-version.test.ts
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const root = path.resolve(import.meta.dirname, "..", "..");
const script = path.join(root, "tools", "release", "check-version.ts");

function fixture(pkg: string | null, tags: string[] = []): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hq-version-"));
  if (pkg !== null) fs.writeFileSync(path.join(dir, "package.json"), pkg);
  const git = (...a: string[]) => {
    const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=noreply", "-c", "commit.gpgsign=false", ...a], {
      cwd: dir,
      encoding: "utf8",
    });
    assert.equal(r.status, 0, r.stderr);
  };
  git("init", "-q");
  git("commit", "-q", "--allow-empty", "-m", "init");
  for (const t of tags) git("tag", t);
  return dir;
}
function run(dir: string, ...args: string[]) {
  const r = spawnSync(process.execPath, [script, dir, ...args], { encoding: "utf8" });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}
const pkg = (v: unknown) => JSON.stringify({ name: "x", version: v });

test("AC1 a valid version passes", () => {
  assert.equal(run(fixture(pkg("0.0.0"))).code, 0);
});

test("AC1 a missing version fails and the message names package.json", () => {
  const r = run(fixture(JSON.stringify({ name: "x" })));
  assert.equal(r.code, 1);
  assert.match(r.out, /package\.json/);
});

test("AC1 a missing package.json fails and the message names package.json", () => {
  const r = run(fixture(null));
  assert.equal(r.code, 1);
  assert.match(r.out, /package\.json/);
});

test("AC9 1.2.3-beta, 01.2.3 and 1.2 fail", () => {
  for (const v of ["1.2.3-beta", "01.2.3", "1.2"]) {
    const r = run(fixture(pkg(v)));
    assert.equal(r.code, 1, v);
    assert.match(r.out, /package\.json/);
  }
});

test("AC2 against tags: a higher version passes", () => {
  assert.equal(run(fixture(pkg("0.2.0"), ["v0.1.0"]), "--against-tags").code, 0);
  assert.equal(run(fixture(pkg("0.10.0"), ["v0.9.0", "v0.2.0"]), "--against-tags").code, 0);
});

test("AC2 against tags: an equal or lower version fails", () => {
  assert.equal(run(fixture(pkg("0.1.0"), ["v0.1.0"]), "--against-tags").code, 1);
  const r = run(fixture(pkg("0.1.0"), ["v0.2.0", "v0.1.0"]), "--against-tags");
  assert.equal(r.code, 1);
  assert.match(r.out, /0\.2\.0/);
});

test("AC2 against tags: no vX.Y.Z tag yet, any valid version passes", () => {
  assert.equal(run(fixture(pkg("0.1.0")), "--against-tags").code, 0);
  assert.equal(run(fixture(pkg("0.0.0")), "--against-tags").code, 0);
});

test("AC2 other tags such as develop-latest are ignored", () => {
  assert.equal(run(fixture(pkg("0.1.0"), ["develop-latest", "v1.2", "v9.9.9-beta"]), "--against-tags").code, 0);
});

test("AC2 without --against-tags (pull request into develop) tags are not looked at", () => {
  assert.equal(run(fixture(pkg("0.0.0"), ["v5.0.0"])).code, 0);
});

test("AC2 against tags still rejects an invalid version", () => {
  assert.equal(run(fixture(pkg("1.2"), ["v0.1.0"]), "--against-tags").code, 1);
});

// #104 review: package-lock.json must agree with package.json in both version fields.
function withLock(lock: string | null): string {
  const dir = fixture(pkg("1.2.3"));
  if (lock !== null) fs.writeFileSync(path.join(dir, "package-lock.json"), lock);
  return dir;
}

test("lock file with matching versions passes", () => {
  const lock = JSON.stringify({ version: "1.2.3", packages: { "": { version: "1.2.3" } } });
  assert.equal(run(withLock(lock)).code, 0);
});

test("lock file without a package-lock.json passes", () => {
  assert.equal(run(withLock(null)).code, 0);
});

test("lock file with a different top-level version fails and names package-lock.json", () => {
  const r = run(withLock(JSON.stringify({ version: "1.2.2", packages: { "": { version: "1.2.3" } } })));
  assert.equal(r.code, 1);
  assert.match(r.out, /package-lock\.json/);
});

test("lock file with a different packages[''] version fails and names package-lock.json", () => {
  const r = run(withLock(JSON.stringify({ version: "1.2.3", packages: { "": { version: "1.2.2" } } })));
  assert.equal(r.code, 1);
  assert.match(r.out, /package-lock\.json/);
});

test("lock file with invalid JSON fails with a clear message", () => {
  const r = run(withLock("{ not json"));
  assert.equal(r.code, 1);
  assert.match(r.out, /package-lock\.json is not valid JSON/);
});

test("lock file containing null fails with a clear message, not a stack trace", () => {
  const r = run(withLock("null"));
  assert.equal(r.code, 1);
  assert.match(r.out, /package-lock\.json/);
  assert.doesNotMatch(r.out, /TypeError|\n\s+at /);
});
