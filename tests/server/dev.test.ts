// AC4: in-process dev start (Vite in middleware mode behind Hono). Run: node --test tests/server/dev.test.ts
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { MiddlewareHandler } from "hono";
import { createApp } from "../../src/server/app.ts";
import { createDevUi } from "../../src/server/dev.ts";
import { listen } from "../../src/server/listen.ts";
import { noGh } from "../helpers/gh.ts";
import { cleanEnv, getFreePort, rawGet, startNode, stopChild, waitForLine } from "../helpers/net.ts";
import { stubRegistry } from "../helpers/registry.ts";

let port = 0;
let closeAll: () => Promise<void> = async () => {};

before(async () => {
  // The app needs the ui handler and Vite needs the listening server: bind the handler late.
  let ui: MiddlewareHandler = async (_c, next) => next();
  const app = createApp({ port: () => port, ui: (c, next) => ui(c, next), registry: stubRegistry(), gh: noGh });
  const listening = await listen(app, 0);
  port = listening.port;
  const dev = await createDevUi(listening.server);
  ui = dev.handler;
  closeAll = async () => {
    await dev.close();
    await new Promise((r) => listening.server.close(r));
  };
});
after(async () => closeAll());

test("AC4 GET / returns 200 with Headquarters and the Vite client", async () => {
  const res = await rawGet(port, "/");
  assert.equal(res.status, 200);
  assert.match(res.body, /Headquarters/);
  assert.match(res.body, /\/@vite\/client/);
});

test("AC4/AC9 an unknown path in dev still reaches the 404 handler", async () => {
  const res = await rawGet(port, "/definitely-not-here");
  assert.equal(res.status, 404);
  assert.equal(res.body, "Not found");
});

test("AC8 dev server rejects a foreign Host with 403", async () => {
  const res = await rawGet(port, "/", { host: "evil.example" });
  assert.equal(res.status, 403);
});

test("dev assets keep a JavaScript content-type and the security headers, and the log stays clean", async () => {
  const port = await getFreePort();
  const child = startNode(["src/server/main.ts", "--dev"], cleanEnv({ HQ_PORT: String(port) }));
  let log = "";
  child.stdout?.on("data", (d) => {
    log += String(d);
  });
  child.stderr?.on("data", (d) => {
    log += String(d);
  });
  try {
    await waitForLine(child, /running at/);
    for (const path of ["/", "/@vite/client", "/main.tsx"]) {
      const res = await fetch(`http://127.0.0.1:${port}${path}`);
      await res.text();
      assert.equal(res.status, 200, path);
      assert.ok(res.headers.get("x-content-type-options"), `${path} security header`);
      if (path !== "/") assert.match(res.headers.get("content-type") ?? "", /javascript/, path);
    }
    await new Promise((r) => setTimeout(r, 300));
  } finally {
    await stopChild(child);
  }
  assert.doesNotMatch(log, /ERR_HTTP_HEADERS_SENT|Error/);
});

test("#37 /projects/<id> in dev serves the page and its script path is root-relative", async () => {
  for (const p of ["/projects/example-story", "/projects/no-such"]) {
    const res = await rawGet(port, p);
    assert.equal(res.status, 200, p);
    assert.match(res.body, /\/@vite\/client/);
    assert.ok(!res.body.includes('src="./'), "script src must not be relative");
  }
  for (const p of ["/projects", "/projects/a/b", "/projects/a.b"]) assert.equal((await rawGet(port, p)).status, 404, p);
});
