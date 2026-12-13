// #45 AC3, AC7: shared helpers of the Files page. Run: node --test tests/shared/files.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { filesHref, fileType, PAGE_SIZE, showingText } from "../../src/shared/files.ts";
import * as format from "../../src/shared/format.ts";

test("AC7 the page size is 500", () => assert.equal(PAGE_SIZE, 500));

test("AC3 fileType: Image, Text and Other from the extension, case-insensitive", () => {
  for (const n of [
    "a.png",
    "A.PNG",
    "x.jpg",
    "x.jpeg",
    "x.gif",
    "x.webp",
    "x.svg",
    "x.bmp",
    "x.ico",
    "x.tif",
    "x.tiff",
    "x.avif",
  ]) {
    assert.equal(fileType(n), "Image", n);
  }
  for (const n of [
    "a.txt",
    "README.md",
    "x.json",
    "x.ts",
    "x.tsx",
    "x.css",
    "x.html",
    "x.yml",
    "x.toml",
    "x.ink",
    "x.po",
    "x.gd",
    "x.tscn",
    "x.cs",
    "x.ps1",
    "B.TXT",
  ]) {
    assert.equal(fileType(n), "Text", n);
  }
  for (const n of ["a.bin", "a.exe", "a.zip", "noext", "archive.tar.gz", "x.", "a.png.bak"])
    assert.equal(fileType(n), "Other", n);
});

test("AC3 fileType: a name whose only dot is the first character uses the rest as its extension", () => {
  assert.equal(fileType(".gitignore"), "Text");
  assert.equal(fileType(".gitattributes"), "Text");
  assert.equal(fileType(".editorconfig"), "Text");
  assert.equal(fileType(".env"), "Other");
  assert.equal(fileType(".png"), "Image");
});

test("AC3 sizes use plain units B, KB, MB", () => {
  assert.equal(format.formatBytes(0), "0 B");
  assert.equal(format.formatBytes(999), "999 B");
  assert.equal(format.formatBytes(4210), "4.2 KB");
  assert.equal(format.formatBytes(2_500_000), "2.5 MB");
});

test("AC3 formatDateTime gives local time as YYYY-MM-DD HH:mm; a value that is not a time gives -", () => {
  const fmt = (format as unknown as { formatDateTime: (s: string) => string }).formatDateTime;
  assert.equal(typeof fmt, "function");
  assert.equal(fmt(new Date(2026, 0, 2, 3, 4).toISOString()), "2026-01-02 03:04");
  assert.equal(fmt(new Date(2026, 11, 31, 23, 59, 59).toISOString()), "2026-12-31 23:59");
  for (const bad of ["", "not a time", "2026-13-45"]) assert.equal(fmt(bad), "-");
});

test("AC7 showingText: plain digits for the range, thousands separator for the total", () => {
  assert.equal(showingText(501, 1000, 10000), "Showing 501-1000 of 10,000");
  assert.equal(showingText(1, 500, 10000), "Showing 1-500 of 10,000");
  assert.equal(showingText(9501, 10000, 10000), "Showing 9501-10000 of 10,000");
  assert.equal(showingText(1, 3, 3), "Showing 1-3 of 3");
});

test("AC2 filesHref omits path at the top, page 1 and hidden off", () => {
  const url = new URL(filesHref("alpha", { path: [], page: 1, hidden: false }), "http://x");
  assert.equal(url.pathname, "/projects/alpha/files");
  assert.equal(url.search, "");
});

test("AC2 filesHref carries path, page and hidden in the address", () => {
  const url = new URL(filesHref("alpha", { path: ["story", "en"], page: 2, hidden: true }), "http://x");
  assert.equal(url.pathname, "/projects/alpha/files");
  assert.equal(url.searchParams.get("path"), "story/en");
  assert.equal(url.searchParams.get("page"), "2");
  assert.equal(url.searchParams.get("hidden"), "1");
});

test("AC12 filesHref round-trips non-ASCII, spaces and plus signs", () => {
  const segs = ["a+b c", "Ő mappa", "árvíztűrő tükörfúrógép&x=1#y"];
  const url = new URL(filesHref("alpha", { path: segs, page: 1, hidden: false }), "http://x");
  assert.equal(url.searchParams.get("path"), segs.join("/"));
  assert.equal([...url.searchParams.keys()].length, 1);
});
