// #4 AC5: the server keeps running and reports registry errors. Run: node --test tests/server/registry-api.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createApp } from "../../src/server/app.ts";
import { createRegistry } from "../../src/server/registry.ts";
import { noGh } from "../helpers/gh.ts";

const P = 5190;
const H = { Host: `127.0.0.1:${P}` };
const dir = () => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "hq-api-")));
const make = (file: string) =>
  createApp({
    port: () => P,
    ui: async (c) => c.html("<h1>Headquarters</h1>"),
    registry: createRegistry(file),
    gh: noGh,
  });

test("AC5 missing file: the home page works and the API says what to do", async () => {
  const app = make(path.join(dir(), "none.json"));
  assert.equal((await app.request("/", { headers: H })).status, 200);
  const res = await app.request("/api/registry", { headers: H });
  assert.equal(res.status, 200);
  const j = (await res.json()) as {
    ok: boolean;
    message: string;
    problems: string[];
    notices: string[];
    projectCount: number;
  };
  assert.equal(j.ok, false);
  assert.equal(
    j.message,
    "No project list found; copy config/projects.example.json to config/local/projects.json and edit it.",
  );
  assert.equal(j.projectCount, 0);
});

test("AC7 problems are listed and the response has no local paths", async () => {
  const base = dir();
  const file = path.join(base, "p.json");
  fs.writeFileSync(
    file,
    JSON.stringify([
      {
        id: "x",
        name: "X",
        folder: "rel",
        repo: "bad",
        defaultBranch: "main",
        run: { url: "https://a.b/" },
        translations: "po",
      },
    ]),
  );
  const j = (await (await make(file).request("/api/registry", { headers: H })).json()) as {
    ok: boolean;
    problems: string[];
  };
  assert.equal(j.ok, false);
  assert.ok(j.problems.length >= 2);
  assert.ok(j.problems.some((p) => p.includes("repo")));
  assert.ok(!JSON.stringify(j).includes(base));
});

test("AC8/AC9 empty list is ok with zero projects; folder not found is a notice", async () => {
  const base = dir();
  const file = path.join(base, "p.json");
  fs.writeFileSync(file, "[]");
  const app = make(file);
  const j = (await (await app.request("/api/registry", { headers: H })).json()) as {
    ok: boolean;
    message: string;
    projectCount: number;
  };
  assert.deepEqual([j.ok, j.message, j.projectCount], [true, "No projects registered yet.", 0]);
  fs.writeFileSync(
    file,
    JSON.stringify([
      {
        id: "x",
        name: "X",
        folder: path.join(base, "gone"),
        repo: "o/x",
        defaultBranch: "main",
        run: { url: "https://a.b/" },
        translations: "none",
      },
    ]),
  );
  const k = (await (await app.request("/api/registry", { headers: H })).json()) as {
    ok: boolean;
    notices: string[];
    projectCount: number;
  };
  assert.equal(k.ok, true);
  assert.equal(k.projectCount, 1);
  assert.ok(k.notices.some((n) => /folder not found/i.test(n)));
  assert.ok(!JSON.stringify(k).includes(base));
});

test("AC12 reloading the page after a fix replaces the error", async () => {
  const file = path.join(dir(), "p.json");
  fs.writeFileSync(file, "[");
  const app = make(file);
  assert.equal(((await (await app.request("/api/registry", { headers: H })).json()) as { ok: boolean }).ok, false);
  fs.writeFileSync(file, "[]");
  assert.equal(((await (await app.request("/api/registry", { headers: H })).json()) as { ok: boolean }).ok, true);
});

test("the registry route sits behind the Host guard", async () => {
  const app = make(path.join(dir(), "p.json"));
  const res = await app.request("/api/registry", { headers: { Host: "evil.example" } });
  assert.equal(res.status, 403);
});
