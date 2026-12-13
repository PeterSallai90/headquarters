// #48 AC10/AC11 / ADR 0012: static rules for src/server/run/ and the Run feature's wiring.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

const dir = path.resolve(import.meta.dirname, "..", "..", "src", "server", "run");
const files = fs
  .readdirSync(dir)
  .filter((f) => f.endsWith(".ts"))
  .map((f) => ({ f, text: fs.readFileSync(path.join(dir, f), "utf8") }));
const get = (name: string) => files.find((x) => x.f === name)?.text ?? "";

test("AC11 the run modules exist", () => {
  for (const n of [
    "output.ts",
    "address.ts",
    "program.ts",
    "process-tree.ts",
    "manager.ts",
    "project-run.ts",
    "probe.ts",
  ]) {
    assert.ok(
      files.some((x) => x.f === n),
      n,
    );
  }
});

test("AC10 no run module imports a node:fs write function", () => {
  for (const { f, text } of files) {
    assert.doesNotMatch(
      text,
      /\b(writeFile|writeFileSync|appendFile|appendFileSync|createWriteStream|rename|renameSync|unlink|unlinkSync|rm|rmSync|mkdir|mkdirSync|copyFile|copyFileSync)\b\s*[,}]?[^;]*from\s+["'](node:)?fs(\/promises)?["']/,
      f,
    );
    assert.doesNotMatch(
      text,
      /(fs|promises)\.(writeFile|appendFile|createWriteStream|rename|unlink|rm|mkdir|copyFile)/,
      f,
    );
  }
});

test("AC11 no run module imports a git or gh runner", () => {
  for (const { f, text } of files) {
    assert.doesNotMatch(text, /from\s+["'][^"']*(github|gh-runner|\/gh)[^"']*["']/i, f);
    assert.doesNotMatch(text, /["']git["']|["']gh["']/, f);
  }
});

test("AC2 no run module uses a shell: shell true, exec( or a cmd.exe call", () => {
  for (const { f, text } of files) {
    assert.doesNotMatch(text, /shell:\s*true/, f);
    assert.doesNotMatch(text, /(?<![.\w])exec\(|execSync\(/, f);
    assert.doesNotMatch(text, /cmd\.exe|["']sh["']\s*,\s*\[?["']-c/i, f);
  }
  assert.match(get("manager.ts") + get("project-run.ts"), /shell:\s*false/);
});

test("AC9 only the probe module sends the local-address request", () => {
  assert.match(get("probe.ts"), /fetch\(|node:http/);
  assert.match(get("probe.ts"), /redirect:\s*["']manual["']/);
  assert.doesNotMatch(get("manager.ts"), /fetch\(/);
});
