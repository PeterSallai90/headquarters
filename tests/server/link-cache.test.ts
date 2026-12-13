// #47: rate limit of the link check with a fake clock. Run: node --test tests/server/link-cache.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { createLinkChecker } from "../../src/server/run/link-cache.ts";
import type { LinkCheck } from "../../src/shared/api.ts";

function setup(result: LinkCheck | (() => LinkCheck) = { state: "answers" }) {
  let t = 1_000_000;
  const calls: string[] = [];
  const lines: string[] = [];
  let release: (() => void) | null = null;
  const check = async (url: string) => {
    calls.push(url);
    if (release === null && hold) await new Promise<void>((r) => (release = r));
    return typeof result === "function" ? result() : result;
  };
  let hold = false;
  const checker = createLinkChecker({ check, now: () => t, log: (l: string) => lines.push(l) });
  return {
    checker,
    calls,
    lines,
    advance: (ms: number) => {
      t += ms;
    },
    holdNext: () => {
      hold = true;
    },
    release: () => {
      hold = false;
      release?.();
    },
  };
}
const FAIL: LinkCheck = { state: "failed", reason: "http-error", status: 500 };

test("AC11 two calls 29,999 ms apart make one check; at 30,000 ms a second check starts", async () => {
  const s = setup();
  await s.checker.get("p", "https://a.example/");
  s.advance(29_999);
  assert.deepEqual(await s.checker.get("p", "https://a.example/"), { state: "answers" });
  assert.equal(s.calls.length, 1);
  s.advance(1);
  await s.checker.get("p", "https://a.example/");
  assert.equal(s.calls.length, 2);
});

test("AC11 concurrent calls before the first resolves share one check", async () => {
  const s = setup();
  s.holdNext();
  const a = s.checker.get("p", "https://a.example/");
  const b = s.checker.get("p", "https://a.example/");
  await new Promise((r) => setImmediate(r));
  s.release();
  assert.deepEqual(await a, { state: "answers" });
  assert.deepEqual(await b, { state: "answers" });
  assert.equal(s.calls.length, 1);
});

test("AC11 a failure is cached like a success", async () => {
  const s = setup(FAIL);
  await s.checker.get("p", "https://a.example/");
  s.advance(10_000);
  assert.deepEqual(await s.checker.get("p", "https://a.example/"), FAIL);
  assert.equal(s.calls.length, 1);
});

test("AC11 two projects are independent, and a changed address is a new key", async () => {
  const s = setup();
  await s.checker.get("p", "https://a.example/");
  await s.checker.get("q", "https://a.example/");
  await s.checker.get("p", "https://b.example/");
  assert.equal(s.calls.length, 3);
});

test("AC12 a failed check writes one short line, once, without the address", async () => {
  const s = setup(FAIL);
  await s.checker.get("cozy-aquarium", "https://secret-host.example/path?token=abc");
  await s.checker.get("cozy-aquarium", "https://secret-host.example/path?token=abc");
  assert.deepEqual(s.lines, ["Link check failed: cozy-aquarium http-error 500"]);
  const t = setup({ state: "failed", reason: "timeout", status: null });
  await t.checker.get("cozy-aquarium", "https://secret-host.example/");
  assert.deepEqual(t.lines, ["Link check failed: cozy-aquarium timeout"]);
});

test("AC12 a success writes nothing", async () => {
  const s = setup();
  await s.checker.get("p", "https://a.example/");
  assert.deepEqual(s.lines, []);
});
