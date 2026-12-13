// #47: pure rules of the Run link: scheme check, shortening, status sentences.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { LinkCheck } from "../../src/shared/api.ts";
import { linkStatusText, shortAddress, webAddress } from "../../src/shared/run-rules.ts";

test("AC3 webAddress accepts http and https in any letter case and returns the normalised href", () => {
  assert.equal(webAddress("https://example.github.io/cozy/"), "https://example.github.io/cozy/");
  assert.equal(webAddress("HTTP://Example.com"), "http://example.com/");
  assert.equal(webAddress("HtTpS://example.com/a?b=1#c"), "https://example.com/a?b=1#c");
});

test("AC3 webAddress refuses every other scheme, empty text and non-strings", () => {
  for (const v of [
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    " javascript:alert(1)",
    "file:///c:/x",
    "data:text/html,x",
    "ftp://example.com/",
    "vbscript:x",
    "//example.com",
    "example.com",
    "",
    "   ",
    "http://",
  ]) {
    assert.equal(webAddress(v), null, JSON.stringify(v));
  }
  for (const v of [undefined, null, 5, {}, [], true]) assert.equal(webAddress(v), null);
});

test("AC5 shortAddress keeps up to 120 characters and shortens longer text with an ellipsis", () => {
  assert.equal(shortAddress("abc"), "abc");
  assert.equal(shortAddress("x".repeat(120)), "x".repeat(120));
  const cut = shortAddress("x".repeat(2000));
  assert.equal(cut.length, 120);
  assert.equal(cut, `${"x".repeat(119)}…`);
  assert.equal(shortAddress("abcdef", 4), "abc…");
  assert.equal(shortAddress(""), "");
});

const failed = (reason: string, status: number | null = null) => ({ state: "failed", reason, status }) as LinkCheck;
const NOTE = " It may still work in your browser.";

test("AC6 linkStatusText answers 'Link answers' for a working link", () => {
  assert.equal(linkStatusText({ state: "answers" }), "Link answers");
});

test("AC6/AC7 linkStatusText builds the plain sentence per reason", () => {
  const table: [LinkCheck, string][] = [
    [failed("timeout"), "timed out"],
    [failed("host-not-found"), "address not found"],
    [failed("refused"), "connection refused"],
    [failed("certificate"), "certificate problem"],
    [failed("network"), "network error"],
    [failed("http-error", 404), "page not found, 404"],
    [failed("http-error", 410), "page not found, 404"],
    [failed("http-error", 500), "server error 500"],
    [failed("http-error", 503), "server error 500"],
    [failed("http-error", 403), "error 403"],
    [failed("redirect-scheme"), "it redirects to an address that is not a web page"],
    [failed("redirect-loop"), "it redirects in a loop"],
    [failed("too-many-redirects"), "more than 3 redirects"],
    [failed("redirect-local"), "it redirects to an address on this PC or the local network"],
    [failed("bad-redirect"), "invalid redirect"],
  ];
  for (const [check] of table) {
    const text = linkStatusText(check);
    assert.ok(text.startsWith("The link did not answer ("), text);
    assert.ok(text.endsWith(NOTE), text);
  }
  assert.equal(linkStatusText(failed("timeout")), `The link did not answer (timed out).${NOTE}`);
  assert.equal(linkStatusText(failed("host-not-found")), `The link did not answer (address not found).${NOTE}`);
  assert.equal(linkStatusText(failed("http-error", 404)), `The link did not answer (page not found, 404).${NOTE}`);
  assert.equal(linkStatusText(failed("http-error", 410)), `The link did not answer (page not found, 404).${NOTE}`);
  assert.equal(linkStatusText(failed("http-error", 500)), `The link did not answer (server error 500).${NOTE}`);
  assert.equal(linkStatusText(failed("http-error", 503)), `The link did not answer (server error 503).${NOTE}`);
  assert.equal(linkStatusText(failed("http-error", 403)), `The link did not answer (error 403).${NOTE}`);
  assert.equal(
    linkStatusText(failed("redirect-local")),
    `The link did not answer (it redirects to an address on this PC or the local network).${NOTE}`,
  );
});

test("AC8 linkStatusText gives offline its own sentence", () => {
  assert.equal(
    linkStatusText(failed("offline")),
    "The link did not answer because this PC has no network connection. It may still work later.",
  );
});
