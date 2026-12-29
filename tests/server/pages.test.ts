// #69: every screen of the page is reachable by direct URL. Run: node --test tests/server/pages.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import type http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { createApp } from "../../src/server/app.ts";
import { listen } from "../../src/server/listen.ts";
import { isPagePath } from "../../src/server/pages.ts";
import { productionUi } from "../../src/server/static.ts";
import { noGh } from "../helpers/gh.ts";
import { rawGet } from "../helpers/net.ts";
import { stubRegistry } from "../helpers/registry.ts";

const YES = [
  "/",
  "/decisions",
  "/settings",
  "/messages",
  "/messages/0123456789abcdef0123456789abcdef",
  "/messages/A_b-1",
  `/messages/${"x".repeat(100)}`,
  "/projects/example-story",
  "/projects/a/pulls/1",
  "/projects/A_b-1/pulls/42",
  "/projects/a/pulls/123456789",
  `/projects/${"x".repeat(100)}/pulls/7`,
];
const NO = [
  "/decisions/",
  "/settings/",
  "/settings/x",
  "/messages/",
  "/messages/a/b",
  "/messages/a.b",
  "/messages/a%20b",
  `/messages/${"x".repeat(101)}`,
  "/decisions/x",
  "/projects/a/pulls",
  "/projects/a/pulls/",
  "/projects/a/pulls/0",
  "/projects/a/pulls/01",
  "/projects/a/pulls/abc",
  "/projects/a/pulls/-1",
  "/projects/a/pulls/1.5",
  "/projects/a/pulls/1234567890",
  "/projects/a/pulls/1/x",
  "/projects/a/pulls/1/",
  "/projects/a.b/pulls/1",
  "/projects/a%20b/pulls/1",
  "/projects//pulls/1",
  `/projects/${"x".repeat(101)}/pulls/1`,
];

test("#69 isPagePath accepts /decisions and pull request pages", () => {
  for (const p of YES) assert.equal(isPagePath(p), true, p);
});

test("#69 isPagePath still rejects everything else", () => {
  for (const p of NO) assert.equal(isPagePath(p), false, p);
  for (const p of ["/projects", "/projects/", "/projects/a/b", "/index.html", "/api/decisions", ""])
    assert.equal(isPagePath(p), false, p);
});

let tmp = "";
let server: http.Server;
let port = 0;
before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hq-pages-"));
  const ui = path.join(tmp, "ui");
  fs.mkdirSync(ui, { recursive: true });
  fs.writeFileSync(path.join(ui, "index.html"), "<title>Headquarters</title>");
  const app = createApp({ port: () => port, ui: productionUi(ui), registry: stubRegistry(), gh: noGh });
  const l = await listen(app, 0);
  server = l.server;
  port = l.port;
});
after(async () => {
  await new Promise((r) => server.close(r));
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("#69 GET of every page path returns index.html", async () => {
  for (const p of YES) {
    const res = await rawGet(port, p);
    assert.equal(res.status, 200, p);
    assert.match(res.body, /Headquarters/, p);
  }
});

test("#69 GET of non-page paths returns 404", async () => {
  for (const p of NO) assert.equal((await rawGet(port, p)).status, 404, p);
});
