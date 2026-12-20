// #98 AC8: the version read from package.json at start and served to the footer.
// Run: node --test tests/server/version-api.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createApp } from "../../src/server/app.ts";
import { readVersion } from "../../src/server/version.ts";
import { noGh } from "../helpers/gh.ts";
import { stubRegistry } from "../helpers/registry.ts";

const P = 5198;
const own = (
  JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, "..", "..", "package.json"), "utf8")) as {
    version: string;
  }
).version; // rises with every pull request (#104)
const H = { Host: `127.0.0.1:${P}` };
const dirWith = (pkg: string | null): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "hq-ver-"));
  if (pkg !== null) fs.writeFileSync(path.join(d, "package.json"), pkg);
  return d;
};
const app = (version?: string) =>
  createApp({
    port: () => P,
    ui: async (c) => c.html("x"),
    registry: stubRegistry(),
    gh: noGh,
    ...(version === undefined ? {} : { version }),
  });

test("AC8 readVersion returns the version of a valid package.json", () => {
  assert.equal(readVersion(dirWith('{"name":"x","version":"0.1.0"}')), "0.1.0");
});

test("AC8 readVersion returns 'unknown' for missing, broken, invalid or odd files, never throws", () => {
  for (const pkg of [
    null,
    "",
    "not json",
    "{}",
    '{"version":"1.2"}',
    '{"version":"1.2.3-beta"}',
    '{"version":5}',
    "[]",
    "null",
  ])
    assert.equal(readVersion(dirWith(pkg)), "unknown", String(pkg));
  assert.equal(readVersion(path.join(os.tmpdir(), "hq-no-such-folder-98")), "unknown");
});

test("AC8 the repository's own package.json is read", () => {
  assert.equal(readVersion(path.resolve(import.meta.dirname, "..", "..")), own);
});

test("AC8 GET /api/version answers { version } and nothing else", async () => {
  const r = await app("0.1.0").request("/api/version", { headers: H });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { version: "0.1.0" });
});

test("AC8 GET /api/version without a given version reads package.json", async () => {
  const r = await app().request("/api/version", { headers: H });
  assert.deepEqual(await r.json(), { version: own });
});

test("AC8 GET /api/version rejects a foreign Host like the other routes", async () => {
  const r = await app("0.1.0").request("/api/version", { headers: { Host: "evil.example" } });
  assert.equal(r.status, 403);
});
