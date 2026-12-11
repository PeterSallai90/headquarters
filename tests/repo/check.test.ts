// AC11: scripts/check.ts runs all parts, prints failures first, exits non-zero on any failure.
// Run: node --test tests/repo/check.test.ts
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { cleanEnv, root } from "../helpers/net.ts";

const tmps: string[] = [];
after(() => {
  for (const d of tmps) fs.rmSync(d, { recursive: true, force: true });
});

function npmCli(): string {
  if (process.env.npm_execpath) return process.env.npm_execpath;
  const dir = path.dirname(process.execPath);
  for (const c of [
    path.join(dir, "node_modules", "npm", "bin", "npm-cli.js"),
    path.join(dir, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"),
  ]) {
    if (fs.existsSync(c)) return c;
  }
  throw new Error("npm-cli.js not found");
}

/** Temp copy of scripts/check.ts with fake parts: [name, exit code, output]. */
function fixture(parts: [string, number, string][]): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hq-check-"));
  tmps.push(dir);
  const src = path.join(root, "scripts", "check.ts");
  assert.ok(fs.existsSync(src), "missing file: scripts/check.ts");
  fs.mkdirSync(path.join(dir, "scripts"));
  fs.copyFileSync(src, path.join(dir, "scripts", "check.ts"));
  const scripts: Record<string, string> = {};
  for (const [name, code, out] of parts) scripts[name] = `node -e "console.log('${out}');process.exit(${code})"`;
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "fixture", type: "module", scripts }));
  return dir;
}

function run(dir: string, env: NodeJS.ProcessEnv) {
  const r = spawnSync(process.execPath, ["scripts/check.ts"], { cwd: dir, env, encoding: "utf8" });
  return { status: r.status, text: `${r.stdout}\n${r.stderr}` };
}

const ALL = ["lint", "typecheck", "test:node", "test:ui"];

test("AC11 a failing part gives exit 1, every part still runs, failures print before the summary", () => {
  const dir = fixture([
    ["lint", 0, "LINT-OUT"],
    ["typecheck", 1, "TYPECHECK-BROKEN"],
    ["test:node", 0, "NODE-OUT"],
    ["test:ui", 1, "UI-BROKEN"],
  ]);
  const { status, text } = run(dir, cleanEnv({ npm_execpath: npmCli() }));
  assert.equal(status, 1);
  assert.match(text, /ok\s+lint/);
  assert.match(text, /FAIL\s+typecheck/);
  assert.match(text, /ok\s+test:node/, "must not stop after the first failure");
  assert.match(text, /FAIL\s+test:ui/);
  assert.ok(text.indexOf("TYPECHECK-BROKEN") >= 0 && text.indexOf("UI-BROKEN") >= 0);
  assert.ok(
    text.indexOf("TYPECHECK-BROKEN") < text.search(/ok\s+lint/),
    "failure output comes before the summary lines",
  );
});

test("AC11 all parts passing gives exit 0 and ok per part", () => {
  const dir = fixture(ALL.map((n): [string, number, string] => [n, 0, "fine"]));
  const { status, text } = run(dir, cleanEnv({ npm_execpath: npmCli() }));
  assert.equal(status, 0);
  for (const n of ALL) assert.match(text, new RegExp(`ok\\s+${n}`));
});

test("AC11 without npm it prints 'run it with npm run check' and exits 1", () => {
  const dir = fixture(ALL.map((n): [string, number, string] => [n, 0, "fine"]));
  const { status, text } = run(dir, cleanEnv({}, ["npm_execpath", "HQ_PORT"]));
  assert.equal(status, 1);
  assert.match(text, /npm run check/);
});

test("AC11 the real package.json check script uses scripts/check.ts and includes lint, typecheck and both test runners", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  assert.match(pkg.scripts.check, /scripts\/check\.ts/);
  const src = fs.readFileSync(path.join(root, "scripts", "check.ts"), "utf8");
  for (const n of ALL) assert.ok(src.includes(n), `check.ts does not run ${n}`);
  assert.match(pkg.scripts["test:node"], /tests\/ci/);
  assert.equal(pkg.scripts["test:ui"], "vitest run");
  assert.match(pkg.scripts.typecheck, /tsc --noEmit/);
});
