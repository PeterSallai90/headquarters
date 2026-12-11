// AC9 (404, path traversal, no stack traces) and AC10 (assertBuilt). Run: node --test tests/server/static.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import type http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { createApp } from "../../src/server/app.ts";
import { StartupError } from "../../src/server/errors.ts";
import { listen } from "../../src/server/listen.ts";
import { assertBuilt, productionUi } from "../../src/server/static.ts";
import { noGh } from "../helpers/gh.ts";
import { rawGet } from "../helpers/net.ts";
import { stubRegistry } from "../helpers/registry.ts";

const SENTINEL = "TOP-SECRET-SENTINEL-TEXT";
let tmp = "";
let server: http.Server;
let port = 0;

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hq-static-"));
  const ui = path.join(tmp, "ui");
  fs.mkdirSync(path.join(ui, "assets"), { recursive: true });
  fs.writeFileSync(path.join(ui, "index.html"), "<title>Headquarters</title>");
  fs.writeFileSync(path.join(ui, "assets", "a.js"), "console.log(1);");
  fs.writeFileSync(path.join(tmp, "secret.txt"), SENTINEL);
  const app = createApp({ port: () => port, ui: productionUi(ui), registry: stubRegistry(), gh: noGh });
  app.get("/boom", () => {
    throw new Error("secret detail at C:\\some\\path\\file.ts");
  });
  const l = await listen(app, 0);
  server = l.server;
  port = l.port;
});
after(async () => {
  await new Promise((r) => server.close(r));
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("AC9 / serves index.html and /assets/a.js is served", async () => {
  const home = await rawGet(port, "/");
  assert.equal(home.status, 200);
  assert.match(home.body, /Headquarters/);
  assert.equal((await rawGet(port, "/assets/a.js")).status, 200);
});

for (const p of [
  "/../secret.txt",
  "/%2e%2e/secret.txt",
  "/..%2fsecret.txt",
  "/%2e%2e%2fsecret.txt",
  "/..%5csecret.txt",
  "/assets/..%2f..%2fsecret.txt",
  "//secret.txt",
  "/%00",
]) {
  test(`AC9 path traversal ${p} gives 404 and never the secret`, async () => {
    const res = await rawGet(port, p);
    assert.equal(res.status, 404);
    assert.ok(!res.body.includes(SENTINEL));
  });
}

test("AC9 unknown path gives a plain 404 'Not found' without paths or stack", async () => {
  const res = await rawGet(port, "/nope");
  assert.equal(res.status, 404);
  assert.match(res.headers["content-type"] ?? "", /^text\/plain/);
  assert.equal(res.body, "Not found");
});

test("AC9 an unhandled error gives 500 'Internal error' with no stack or path", async () => {
  const res = await rawGet(port, "/boom");
  assert.equal(res.status, 500);
  assert.equal(res.body, "Internal error");
  assert.doesNotMatch(res.body, /\bat \S|[\\/]/);
});

test("AC10 assertBuilt throws a one-line StartupError naming npm run build", () => {
  assert.throws(
    () => assertBuilt(path.join(tmp, "missing")),
    (e: unknown) => e instanceof StartupError && e.message.includes("npm run build") && !e.message.includes("\n"),
  );
});

test("AC10 assertBuilt passes when index.html exists", () => {
  assert.doesNotThrow(() => assertBuilt(path.join(tmp, "ui")));
});

// #37: page paths are served with index.html, everything else stays 404.
test("#37 /projects/<id> serves index.html as text/html with the security headers", async () => {
  for (const p of ["/projects/example-story", "/projects/no-such"]) {
    const res = await rawGet(port, p);
    assert.equal(res.status, 200, p);
    assert.match(res.headers["content-type"] ?? "", /^text\/html/);
    assert.match(res.body, /Headquarters/);
    assert.ok(res.headers["x-content-type-options"]);
  }
});

for (const p of ["/projects", "/projects/", "/projects/a/b", "/projects/a.b", "/projects/a%2Fb"]) {
  test(`#37 ${p} is not a page and gives the shared 404`, async () => {
    const res = await rawGet(port, p);
    assert.equal(res.status, 404);
    assert.equal(res.body, "Not found");
  });
}
