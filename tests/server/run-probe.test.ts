// #48 AC9 / ADR 0012 rule 11: the local-address probe. Run: node --test tests/server/run-probe.test.ts
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import { probeLocal } from "../../src/server/run/probe.ts";

const hits: string[] = [];
const server = http.createServer((req, res) => {
  hits.push(`${req.method} ${req.url}`);
  if (req.url === "/redirect") {
    res.writeHead(302, { Location: "http://example.invalid/" });
    res.end();
  } else if (req.url === "/error") {
    res.writeHead(500);
    res.end("boom");
  } else {
    res.end("ok");
  }
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const port = (server.address() as AddressInfo).port;
after(() => {
  server.close();
  server.closeAllConnections();
});

test("AC9 any HTTP answer counts: 200, a redirect (not followed) and a 500", async () => {
  assert.equal(await probeLocal(`http://127.0.0.1:${port}/`), true);
  assert.equal(await probeLocal(`http://127.0.0.1:${port}/redirect`), true);
  assert.equal(await probeLocal(`http://127.0.0.1:${port}/error`), true);
  assert.ok(!hits.some((h) => h.includes("invalid")));
});

test("AC9 a closed port gives false and never throws", async () => {
  const s = http.createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const closed = (s.address() as AddressInfo).port;
  await new Promise((r) => s.close(r));
  assert.equal(await probeLocal(`http://127.0.0.1:${closed}/`), false);
});

test("AC9 a non-loopback or non-http address is never requested and gives false", async () => {
  for (const u of [
    "http://example.com:80/",
    "https://localhost:1/",
    "http://0.0.0.0:1/",
    "javascript:alert(1)",
    "",
    "http://localhost.evil.test:1/",
  ]) {
    assert.equal(await probeLocal(u), false, u);
  }
});
