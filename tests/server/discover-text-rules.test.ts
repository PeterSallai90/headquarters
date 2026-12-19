// #96 AC5, AC8, AC14, AC16, AC18: the pure recognition rules (ADR 0013 rule 5). Run: node --test tests/server/discover-text-rules.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { readHead, readSmallJson } from "../../src/server/discover/read-limits.ts";
import {
  idFromFolderName,
  nameFromClaudeMd,
  repoFromRemote,
  runSuggestion,
  translationsFrom,
} from "../../src/server/discover/text-rules.ts";
import { fresh } from "../helpers/discover-app.ts";

// built at run time so no e-mail-like literal sits in the tracked file (hygiene test)
const AT = String.fromCharCode(64);

test("AC5 name: the first heading, cut at ' – ', ' - ', ' — ' or ': '", () => {
  assert.equal(nameFromClaudeMd("# Cozy Aquarium – rules for AI contributors\n\ntext", "x"), "Cozy Aquarium");
  assert.equal(nameFromClaudeMd("# Name - rules\n", "x"), "Name");
  assert.equal(nameFromClaudeMd("# Name — rules\n", "x"), "Name");
  assert.equal(nameFromClaudeMd("## Name: rules\n", "x"), "Name");
  assert.equal(nameFromClaudeMd("Intro text\n\n###### Deep heading\n", "x"), "Deep heading");
});
test("AC5 name: no heading, an empty heading or a heading inside a code fence gives the folder name", () => {
  assert.equal(nameFromClaudeMd("just text\n", "my-folder"), "my-folder");
  assert.equal(nameFromClaudeMd("#\n", "my-folder"), "my-folder");
  assert.equal(nameFromClaudeMd("", "my-folder"), "my-folder");
  assert.equal(nameFromClaudeMd("```\n# Not a heading\n```\n# Real\n", "f"), "Real");
  assert.equal(nameFromClaudeMd("```\n# Only in fence\n```\n", "f"), "f");
});
test("AC5/AC17 name: control and bidirectional characters are removed and the name is at most 80 characters", () => {
  const dirty = `# Na\u0000m\u001be\u202e\u2066 ok\u200f\n`;
  const clean = nameFromClaudeMd(dirty, "x");
  assert.equal(clean, "Name ok");
  const long = nameFromClaudeMd(`# ${"A".repeat(200)}\n`, "x");
  assert.equal(long.length, 80);
  assert.equal(nameFromClaudeMd("#\n", "F".repeat(200)).length, 80);
});

test("AC5 id: lower-case slug of the folder name", () => {
  assert.equal(idFromFolderName("Cozy Aquarium"), "cozy-aquarium");
  assert.equal(idFromFolderName("My_Project.v2"), "my-project-v2");
  assert.equal(idFromFolderName("Café Ünï"), "cafe-uni");
  assert.equal(idFromFolderName("--a--b--"), "a-b");
  assert.equal(idFromFolderName("A".repeat(100))?.length, 64);
});
test("AC6 id: a name that cannot become an id gives null", () => {
  for (const n of ["日本語", "___", "!!!", ""]) assert.equal(idFromFolderName(n), null, n);
});

test("AC5 repo: GitHub forms give owner/name, the rest gives null", () => {
  const ok: [string, string][] = [
    ["https://github.com/example-owner/example-repo.git", "example-owner/example-repo"],
    ["https://github.com/example-owner/example-repo", "example-owner/example-repo"],
    [`https://token${AT}github.com/o/n.git`, "o/n"],
    [`https://user:secret${AT}GitHub.com/o/n`, "o/n"],
    [`ssh://git${AT}github.com/o/n.git`, "o/n"],
    [`git${AT}github.com:o/n.git`, "o/n"],
    [`git${AT}github.com:o/n`, "o/n"],
  ];
  for (const [url, repo] of ok) assert.equal(repoFromRemote(url), repo, url);
  for (const url of [
    `git${AT}gitlab.com:o/n`,
    "https://github.com/o",
    "https://github.com.evil/o/n",
    "https://evil.example/github.com/o/n",
    "https://github.com/o/n/extra",
    "file:///C:/repos/x",
    "C:\\repos\\x",
    "",
    "not a url",
  ]) {
    assert.equal(repoFromRemote(url), null, url);
  }
});

test("AC18 run suggestion: Node dev, else start, Godot, else none", () => {
  assert.deepEqual(runSuggestion("node", { dev: true, start: true }), { words: ["npm", "run", "dev"], opens: "web" });
  assert.deepEqual(runSuggestion("node", { start: true }), { words: ["npm", "run", "start"], opens: "web" });
  assert.equal(runSuggestion("node", {}), null);
  assert.equal(runSuggestion("unknown", {}), null);
  assert.deepEqual(runSuggestion("godot", {}), { words: ["godot", "--path", "."], opens: "window" });
  assert.deepEqual(runSuggestion("godot", {}, "game"), { words: ["godot", "--path", "game"], opens: "window" });
});

test("AC5 translations: po first, then json-ink, else none", () => {
  assert.equal(translationsFrom("a/b.po\0c.txt\0"), "po");
  assert.equal(translationsFrom("story.ink.json\0"), "json-ink");
  assert.equal(translationsFrom("story.ink\0"), "json-ink");
  assert.equal(translationsFrom("x.po\0y.ink.json\0"), "po");
  assert.equal(translationsFrom("readme.md\0"), "none");
  assert.equal(translationsFrom(""), "none");
});

test("AC14 readHead reads at most 64 KiB of a huge file and nothing for a missing one", async () => {
  const dir = fresh("rl");
  const f = path.join(dir, "CLAUDE.md");
  fs.writeFileSync(f, `# Head\n${"line of text\n".repeat(5000 * 4)}`);
  const head = await readHead(f, 64 * 1024);
  assert.ok(typeof head === "string");
  assert.ok(Buffer.byteLength(head) <= 64 * 1024);
  assert.ok(head.startsWith("# Head"));
  assert.ok(Buffer.byteLength(head) > 60 * 1024, "reads the full window");
  const small = path.join(dir, "small.md");
  fs.writeFileSync(small, "# Tiny\n");
  assert.equal(await readHead(small, 64 * 1024), "# Tiny\n");
});
test("AC14 readSmallJson parses a file under 1 MiB and returns null at or above it, for a folder or for bad JSON", async () => {
  const dir = fresh("rj");
  const ok = path.join(dir, "ok.json");
  fs.writeFileSync(ok, JSON.stringify({ scripts: { dev: "x" } }));
  assert.deepEqual(await readSmallJson(ok, 1024 * 1024), { scripts: { dev: "x" } });
  const big = path.join(dir, "big.json");
  fs.writeFileSync(big, JSON.stringify({ pad: "x".repeat(1024 * 1024) }));
  assert.equal(await readSmallJson(big, 1024 * 1024), null);
  const bad = path.join(dir, "bad.json");
  fs.writeFileSync(bad, "{ nope");
  assert.equal(await readSmallJson(bad, 1024 * 1024), null);
  assert.equal(await readSmallJson(dir, 1024 * 1024), null);
  assert.equal(await readSmallJson(path.join(dir, "missing.json"), 1024 * 1024), null);
});
