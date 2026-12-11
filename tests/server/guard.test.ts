// AC8: Host and Origin checks. Run: node --test tests/server/guard.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { createApp } from "../../src/server/app.ts";
import { isAllowedRequest } from "../../src/server/guard.ts";
import { noGh } from "../helpers/gh.ts";
import { stubRegistry } from "../helpers/registry.ts";

const P = 5190;
const app = createApp({
  port: () => P,
  ui: async (c) => c.html("<h1>Headquarters</h1>"),
  registry: stubRegistry(),
  gh: noGh,
});

const table: [string, string | undefined, string | undefined, boolean][] = [
  ["allowed 127.0.0.1 host", `127.0.0.1:${P}`, undefined, true],
  ["allowed localhost host", `localhost:${P}`, undefined, true],
  ["host is case-insensitive", `LOCALHOST:${P}`, undefined, true],
  ["foreign host (DNS rebinding)", `evil.example:${P}`, undefined, false],
  ["foreign host without port", "evil.example", undefined, false],
  ["other port", "127.0.0.1:9999", undefined, false],
  ["no port", "127.0.0.1", undefined, false],
  ["trailing dot", `localhost.:${P}`, undefined, false],
  ["IPv6 literal", `[::1]:${P}`, undefined, false],
  ["missing host", undefined, undefined, false],
  ["same origin", `127.0.0.1:${P}`, `http://127.0.0.1:${P}`, true],
  ["same origin on localhost", `localhost:${P}`, `http://localhost:${P}`, true],
  ["foreign origin", `127.0.0.1:${P}`, "http://evil.example", false],
  ["foreign origin with port", `127.0.0.1:${P}`, `http://evil.example:${P}`, false],
  ["origin null", `127.0.0.1:${P}`, "null", false],
  ["cross-name origin (localhost vs 127.0.0.1)", `127.0.0.1:${P}`, `http://localhost:${P}`, false],
  ["https origin", `127.0.0.1:${P}`, `https://127.0.0.1:${P}`, false],
];

for (const [name, host, origin, want] of table) {
  test(`AC8 isAllowedRequest: ${name}`, () => {
    assert.equal(isAllowedRequest(host, origin, P), want);
  });
}

function headers(host: string | undefined, origin?: string): Record<string, string> {
  const h: Record<string, string> = {};
  if (host !== undefined) h.host = host;
  if (origin !== undefined) h.origin = origin;
  return h;
}

test("AC8 allowed host 127.0.0.1 gets 200 and security headers", async () => {
  const res = await app.request("/", { headers: headers(`127.0.0.1:${P}`) });
  assert.equal(res.status, 200);
  assert.ok(res.headers.get("x-frame-options"));
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
});

test("AC8 allowed host localhost gets 200", async () => {
  assert.equal((await app.request("/", { headers: headers(`localhost:${P}`) })).status, 200);
});

test("AC8 foreign host (DNS rebinding) gets 403 with body Forbidden", async () => {
  const res = await app.request("/", { headers: headers(`evil.example:${P}`) });
  assert.equal(res.status, 403);
  assert.equal(await res.text(), "Forbidden");
  assert.match(res.headers.get("content-type") ?? "", /^text\/plain/);
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.ok(res.headers.get("x-frame-options"));
});

test("AC8 foreign origin gets 403", async () => {
  assert.equal((await app.request("/", { headers: headers(`127.0.0.1:${P}`, "http://evil.example") })).status, 403);
});

test("AC8 same origin gets 200", async () => {
  const res = await app.request("/", { headers: headers(`127.0.0.1:${P}`, `http://127.0.0.1:${P}`) });
  assert.equal(res.status, 200);
});

test("AC8 missing origin (navigation, curl) gets 200", async () => {
  assert.equal((await app.request("/", { headers: headers(`127.0.0.1:${P}`) })).status, 200);
});

test("AC8 POST with foreign origin gets 403", async () => {
  const res = await app.request("/", { method: "POST", headers: headers(`127.0.0.1:${P}`, "http://evil.example") });
  assert.equal(res.status, 403);
});

test("AC8 unknown path with foreign host gets 403, not 404 (guard runs first)", async () => {
  assert.equal((await app.request("/nope", { headers: headers("evil.example") })).status, 403);
});
