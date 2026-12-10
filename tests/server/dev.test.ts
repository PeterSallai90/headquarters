// AC4: in-process dev start (Vite in middleware mode behind Hono). Run: node --test tests/server/dev.test.ts
import assert from "node:assert/strict";
import type { MiddlewareHandler } from "hono";
import { after, before, test } from "node:test";
import { createApp } from "../../src/server/app.ts";
import { createDevUi } from "../../src/server/dev.ts";
import { listen } from "../../src/server/listen.ts";
import { rawGet } from "../helpers/net.ts";

let port = 0;
let closeAll: () => Promise<void> = async () => {};

before(async () => {
  // The app needs the ui handler and Vite needs the listening server: bind the handler late.
  let ui: MiddlewareHandler = async (_c, next) => next();
  const app = createApp({ port: () => port, ui: (c, next) => ui(c, next) });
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
