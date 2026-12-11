// AC7: bind address and port configuration. Run: node --test tests/server/listen.test.ts
import assert from "node:assert/strict";
import type http from "node:http";
import type net from "node:net";
import { after, test } from "node:test";
import { createApp } from "../../src/server/app.ts";
import { DEFAULT_PORT, HOST, readPort } from "../../src/server/config.ts";
import { StartupError } from "../../src/server/errors.ts";
import { listen } from "../../src/server/listen.ts";
import { noGh } from "../helpers/gh.ts";
import { stubRegistry } from "../helpers/registry.ts";

const servers: http.Server[] = [];
after(async () => {
  await Promise.all(servers.map((s) => new Promise((r) => s.close(r))));
});

test("AC7 HOST is the constant 127.0.0.1", () => {
  assert.equal(HOST, "127.0.0.1");
});

test("AC7 the server listens on 127.0.0.1 only", async () => {
  const app = createApp({ port: () => 0, ui: async (c) => c.text("x"), registry: stubRegistry(), gh: noGh });
  const { server, port } = await listen(app, 0);
  servers.push(server);
  const addr = server.address() as net.AddressInfo;
  assert.equal(addr.address, "127.0.0.1");
  assert.equal(addr.family, "IPv4");
  assert.equal(addr.port, port);
});

test("AC7 a HOST environment variable does not change the bind address", async () => {
  const old = process.env.HOST;
  process.env.HOST = "0.0.0.0";
  try {
    const { server } = await listen(
      createApp({ port: () => 0, ui: async (c) => c.text("x"), registry: stubRegistry(), gh: noGh }),
      0,
    );
    servers.push(server);
    assert.equal((server.address() as net.AddressInfo).address, "127.0.0.1");
  } finally {
    if (old === undefined) delete process.env.HOST;
    else process.env.HOST = old;
  }
});

test("AC7 readPort uses the default, accepts a valid value", () => {
  assert.equal(typeof DEFAULT_PORT, "number");
  assert.equal(readPort({}), DEFAULT_PORT);
  assert.equal(readPort({ HQ_PORT: "5199" }), 5199);
  assert.equal(readPort({ HQ_PORT: "65535" }), 65535);
});

test("AC7 readPort rejects bad values with a StartupError", () => {
  for (const v of ["abc", "0", "70000", "80.5", "", "-1", "1e3"]) {
    assert.throws(() => readPort({ HQ_PORT: v }), StartupError, `HQ_PORT=${JSON.stringify(v)}`);
  }
});

test("AC7 a port already in use gives a one-line StartupError", async () => {
  const first = await listen(
    createApp({ port: () => 0, ui: async (c) => c.text("x"), registry: stubRegistry(), gh: noGh }),
    0,
  );
  servers.push(first.server);
  await assert.rejects(
    listen(
      createApp({ port: () => first.port, ui: async (c) => c.text("x"), registry: stubRegistry(), gh: noGh }),
      first.port,
    ),
    (e: unknown) => e instanceof StartupError && /in use/.test(e.message) && !e.message.includes("\n"),
  );
});
