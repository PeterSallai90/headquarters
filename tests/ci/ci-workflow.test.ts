// AC16: .github/workflows/ci.yml (jobs lint, test, build) and the pull_request_target ban.
// Static text checks, not a YAML parser. Run: node --test tests/ci/ci-workflow.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

const root = path.resolve(import.meta.dirname, "..", "..");
const dir = path.join(root, ".github", "workflows");
const indentOf = (l: string) => l.length - l.trimStart().length;
const code = (t: string) => t.split("\n").filter((l) => l.trim() !== "" && !l.trim().startsWith("#"));

function ci(): string {
  const p = path.join(dir, "ci.yml");
  assert.ok(fs.existsSync(p), "missing file: .github/workflows/ci.yml");
  return fs.readFileSync(p, "utf8");
}
/** Lines nested under `key:` at exactly `indent` spaces. */
function block(lines: string[], key: string, indent: number): string[] {
  const i = lines.findIndex((l) => new RegExp(`^ {${indent}}${key}:`).test(l));
  assert.ok(i >= 0, `key not found: ${key}`);
  const out: string[] = [];
  for (let j = i + 1; j < lines.length; j++) {
    if (lines[j].trim() === "" || indentOf(lines[j]) > indent) out.push(lines[j]);
    else break;
  }
  return out;
}
const jobs = () => block(ci().split("\n"), "jobs", 0);
const job = (name: string) => block(jobs(), name, 2);
const keys = (ls: string[], indent: number) =>
  ls.map((l) => new RegExp(`^ {${indent}}([\\w-]+):`).exec(l)?.[1]).filter((k): k is string => !!k);
const runs = (ls: string[]) => ls.map((l) => /^\s*- run:\s*(.+)$/.exec(l)?.[1].trim()).filter((r): r is string => !!r);

test("AC16 no workflow uses pull_request_target in a code line", () => {
  const files = fs.readdirSync(dir).filter((f) => /\.ya?ml$/.test(f));
  assert.ok(files.includes("ci.yml"));
  for (const f of files) {
    for (const l of code(fs.readFileSync(path.join(dir, f), "utf8"))) {
      assert.doesNotMatch(l, /pull_request_target/, `${f}: ${l}`);
    }
  }
});

test("AC16 ci.yml triggers only on pull_request", () => {
  const on = block(ci().split("\n"), "on", 0);
  assert.deepEqual(keys(on, 2), ["pull_request"]);
});

test("AC16 ci.yml has exactly the jobs lint, test, build, test-windows (#22)", () => {
  assert.deepEqual(keys(jobs(), 2), ["lint", "test", "build", "test-windows"]);
});

test("AC16 every job uses Node 26, checkout, setup-node and npm ci", () => {
  for (const name of ["lint", "test", "build"]) {
    const text = job(name).join("\n");
    assert.match(text, /node-version:\s*["']?26["']?\s*$/m, `${name}: node 26`);
    assert.match(text, /uses:\s*actions\/checkout@/, `${name}: checkout`);
    assert.match(text, /uses:\s*actions\/setup-node@/, `${name}: setup-node`);
    assert.ok(runs(job(name)).includes("npm ci"), `${name}: npm ci`);
  }
});

test("AC16 lint runs lint and typecheck, test runs tests, build runs build", () => {
  const r = (n: string) => runs(job(n));
  assert.ok(r("lint").includes("npm run lint") && r("lint").includes("npm run typecheck"));
  assert.ok(r("test").includes("npm test"));
  assert.ok(r("build").includes("npm run build"));
  assert.ok(r("build").includes("npm run test:build"));
});

test("AC16 every uses: is pinned to a 40-character SHA with a version comment", () => {
  const uses = ci()
    .split("\n")
    .filter((l) => /^\s*-?\s*uses:/.test(l));
  assert.ok(uses.length >= 6);
  for (const l of uses) assert.match(l.trim().replace(/^- /, ""), /^uses: [\w.-]+\/[\w.-]+@[0-9a-f]{40} # v\d+/, l);
});

test("AC16 permissions: top level empty, each job contents: read only", () => {
  const lines = ci().split("\n");
  assert.ok(
    lines.some((l) => /^permissions:\s*\{\}\s*$/.test(l)),
    "top-level permissions: {}",
  );
  for (const name of ["lint", "test", "build"]) {
    const perms = block(job(name), "permissions", 4);
    assert.deepEqual(
      perms.filter((l) => l.trim()).map((l) => l.trim()),
      ["contents: read"],
      name,
    );
  }
});

test("AC16 no secrets are used and checkout does not persist credentials", () => {
  const text = code(ci()).join("\n");
  assert.doesNotMatch(text, /secrets\./);
  assert.match(text, /persist-credentials:\s*false/);
});
