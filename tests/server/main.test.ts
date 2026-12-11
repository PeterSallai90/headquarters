// AC4 (printed line), AC7 (port in use, exit code 1), AC10 (dist/ui missing). Run: node --test tests/server/main.test.ts
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { test } from "node:test";
import { cleanEnv, getFreePort, rawGet, root, startNode, stopChild, waitForLine } from "../helpers/net.ts";

function run(args: string[], env: NodeJS.ProcessEnv) {
  const r = spawnSync(process.execPath, args, { cwd: root, env, encoding: "utf8", timeout: 30_000 });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}
const oneLine = (s: string) => s.trim().split(/\r?\n/);

test("AC7 port in use: exit code 1, one-line error, no stack trace", async () => {
  const blocker = net.createServer();
  await new Promise<void>((r) => blocker.listen(0, "127.0.0.1", r));
  const port = (blocker.address() as net.AddressInfo).port;
  try {
    const r = run(["src/server/main.ts", "--dev"], cleanEnv({ HQ_PORT: String(port) }));
    assert.equal(r.status, 1);
    assert.equal(oneLine(r.stderr).length, 1, r.stderr);
    assert.match(r.stderr, /already in use/);
    assert.doesNotMatch(r.stderr, /^\s+at /m);
  } finally {
    blocker.close();
  }
});

test("AC7 an invalid HQ_PORT exits 1 with one line", () => {
  const r = run(["src/server/main.ts", "--dev"], cleanEnv({ HQ_PORT: "abc" }));
  assert.equal(r.status, 1);
  assert.equal(oneLine(r.stderr).length, 1, r.stderr);
  assert.match(r.stderr, /HQ_PORT/);
});

test("AC10 production start without dist/ui prints 'run npm run build first' and exits 1", (t) => {
  if (fs.existsSync(path.join(root, "dist", "ui", "index.html"))) return t.skip("dist/ui exists locally");
  const r = run(["src/server/main.ts"], cleanEnv({ HQ_PORT: "0" }));
  assert.equal(r.status, 1);
  assert.equal(oneLine(r.stderr).length, 1, r.stderr);
  assert.match(r.stderr, /npm run build/);
  assert.doesNotMatch(r.stderr, /^\s+at /m);
});

test("AC4 dev start prints the address and serves the home page", async () => {
  const port = await getFreePort();
  const child = startNode(["src/server/main.ts", "--dev"], cleanEnv({ HQ_PORT: String(port) }));
  try {
    const line = await waitForLine(child, /running at/);
    assert.ok(line.includes(`http://127.0.0.1:${port}`), line);
    const res = await rawGet(port, "/");
    assert.equal(res.status, 200);
    assert.match(res.body, /Headquarters/);
  } finally {
    await stopChild(child);
  }
});
