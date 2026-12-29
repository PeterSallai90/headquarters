// AC5 and AC18: generated and local folders are ignored. Run: node --test tests/repo/gitignore.test.ts
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { root } from "../helpers/net.ts";

function ignored(p: string): boolean {
  try {
    execFileSync("git", ["check-ignore", "-q", p], { cwd: root });
    return true;
  } catch {
    return false;
  }
}

test("AC5 dist/ is gitignored", () => {
  assert.ok(ignored("dist/ui/index.html"));
  assert.ok(ignored("dist/server/main.js"));
});

test("AC18 node_modules, config/local and data are gitignored", () => {
  assert.ok(ignored("node_modules/x/index.js"));
  assert.ok(ignored("config/local/night-guard.json"));
  assert.ok(ignored("config/local/accounts.json"));
  assert.ok(ignored("data/ai-usage.json"));
});
