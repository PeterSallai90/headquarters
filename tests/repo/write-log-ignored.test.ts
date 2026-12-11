// #42 AC7: the write log is gitignored and its path is a server constant under data/.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

const root = path.resolve(import.meta.dirname, "..", "..");

test("AC7 data/github-writes.jsonl is gitignored", () => {
  const r = spawnSync("git", ["check-ignore", "-q", "data/github-writes.jsonl"], { cwd: root });
  assert.equal(r.status, 0);
});

test("AC7 config.ts defines WRITE_LOG_FILE under data/", () => {
  const text = fs.readFileSync(path.join(root, "src", "server", "config.ts"), "utf8");
  assert.match(text, /WRITE_LOG_FILE\s*=\s*join\(ROOT,\s*"data",\s*"github-writes\.jsonl"\)/);
});
