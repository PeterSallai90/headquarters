// #45: pure helpers of the Files listing. Run: node --test tests/server/files-units.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { clampPage, sortEntries } from "../../src/server/project-files.ts";
import { cleanSegment } from "../../src/server/project-path.ts";

const ent = (name: string, dir = false) => ({ name, isDirectory: () => dir });

test("cleanSegment returns a clean name and null for everything the lexical rules refuse", () => {
  for (const ok of ["a", "a.b", ".github", ".git", "árvíz tűrő.txt", "Ő mappa", "a+b"])
    assert.equal(cleanSegment(ok), ok);
  for (const bad of [
    "",
    ".",
    "..",
    "a/b",
    "a\\b",
    "a:b",
    "CON",
    "aux.txt",
    "bad.",
    "bad ",
    "a?b",
    "a<b",
    "x\0y",
    "C:",
  ]) {
    assert.equal(cleanSegment(bad), null, JSON.stringify(bad));
  }
});

test("AC1 sortEntries: folders first, each group case-insensitive, total order for names that differ only by case", () => {
  const input = [ent("b.txt"), ent("A.txt"), ent("Zeta", true), ent("alpha", true), ent("Beta", true), ent("c")];
  const out = sortEntries(input).map((e) => e.name);
  assert.deepEqual(out, ["alpha", "Beta", "Zeta", "A.txt", "b.txt", "c"]);
  const tie1 = sortEntries([ent("a.txt"), ent("A.txt")]).map((e) => e.name);
  const tie2 = sortEntries([ent("A.txt"), ent("a.txt")]).map((e) => e.name);
  assert.deepEqual(tie1, tie2, "the order does not depend on the input order");
});

test("AC1 sortEntries puts anything that is not a directory (files, links) with the files", () => {
  const out = sortEntries([ent("z-link"), ent("m", true), ent("a-file")]).map((e) => e.name);
  assert.deepEqual(out, ["m", "a-file", "z-link"]);
});

test("AC7 clampPage: bad or missing input is page 1, too large is the last page", () => {
  for (const raw of [undefined, null, "", "0", "-1", "abc", "1.5", "01", " 2", "2 ", "1e2"]) {
    assert.equal(clampPage(raw as string | undefined, 20), 1, String(raw));
  }
  assert.equal(clampPage("1", 20), 1);
  assert.equal(clampPage("7", 20), 7);
  assert.equal(clampPage("20", 20), 20);
  assert.equal(clampPage("21", 20), 20);
  assert.equal(clampPage("999999999", 20), 20);
  // More than 9 digits is still too large, not invalid: the last page.
  for (const big of ["1000000000", "99999999999999999999", `1${"0".repeat(60)}`]) {
    assert.equal(clampPage(big, 20), 20, big);
  }
  assert.equal(clampPage("5", 1), 1);
});
