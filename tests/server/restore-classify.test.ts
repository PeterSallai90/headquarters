// #67: the pure path rules of restore. Names to match: src/server/restore/classify.ts
// canonicalPath(p) -> string[] | { refused: ... } (a refusal is any non-array), findDuplicates(paths) -> string[].
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { canonicalPath, findDuplicates } from "../../src/server/restore/classify.ts";

describe("#67 AC 6: canonicalPath", () => {
  it("accepts plain relative paths and returns their segments", () => {
    assert.deepEqual(canonicalPath("previews/a.png"), ["previews", "a.png"]);
    assert.deepEqual(canonicalPath(".claude/state/s.json"), [".claude", "state", "s.json"]);
  });
  for (const bad of [
    "../x",
    "a/../b",
    "./a",
    "a//b",
    "a\\b",
    "/abs",
    "C:/x",
    "C:x",
    ".git/hooks/pre-commit",
    ".GIT/config",
    "a/.git/config",
    "CON",
    "a/NUL.txt",
    "trailing./a",
    "a/b.",
    "a/b ",
    "a:stream",
    "a*b",
    "a?b",
    "",
  ]) {
    it(`refuses ${JSON.stringify(bad)}`, () => {
      assert.equal(Array.isArray(canonicalPath(bad)), false);
    });
  }
});

describe("#67 AC 6: findDuplicates", () => {
  it("finds paths that differ only in case", () => {
    const d = findDuplicates(["a/B.txt", "a/b.txt", "c.txt"]);
    assert.deepEqual([...d].sort(), ["a/B.txt", "a/b.txt"]);
  });
  it("finds nothing in a list without duplicates", () => {
    assert.equal(findDuplicates(["a", "b"]).length, 0);
  });
});
