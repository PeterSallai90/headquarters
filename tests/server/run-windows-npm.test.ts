// #48 AC2 (Windows only): the registry command ["npm", "--version"] really starts through the API and exits 0.
// Run: node --test tests/server/run-windows-npm.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { createApp } from "../../src/server/app.ts";
import { createRegistry } from "../../src/server/registry.ts";
import { createRunManager } from "../../src/server/run/manager.ts";
import { noGh } from "../helpers/gh.ts";

const P = 5197;
const ORIGIN = `http://127.0.0.1:${P}`;
const GET_H = { Host: `127.0.0.1:${P}`, "Sec-Fetch-Site": "same-origin" };
const POST_H = { ...GET_H, Origin: ORIGIN, "Content-Type": "application/json" };
const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "hq-npm-")));
const runs = createRunManager({ log: () => {} } as never);
after(async () => {
  await runs.stopAll({ force: true });
});

test("AC2 Windows: a real npm --version starts without a shell, runs and exits with code 0", {
  skip: process.platform !== "win32",
}, async () => {
  const folder = path.join(base, "proj");
  fs.mkdirSync(folder);
  const file = path.join(base, "projects.json");
  fs.writeFileSync(
    file,
    JSON.stringify([
      {
        id: "npmp",
        name: "Npm",
        folder,
        repo: "example-owner/npmp",
        defaultBranch: "main",
        run: { command: ["npm", "--version"] },
        translations: "none",
      },
    ]),
  );
  const app = createApp({
    port: () => P,
    ui: async (c: { html: (s: string) => Response }) => c.html("<h1>HQ</h1>"),
    registry: createRegistry(file),
    gh: noGh,
    runs,
  } as Parameters<typeof createApp>[0]);
  const res = await app.request("/api/projects/npmp/run/start", { method: "POST", headers: POST_H, body: "{}" });
  assert.equal(res.status, 200);
  const started = (await res.json()) as { ok: boolean; state: string; failure: unknown };
  assert.equal(started.ok, true);
  assert.equal(started.failure, null);
  assert.ok(["running", "stopped"].includes(started.state), `state ${started.state}`);
  type Status = { state: string; exit: { code: number | null } | null; lines: { text: string }[]; failure: unknown };
  let last: Status | undefined;
  const end = Date.now() + 60000;
  while (Date.now() < end) {
    last = (await (await app.request("/api/projects/npmp/run", { headers: GET_H })).json()) as Status;
    assert.notEqual(last.state, "failed", JSON.stringify(last.failure));
    if (last.state === "stopped") break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(last?.state, "stopped");
  assert.equal(last?.exit?.code, 0);
  assert.ok(
    last?.lines.some((l) => /^\d+\.\d+\.\d+/.test(l.text)),
    "npm printed its version",
  );
});
