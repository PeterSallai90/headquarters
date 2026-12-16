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

test("AC1 node:child_process is imported only in gh.ts, folder-dialog.ts, open-launcher.ts, editor-launcher.ts and process-tree.ts (#73 AC9, #46, #92, #48)", () => {
  const users = src
    .filter((s) => /node:child_process|from "child_process"/.test(s.text))
    .map((s) => path.basename(s.file));
  assert.deepEqual(users.sort(), [
    "editor-launcher.ts",
    "folder-dialog.ts",
    "gh.ts",
    "open-launcher.ts",
    "process-tree.ts",
  ]);
  assert.ok(src.some((s) => s.file.replaceAll("\\", "/").endsWith("src/server/github/gh.ts")));
  assert.ok(src.some((s) => s.file.replaceAll("\\", "/").endsWith("src/server/run/process-tree.ts")));
});

test("AC1 src has no shell use, no token handling; #42 mutation only in write.ts", () => {
  for (const s of src) {
    assert.doesNotMatch(s.text, /shell:\s*true|\bexecSync\b|\bspawnSync\b|(?<!\.)\bexec\(/, s.file);
    assert.doesNotMatch(s.text, /GH_TOKEN|GITHUB_TOKEN|auth token/, s.file);
    // #42 AC14: the only write file may use the word; every other file must not.
    if (s.file.replaceAll("\\", "/").endsWith("src/server/github/write.ts")) continue;
    assert.doesNotMatch(s.text, /\bmutation\b/i, s.file);
  }
});

test("#42 AC11 input is written to stdin as UTF-8 and comes back unchanged (60,000 characters)", async () => {
  const text = "héllo wörld ✓ 日本語 \n".repeat(3000).slice(0, 60_000);
  const out = await run(["stdin"], { input: text, timeoutMs: 10_000 });
  assert.equal(out.kind, "done");
  if (out.kind === "done") assert.equal(out.stdout, text);
});

test("#42 without input stdin is closed at once (the child does not wait)", async () => {
  const out = await run(["stdin"], { timeoutMs: 5000 });
  assert.equal(out.kind, "done");
  if (out.kind === "done") assert.equal(out.stdout, "");
});
