// AC18 and AC19: no secrets or personal data in tracked files; UTF-8, LF, no BOM.
// Run: node --test tests/repo/hygiene.test.ts
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { root } from "../helpers/net.ts";

const BINARY = /\.(png|jpe?g|gif|ico|woff2?|zip|jar)$/i;
// cmd.exe needs CRLF in this one file (.gitattributes).
const CRLF_FILES = new Set(["phone-app/gradlew.bat"]);
const files = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" })
  .split("\0")
  .filter((f) => f && !BINARY.test(f) && fs.existsSync(path.join(root, f)));

const PATTERNS: [string, RegExp][] = [
  ["e-mail address", /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/],
  ["Windows user path", /[A-Za-z]:\\+Users\\+[^\\\s]+/],
  ["macOS user path", /\/Users\/[A-Za-z0-9._-]+\//],
  ["Linux home path", /\/home\/[A-Za-z0-9._-]+\//],
  ["GitHub token", /\b(?:ghp_|gho_|ghs_|github_pat_)[A-Za-z0-9_]{10,}/],
];

test("AC18 tracked files contain no e-mail addresses, local paths or tokens", () => {
  const hits: string[] = [];
  for (const f of files) {
    const text = fs.readFileSync(path.join(root, f), "utf8");
    for (const [name, re] of PATTERNS) if (re.test(text)) hits.push(`${f}: ${name}`);
  }
  assert.deepEqual(hits, []);
});

test("AC19 tracked text files are UTF-8, have no BOM and no CR", () => {
  const bad: string[] = [];
  for (const f of files) {
    const buf = fs.readFileSync(path.join(root, f));
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(buf);
    } catch {
      bad.push(`${f}: not UTF-8`);
      continue;
    }
    if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) bad.push(`${f}: BOM`);
    if (buf.includes(0x0d) && !CRLF_FILES.has(f)) bad.push(`${f}: CR`);
  }
  assert.deepEqual(bad, []);
});

test("AC19 .editorconfig, .gitattributes and Biome enforce LF", () => {
  const read = (f: string) => {
    assert.ok(fs.existsSync(path.join(root, f)), `missing ${f}`);
    return fs.readFileSync(path.join(root, f), "utf8");
  };
  assert.match(read(".editorconfig"), /^end_of_line\s*=\s*lf$/m);
  assert.match(read(".editorconfig"), /^charset\s*=\s*utf-8$/m);
  assert.match(read(".gitattributes"), /^\* text=auto eol=lf$/m);
  assert.match(read("biome.json"), /"lineEnding"\s*:\s*"lf"/);
});
