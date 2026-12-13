// #46 AC1, AC5, AC10: the one allow-list and the name rule. Pure functions. Run: node --test tests/shared/open-rules.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import * as rules from "../../src/shared/open-rules.ts";

const ALLOWED = "png jpg jpeg gif webp svg bmp txt md json ink po pot csv log pdf mp3 wav ogg flac mp4 webm mkv".split(
  " ",
);

test("AC1 OPEN_EXTENSIONS is one frozen set with exactly the allowed types", () => {
  assert.deepEqual([...rules.OPEN_EXTENSIONS].sort(), [...ALLOWED].sort());
  assert.ok(rules.OPEN_EXTENSIONS instanceof Set);
  assert.ok(!rules.OPEN_EXTENSIONS.has("exe"));
});

test("AC1/AC5 every allowed extension is openable, in lower, upper and mixed case", () => {
  for (const ext of ALLOWED) {
    assert.equal(rules.openableName(`file.${ext}`), true, ext);
    assert.equal(rules.openableName(`FILE.${ext.toUpperCase()}`), true, ext.toUpperCase());
  }
  assert.equal(rules.openableName("Cover.Png"), true);
  assert.equal(rules.openableName("COVER.PNG"), true);
});

test("AC1 names with spaces, accents and punctuation are judged by the last extension only", () => {
  for (const n of [
    "my cover & more.png",
    "a;b.png",
    "100%.png",
    "a^b.png",
    "a,b.png",
    "kép 😀.png",
    "it's.png",
    ".png",
  ]) {
    assert.equal(rules.openableName(n), true, n);
  }
  assert.equal(rules.openableName("a.exe.png"), true);
});

test("AC5 executable and script types are refused", () => {
  const bad = "exe bat cmd ps1 lnk msi vbs js jar com scr url reg sh app dll hta wsf cpl msc py html htm svgz".split(
    " ",
  );
  for (const ext of bad) {
    assert.equal(rules.openableName(`tool.${ext}`), false, ext);
    assert.equal(rules.openableName(`TOOL.${ext.toUpperCase()}`), false, ext.toUpperCase());
  }
});

test("AC5 no extension, trailing dot or space, double extension, stream and look-alike names are refused", () => {
  for (const n of [
    "noext",
    "a.",
    "a.png.",
    "a.png ",
    "a.png  ",
    "a.png.exe",
    "a.png:x",
    "a.png:x:$DATA",
    "a.png::$DATA",
    "",
    "a.p ng",
    "a.png\u0000",
    "a.\uFB01le", // ligature fi
    "a.png\u212A", // Kelvin sign
    "a.\u0131ni", // dotless i
    "a.\uFF50ng", // full width p
    "a.pn\u0261", // latin small g with script form
    `a.${"p".repeat(11)}`, // 11-character extension
    "a.png.bat",
    "a.log.ps1",
  ]) {
    assert.equal(rules.openableName(n), false, JSON.stringify(n));
  }
});

test("AC5 isNamespaceFolderName flags names ending in a brace group and nothing else", () => {
  for (const n of ["x.{21EC2020-3AEA-1069-A2DD-08002B30309D}", "a.{b}", ".{x}"]) {
    assert.equal(rules.isNamespaceFolderName(n), true, n);
  }
  for (const n of ["x", "x.png", "{a}", "a.{b}c", "a.{b}.png", "a.{b{c}}", "a.{}x"]) {
    assert.equal(rules.isNamespaceFolderName(n), false, n);
  }
});

test("AC10 MAX_OPEN_PATH is 4096", () => {
  assert.equal(rules.MAX_OPEN_PATH, 4096);
});
