// #38 AC1: the gh runner and the source rules. Run: node --test tests/server/gh-runner.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { createGhRunner } from "../../src/server/github/gh.ts";

const fixture = path.resolve(import.meta.dirname, "fixtures", "fake-gh.ts");
const run = createGhRunner({ command: process.execPath, prefixArgs: [fixture] });

test("AC1 arguments reach the child unchanged as an array", async () => {
  const args = ["echo", "a b", 'q"uote', "x&y|z;w", "$HOME", "-f", "@file"];
  const out = await run(args);
  assert.equal(out.kind, "done");
  if (out.kind === "done") assert.deepEqual(JSON.parse(out.stdout), args.slice(1));
});

test("AC1 a slow command ends as timeout", async () => {
  assert.deepEqual(await run(["sleep"], { timeoutMs: 300 }), { kind: "timeout" });
});

test("AC1 output over the cap ends as too-large", async () => {
  assert.deepEqual(await run(["big"]), { kind: "too-large" });
});

test("AC1 a missing command ends as missing and never rejects", async () => {
  const none = createGhRunner({ command: "hq-no-such-command-xyz" });
  assert.deepEqual(await none(["x"]), { kind: "missing" });
});

test("AC1 exit code and stderr are passed through", async () => {
  const out = await run(["exit", "4"]);
  assert.equal(out.kind, "done");
  if (out.kind === "done") {
    assert.equal(out.exitCode, 4);
    assert.match(out.stderr, /SENTINEL-stderr-text/);
  }
});

function sources(dir: string): { file: string; text: string }[] {
  return fs.readdirSync(dir, { withFileTypes: true, recursive: true }).flatMap((e) => {
    if (!e.isFile() || !/\.(ts|tsx)$/.test(e.name)) return [];
    const file = path.join(e.parentPath, e.name);
    return [{ file, text: fs.readFileSync(file, "utf8") }];
  });
}
const src = sources(path.resolve(import.meta.dirname, "..", "..", "src"));

test("AC1 node:child_process is imported only in src/server/github/gh.ts", () => {
  const users = src
    .filter((s) => /node:child_process|from "child_process"/.test(s.text))
    .map((s) => path.basename(s.file));
  assert.deepEqual(users, ["gh.ts"]);
  assert.ok(src.some((s) => s.file.replaceAll("\\", "/").endsWith("src/server/github/gh.ts")));
});

test("AC1 src has no shell use, no token handling and no mutation", () => {
  for (const s of src) {
    assert.doesNotMatch(s.text, /shell:\s*true|\bexecSync\b|\bspawnSync\b|(?<!\.)\bexec\(/, s.file);
    assert.doesNotMatch(s.text, /GH_TOKEN|GITHUB_TOKEN|auth token/, s.file);
    assert.doesNotMatch(s.text, /\bmutation\b/, s.file);
  }
});
