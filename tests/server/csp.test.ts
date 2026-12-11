// #38 AC8: production Content-Security-Policy. Run: node --test tests/server/csp.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { createApp } from "../../src/server/app.ts";
import { PRODUCTION_CSP } from "../../src/server/csp.ts";
import { noGh } from "../helpers/gh.ts";
import { stubRegistry } from "../helpers/registry.ts";

const P = 5193;
const H = { Host: `127.0.0.1:${P}` };
const make = (csp?: boolean) =>
  createApp({
    port: () => P,
    ui: async (c) => c.html("<h1>x</h1>"),
    registry: stubRegistry(),
    gh: noGh,
    ...(csp === undefined ? {} : { csp }),
  });

const DIRECTIVES = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self'",
  "font-src 'self'",
  "connect-src 'self'",
  "manifest-src 'self'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "object-src 'none'",
];

test("AC8 the policy has the ADR 0005 directives and no unsafe source", () => {
  const text = typeof PRODUCTION_CSP === "string" ? PRODUCTION_CSP : JSON.stringify(PRODUCTION_CSP);
  assert.ok(!text.includes("unsafe"));
  const res = Promise.resolve(make(true).request("/", { headers: H }));
  return res.then((r) => {
    const header = r.headers.get("content-security-policy") ?? "";
    for (const d of DIRECTIVES) assert.ok(header.includes(d), `missing ${d}`);
  });
});

test("AC8 with csp the header is on /, /api/projects, a 404 and a 403", async () => {
  const app = make(true);
  const values = new Set<string | null>();
  for (const p of ["/", "/api/projects", "/api/nope"]) {
    const r = await app.request(p, { headers: H });
    values.add(r.headers.get("content-security-policy"));
  }
  const blocked = await app.request("/", { headers: { Host: "evil.example" } });
  assert.equal(blocked.status, 403);
  values.add(blocked.headers.get("content-security-policy"));
  assert.equal(values.size, 1);
  assert.ok([...values][0]);
});

test("AC8 without csp (development) there is no Content-Security-Policy header", async () => {
  for (const app of [make(), make(false)]) {
    const r = await app.request("/", { headers: H });
    assert.equal(r.headers.get("content-security-policy"), null);
  }
});
