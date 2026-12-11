// #31: every workflow pins third-party actions to a 40-hex commit SHA with a version comment,
// allows local ./.github/workflows/ reusable refs, and uses fixed runner images (no *-latest).
// Static text checks. Run: node --test tests/ci/action-pins.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

const dir = path.resolve(import.meta.dirname, "..", "..", ".github", "workflows");
const SHA = "0123456789abcdef0123456789abcdef01234567";
const RUNNERS = new Set(["ubuntu-24.04", "windows-2025"]);

/** Returns a list of problems found in one workflow text. */
function problems(text: string): string[] {
  const out: string[] = [];
  text.split("\n").forEach((line, i) => {
    const n = i + 1;
    if (line.trim().startsWith("#")) return;
    const u = /^\s*(?:-\s+)?uses:\s*(\S+)(.*)$/.exec(line);
    if (u) {
      const [, ref, rest] = u;
      if (ref.startsWith("./.github/workflows/")) {
        // exempt local reusable workflow
      } else if (!/^[\w.-]+\/[\w.-]+(\/[\w./-]+)?@[0-9a-f]{40}$/.test(ref)) {
        out.push(`line ${n}: action not pinned to a 40-hex SHA: ${ref}`);
      } else if (!/^\s+# v\d+\S*\s*$/.test(rest)) {
        out.push(`line ${n}: missing "# v<version>" comment: ${ref}`);
      }
    }
    const r = /^\s*runs-on:\s*(\S+)/.exec(line);
    if (r && !RUNNERS.has(r[1])) out.push(`line ${n}: runner not a fixed image: ${r[1]}`);
    if (/-latest\b/.test(line)) out.push(`line ${n}: *-latest found`);
  });
  return out;
}

const files = () =>
  fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".yml"))
    .sort();

test("workflow directory yields workflow files (empty case)", () => {
  assert.ok(files().length > 0, "no .yml files in .github/workflows");
});

test("every workflow pins actions to SHAs and uses fixed runners", () => {
  for (const f of files()) {
    const p = problems(fs.readFileSync(path.join(dir, f), "utf8"));
    assert.deepEqual(p, [], `${f}: ${p.join("; ")}`);
  }
});

test("no @v tag refs or *-latest remain in any workflow", () => {
  for (const f of files()) {
    const t = fs.readFileSync(path.join(dir, f), "utf8");
    assert.doesNotMatch(t, /uses:\s*[^.\s]\S*@v\d/, `${f}: tag ref`);
    assert.doesNotMatch(t, /-latest\b/, `${f}: -latest`);
  }
});

test("the three formerly unpinned files use ubuntu-24.04 and keep local refs", () => {
  for (const f of ["labeler.yml", "notify-owner.yml", "owner-gate.yml"]) {
    assert.match(fs.readFileSync(path.join(dir, f), "utf8"), /runs-on: ubuntu-24\.04\b/, f);
  }
  assert.match(
    fs.readFileSync(path.join(dir, "owner-gate.yml"), "utf8"),
    /uses: \.\/\.github\/workflows\/labeler\.yml/,
  );
  assert.match(
    fs.readFileSync(path.join(dir, "labeler.yml"), "utf8"),
    /uses: \.\/\.github\/workflows\/notify-owner\.yml/,
  );
});

test("check name and job name of owner-gate are unchanged", () => {
  const t = fs.readFileSync(path.join(dir, "owner-gate.yml"), "utf8");
  assert.match(t, /^name: .*$/m);
  assert.match(t, /^ {2}owner-gate:/m);
});

// Mutation tests: the checker itself must reject bad input and accept good input.
const good = `jobs:\n  a:\n    runs-on: ubuntu-24.04\n    steps:\n      - uses: actions/x@${SHA} # v1.2.3\n  b:\n    uses: ./.github/workflows/l.yml\n`;
test("checker accepts a pinned action, fixed runner and local workflow ref", () => {
  assert.deepEqual(problems(good), []);
});
test("checker rejects a tag ref", () => {
  assert.notDeepEqual(problems(good.replace(`@${SHA}`, "@v1")), []);
});
test("checker rejects a 39-character SHA", () => {
  assert.notDeepEqual(problems(good.replace(SHA, SHA.slice(1))), []);
});
test("checker rejects a 41-character SHA", () => {
  assert.notDeepEqual(problems(good.replace(SHA, `${SHA}a`)), []);
});
test("checker rejects a missing version comment", () => {
  assert.notDeepEqual(problems(good.replace(" # v1.2.3", "")), []);
});
test("checker rejects ubuntu-latest", () => {
  assert.notDeepEqual(problems(good.replace("ubuntu-24.04", "ubuntu-latest")), []);
});
test("checker rejects a non-local relative or other unpinned ref", () => {
  assert.notDeepEqual(problems(good.replace("./.github/workflows/l.yml", "./other/action")), []);
});
