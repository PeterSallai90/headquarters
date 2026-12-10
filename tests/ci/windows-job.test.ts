// Issue #22: the test-windows job in .github/workflows/ci.yml. Static text checks.
// Run: node --test tests/ci/windows-job.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

const root = path.resolve(import.meta.dirname, "..", "..");
const text = fs.readFileSync(path.join(root, ".github", "workflows", "ci.yml"), "utf8");
const lines = text.split("\n");
const indentOf = (l: string) => l.length - l.trimStart().length;
function block(ls: string[], key: string, indent: number): string[] {
  const i = ls.findIndex((l) => new RegExp(`^ {${indent}}${key}:`).test(l));
  assert.ok(i >= 0, `key not found: ${key}`);
  const out: string[] = [];
  for (let j = i + 1; j < ls.length; j++) {
    if (ls[j].trim() === "" || indentOf(ls[j]) > indent) out.push(ls[j]);
    else break;
  }
  return out;
}
const jobs = block(lines, "jobs", 0);
const win = () => block(jobs, "test-windows", 2);
const winText = () => win().join("\n");
const runs = (ls: string[]) => ls.map((l) => /^\s*- run:\s*(.+)$/.exec(l)?.[1].trim()).filter((r): r is string => !!r);

test("AC1 test-windows runs on the pinned runner windows-2025, never a latest label", () => {
  assert.match(winText(), /^ {4}runs-on: windows-2025\s*$/m);
  assert.doesNotMatch(text, /-latest/);
});

test("AC1 test-windows runs npm ci and npm run test:node", () => {
  const r = runs(win());
  assert.ok(r.includes("npm ci"), "npm ci");
  assert.ok(r.includes("npm run test:node"), "npm run test:node");
  assert.ok(r.indexOf("npm ci") < r.indexOf("npm run test:node"), "npm ci first");
});

test("AC2 test-windows uses the same pinned action SHAs as the existing jobs", () => {
  const uses = (ls: string[]) => ls.filter((l) => /uses:/.test(l)).map((l) => l.trim().replace(/^- /, ""));
  const expected = uses(block(jobs, "test", 2));
  assert.ok(expected.length >= 2);
  assert.deepEqual(uses(win()), expected);
});

test("AC2/AC8 test-windows uses Node 26, npm cache, timeout 10, contents: read, no persisted credentials", () => {
  const t = winText();
  assert.match(t, /node-version:\s*["']?26["']?\s*$/m);
  assert.match(t, /cache:\s*npm/);
  assert.match(t, /^ {4}timeout-minutes: 10\s*$/m);
  assert.match(t, /persist-credentials:\s*false/);
  assert.deepEqual(
    block(win(), "permissions", 4)
      .filter((l) => l.trim())
      .map((l) => l.trim()),
    ["contents: read"],
  );
});

test("AC2/AC7 trigger stays pull_request, no pull_request_target, no secrets", () => {
  const on = block(lines, "on", 0)
    .filter((l) => indentOf(l) === 2)
    .map((l) => l.trim());
  assert.deepEqual(on, ["pull_request:"]);
  assert.doesNotMatch(text.replace(/^\s*#.*$/gm, ""), /pull_request_target|secrets\./);
});

test("AC6 the existing ubuntu jobs are unchanged and test-windows is not conditional or non-blocking", () => {
  for (const n of ["lint", "test", "build"]) assert.match(block(jobs, n, 2).join("\n"), /runs-on: ubuntu-24\.04/);
  assert.doesNotMatch(winText(), /continue-on-error|^\s*if:/m);
});

test("AC3 Windows-only tests in project-path.test.ts skip only on non-Windows platforms", () => {
  const src = fs.readFileSync(path.join(root, "tests", "server", "project-path.test.ts"), "utf8");
  const skips = src.split("\n").filter((l) => /\bskip\b/.test(l));
  assert.ok(skips.length > 0);
  for (const l of skips) {
    assert.match(l, /process\.platform\s*!==\s*"win32"/, `unexpected skip condition: ${l}`);
  }
});

test("AC5 .gitattributes keeps LF checkout", () => {
  const ga = fs.readFileSync(path.join(root, ".gitattributes"), "utf8");
  assert.match(ga, /^\* text=auto eol=lf$/m);
});
