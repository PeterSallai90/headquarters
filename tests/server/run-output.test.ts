// #48 AC3/AC9: output buffer and local address finder. Run: node --test tests/server/run-output.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { findLocalAddress } from "../../src/server/run/address.ts";
import { createOutputBuffer } from "../../src/server/run/output.ts";

const buf = () => createOutputBuffer({ maxLines: 200, maxLineChars: 2000 });
const texts = (b: ReturnType<typeof buf>) => b.lines().map((l) => l.text);

test("AC3 100,000 lines keep the last 200 and count the dropped ones", () => {
  const b = buf();
  for (let i = 1; i <= 100_000; i++) b.push("out", Buffer.from(`line ${i}\n`));
  assert.equal(b.lines().length, 200);
  assert.equal(b.lines()[0].text, "line 99801");
  assert.equal(b.lines()[199].text, "line 100000");
  assert.equal(b.dropped(), 99_800);
  const seqs = b.lines().map((l) => l.seq);
  assert.deepEqual(
    seqs,
    [...seqs].sort((a, c) => a - c),
  );
});

test("AC3 a 1 MB line in 64 KiB chunks becomes 2,000 characters with cut", () => {
  const b = buf();
  const chunk = Buffer.alloc(65536, "x");
  for (let i = 0; i < 16; i++) b.push("out", chunk);
  b.push("out", Buffer.from("\nnext\n"));
  const [long, next] = b.lines();
  assert.equal(long.text.length, 2000);
  assert.equal(long.cut, true);
  assert.equal(next.text, "next");
  assert.equal(next.cut, false);
});

test("AC3 an unfinished long line never grows past the limit (end flushes it)", () => {
  const b = buf();
  b.push("out", Buffer.alloc(5000, "y"));
  b.end("out");
  assert.equal(b.lines().length, 1);
  assert.equal(b.lines()[0].text.length, 2000);
  assert.equal(b.lines()[0].cut, true);
});

test("AC3 a 4-byte UTF-8 character split across chunks stays whole", () => {
  const b = buf();
  const bytes = Buffer.from("a😀b\n");
  b.push("out", bytes.subarray(0, 3));
  b.push("out", bytes.subarray(3));
  assert.deepEqual(texts(b), ["a😀b"]);
});

test("AC3 CRLF, a final line without newline and escape sequences", () => {
  const b = buf();
  b.push("out", Buffer.from("one\r\ntwo \x1b[31mred\x1b[0m\r\n\x1b]0;title\x07three\x01\ttab"));
  assert.deepEqual(texts(b), ["one", "two red"]);
  b.end("out");
  assert.deepEqual(texts(b), ["one", "two red", "three\ttab"]);
});

test("AC3 partial lines of stdout and stderr never mix", () => {
  const b = buf();
  b.push("out", Buffer.from("out-a"));
  b.push("err", Buffer.from("err-a"));
  b.push("out", Buffer.from("-b\n"));
  b.push("err", Buffer.from("-b\n"));
  const l = b.lines();
  assert.deepEqual(
    l.map((x) => [x.stream, x.text]),
    [
      ["out", "out-a-b"],
      ["err", "err-a-b"],
    ],
  );
});

test("AC3 empty input gives no lines", () => {
  const b = buf();
  b.push("out", Buffer.alloc(0));
  b.end("out");
  b.end("err");
  assert.deepEqual(b.lines(), []);
  assert.equal(b.dropped(), 0);
});

test("AC9 findLocalAddress accepts localhost and 127.0.0.1, any case, and drops the path", () => {
  assert.equal(findLocalAddress("  Local:   http://localhost:5173/"), "http://localhost:5173/");
  assert.equal(findLocalAddress("http://127.0.0.1:3000/some/path?x=1"), "http://127.0.0.1:3000/");
  assert.equal(findLocalAddress("HTTP://LOCALHOST:8080"), "http://localhost:8080/");
  assert.equal(findLocalAddress("ready http://localhost:80 now"), "http://localhost:80/");
});

test("AC9 findLocalAddress refuses other hosts, schemes and bad ports", () => {
  for (const line of [
    "https://localhost:5173/",
    "http://localhost.evil.test:5173/",
    "http://0.0.0.0:5173/",
    "http://[::1]:5173/",
    "http://192.168.1.5:5173/",
    "http://example.com:5173/",
    "http://localhost:0/",
    "http://localhost:65536/",
    "http://localhost/",
    "http://localhost:80evil/",
    "",
  ]) {
    assert.equal(findLocalAddress(line), null, line);
  }
  assert.equal(findLocalAddress("http://localhost:65535/"), "http://localhost:65535/");
});

test("AC9 the first match in a line wins", () => {
  assert.equal(findLocalAddress("http://evil.test:1/ http://localhost:2/ http://localhost:3/"), "http://localhost:2/");
});

test("AC3 pushing 100,000 lines in 1,000-line chunks is fast and keeps only the last 200", async () => {
  const b = createOutputBuffer({ maxLines: 200, maxLineChars: 2000 });
  const t0 = performance.now();
  for (let i = 0; i < 100; i++) {
    let chunk = "";
    for (let k = 1; k <= 1000; k++) chunk += `line ${i * 1000 + k}\n`;
    b.push("out", Buffer.from(chunk));
  }
  const ms = performance.now() - t0;
  assert.ok(ms < 3000, `took ${Math.round(ms)} ms`);
  assert.equal(b.lines().length, 200);
  assert.equal(b.lines().at(-1)?.text, "line 100000");
  assert.equal(b.dropped(), 99_800);
});
