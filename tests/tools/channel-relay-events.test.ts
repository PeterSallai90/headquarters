// #112: tools/channel/relay-events.ts and tools/channel/store.ts, pure functions. No server, no real store.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import path from "node:path";
import { describe, test } from "node:test";
import { pathToFileURL } from "node:url";

const DIR = path.resolve(import.meta.dirname, "..", "..", "tools", "channel");
// biome-ignore lint/suspicious/noExplicitAny: modules are created by the developer
const events: any = await import(pathToFileURL(path.join(DIR, "relay-events.ts")).href);
// biome-ignore lint/suspicious/noExplicitAny: modules are created by the developer
const store: any = await import(pathToFileURL(path.join(DIR, "store.ts")).href);

const ev = (id: string, type = "message") => `${JSON.stringify({ type, id, text: id, at: "2026-01-01T00:00:00Z" })}\n`;
const hash = (line: string) => crypto.createHash("sha256").update(line).digest("hex").slice(0, 16);

describe("store.ts completeLines", () => {
  test("ignores an unterminated last line and reports a byte offset", () => {
    const buf = Buffer.from("é\nab\npartial", "utf8");
    const r = store.completeLines(buf);
    assert.deepEqual(r.lines, ["é", "ab"]);
    assert.equal(r.end, Buffer.byteLength("é\nab\n"));
    assert.equal(r.lastLine, "ab");
  });
  test("empty buffer", () => {
    const r = store.completeLines(Buffer.alloc(0));
    assert.deepEqual(r.lines, []);
    assert.equal(r.end, 0);
  });
});

describe("relay-events cursor", () => {
  test("cursor round trip and format", () => {
    const line = JSON.stringify({ type: "message", id: "a" });
    const c = events.makeCursor(123, line);
    assert.match(c, /^v1\.123\.[0-9a-f]{16}$/);
    assert.equal(c, `v1.123.${hash(line)}`);
    assert.equal(events.makeCursor(0, ""), "v1.0.");
    const p = events.parseCursor(c);
    assert.ok(p);
    assert.equal(p.end, 123);
  });
  test("malformed cursors are rejected", () => {
    for (const bad of ["", "v2.1.abcd", "v1.-1.", "v1.01.", "v1.1.XYZ", "garbage", "v1.1.0123456789abcdeg"]) {
      const r = (() => {
        try {
          return events.parseCursor(bad);
        } catch {
          return null;
        }
      })();
      assert.ok(r === null || r === undefined, bad);
    }
  });
});

describe("relay-events changesSince", () => {
  test("fast path returns the ids after the cursor, once each, in order", () => {
    const l1 = ev("a");
    const l2 = ev("b");
    const c = events.makeCursor(Buffer.byteLength(l1 + l2), l2.trimEnd());
    const buf = Buffer.from(l1 + l2 + ev("a", "answer") + ev("c") + ev("a", "seen"));
    const r = events.changesSince(buf, c);
    assert.deepEqual(r.ids, ["a", "c"]);
    assert.equal(r.reset, false);
    assert.match(r.cursor, /^v1\.\d+\.[0-9a-f]{16}$/);
  });
  test("no new lines: empty ids and the same cursor", () => {
    const l1 = ev("a");
    const c = events.makeCursor(Buffer.byteLength(l1), l1.trimEnd());
    const r = events.changesSince(Buffer.from(l1), c);
    assert.deepEqual(r.ids, []);
    assert.equal(r.cursor, c);
    assert.equal(r.reset, false);
  });
  test("a partial last line is ignored", () => {
    const l1 = ev("a");
    const buf = Buffer.from(`${l1}{"type":"message","id":"b"`);
    const c = events.makeCursor(Buffer.byteLength(l1), l1.trimEnd());
    const r = events.changesSince(buf, c);
    assert.deepEqual(r.ids, []);
    assert.equal(r.reset, false);
  });
  test("rewrite fallback: the line is found again at another offset", () => {
    const l1 = ev("a");
    const l2 = ev("b");
    const c = events.makeCursor(Buffer.byteLength(l1 + l2), l2.trimEnd());
    const r = events.changesSince(Buffer.from(l2 + ev("c")), c);
    assert.deepEqual(r.ids, ["c"]);
    assert.equal(r.reset, false);
  });
  test("reset when the line is gone or the file is empty", () => {
    const l1 = ev("a");
    const c = events.makeCursor(Buffer.byteLength(l1), l1.trimEnd());
    const r = events.changesSince(Buffer.from(ev("x") + ev("y")), c);
    assert.equal(r.reset, true);
    assert.deepEqual(r.ids, []);
    assert.equal(events.changesSince(Buffer.alloc(0), c).reset, true);
  });
  test("an empty store cursor sees the first line", () => {
    const r = events.changesSince(Buffer.from(ev("a")), "v1.0.");
    assert.deepEqual(r.ids, ["a"]);
    assert.equal(r.reset, false);
  });
});
