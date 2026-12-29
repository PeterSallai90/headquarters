// AC5: build output and production start. Needs `npm run build` first (npm run test:build).
// Run: node --test tests/build/prod-start.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { cleanEnv, getFreePort, rawGet, root, startNode, stopChild, waitForLine } from "../helpers/net.ts";

test("AC5 build produced dist/ui/index.html and dist/src/server/main.js", () => {
  assert.ok(fs.existsSync(path.join(root, "dist", "ui", "index.html")), "run npm run build first");
  assert.ok(fs.existsSync(path.join(root, "dist", "src", "server", "main.js")), "run npm run build first");
});

test("AC5 production start serves the built home page with 200", async () => {
  const port = await getFreePort();
  const child = startNode(["dist/src/server/main.js"], cleanEnv({ HQ_PORT: String(port) }));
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
  const child = startNode(["dist/src/server/main.js"], cleanEnv({ HQ_PORT: String(port) }));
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

test("#38 production start sends the Content-Security-Policy on / and /projects/x", async () => {
  const port = await getFreePort();
  const child = startNode(["dist/src/server/main.js"], cleanEnv({ HQ_PORT: String(port) }));
  try {
    await waitForLine(child, /running at http:\/\/127\.0\.0\.1:\d+/);
    for (const p of ["/", "/projects/x"]) {
      const csp = String((await rawGet(port, p)).headers["content-security-policy"] ?? "");
      assert.match(csp, /script-src 'self'/, p);
      assert.match(csp, /frame-ancestors 'none'/, p);
      assert.doesNotMatch(csp, /unsafe/, p);
    }
  } finally {
    await stopChild(child);
  }
});

test("#38 built index.html has no inline script or style and only root-relative URLs", () => {
  const html = fs.readFileSync(path.join(root, "dist", "ui", "index.html"), "utf8");
  for (const m of html.matchAll(/<script\b([^>]*)>/gi)) assert.match(m[1] ?? "", /\bsrc=/, "inline <script>");
  assert.doesNotMatch(html, /<style\b/i);
  assert.doesNotMatch(html, /\sstyle\s*=/i);
  for (const m of html.matchAll(/\b(?:src|href)="([^"]*)"/gi)) assert.match(m[1] ?? "", /^\/(?!\/)/, `URL ${m[1]}`);
});

test("#121 the build has the channel store module and npm start runs the new start file", () => {
  assert.ok(fs.existsSync(path.join(root, "dist", "tools", "channel", "store.js")), "run npm run build first");
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  assert.equal(pkg.scripts.start, "node dist/src/server/main.js");
});

test("#121 AC9 the built server shows a temporary channel store without a relay", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hq-prod-messages-"));
  const store = path.join(dir, "store.jsonl");
  const line = { type: "message", v: 2, id: "p1", session: "prod", text: "built", created: new Date().toISOString() };
  fs.writeFileSync(store, `${JSON.stringify(line)}\n`);
  const port = await getFreePort();
  const child = startNode(["dist/src/server/main.js"], cleanEnv({ HQ_PORT: String(port), HQ_CHANNEL_STORE: store }));
  try {
    await waitForLine(child, /running at http:\/\/127\.0\.0\.1:\d+/);
    const res = await rawGet(port, "/api/messages");
    assert.equal(res.status, 200);
    assert.equal(JSON.parse(res.body).threads[0]?.preview, "built");
    assert.equal((await rawGet(port, "/messages")).status, 200);
    // the project folder is found from dist/src/server too
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    assert.equal(JSON.parse((await rawGet(port, "/api/version")).body).version, pkg.version);
  } finally {
    await stopChild(child);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
