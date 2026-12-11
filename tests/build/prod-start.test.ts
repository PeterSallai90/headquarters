// AC5: build output and production start. Needs `npm run build` first (npm run test:build).
// Run: node --test tests/build/prod-start.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { cleanEnv, getFreePort, rawGet, root, startNode, stopChild, waitForLine } from "../helpers/net.ts";

test("AC5 build produced dist/ui/index.html and dist/server/main.js", () => {
  assert.ok(fs.existsSync(path.join(root, "dist", "ui", "index.html")), "run npm run build first");
  assert.ok(fs.existsSync(path.join(root, "dist", "server", "main.js")), "run npm run build first");
});

test("AC5 production start serves the built home page with 200", async () => {
  const port = await getFreePort();
  const child = startNode(["dist/server/main.js"], cleanEnv({ HQ_PORT: String(port) }));
  try {
    await waitForLine(child, /running at http:\/\/127\.0\.0\.1:\d+/);
    const res = await rawGet(port, "/");
    assert.equal(res.status, 200);
    assert.match(res.body, /Headquarters/);
    assert.equal((await rawGet(port, "/nope")).status, 404);
  } finally {
    await stopChild(child);
  }
});

test("#37 production start serves the page for /projects/<id>", async () => {
  const port = await getFreePort();
  const child = startNode(["dist/server/main.js"], cleanEnv({ HQ_PORT: String(port) }));
  try {
    await waitForLine(child, /running at http:\/\/127\.0\.0\.1:\d+/);
    const res = await rawGet(port, "/projects/x");
    assert.equal(res.status, 200);
    assert.match(res.body, /Headquarters/);
    assert.equal((await rawGet(port, "/projects")).status, 404);
  } finally {
    await stopChild(child);
  }
});
