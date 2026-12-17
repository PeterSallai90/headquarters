// #99 AC5, AC7, AC10, AC11: GET /api/projects/:id/version with a fake gh and a temp folder.
// Run: node --test tests/server/version-project-api.test.ts
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createApp } from "../../src/server/app.ts";
import type { GhRunner } from "../../src/server/github/gh.ts";
import { createRegistry } from "../../src/server/registry.ts";
import { noGh } from "../helpers/gh.ts";
import { blob, failureOutcomes, okOutcome, pkgFile, recordingGh, versionJson } from "../helpers/versions.ts";

const P = 5199;
const H = { Host: `127.0.0.1:${P}` };
const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "hq-version-api-")));
let n = 0;

function setup(gh: GhRunner, o: { pkg?: string; registryText?: string } = {}) {
  const id = ++n;
  const folder = path.join(base, `f-${id}`);
  fs.mkdirSync(folder);
  execFileSync("git", ["init", "-q", "-b", "develop"], { cwd: folder, stdio: "pipe" });
  if (o.pkg) fs.writeFileSync(path.join(folder, "package.json"), pkgFile(o.pkg));
  const file = path.join(base, `r-${id}.json`);
  fs.writeFileSync(
    file,
    o.registryText ??
      JSON.stringify([
        {
          id: "story",
          name: "Story",
          folder,
          repo: "example-owner/example-repo",
          defaultBranch: "develop",
          run: { url: "https://x.example/" },
          translations: "none",
        },
      ]),
  );
  return createApp({
    port: () => P,
    ui: async (c) => c.html("<h1>Headquarters</h1>"),
    registry: createRegistry(file),
    gh,
  });
}
const get = (app: ReturnType<typeof setup>, p: string, headers: Record<string, string> = H) =>
  app.request(p, { headers });

test("AC1 the route answers 200 with ok: true and the three values, never cached by the browser", async () => {
  const app = setup(recordingGh(okOutcome(versionJson(["v0.2.0"], { pkg: blob(pkgFile("0.3.0")) }))).run, {
    pkg: "0.1.0",
  });
  const res = await get(app, "/api/projects/story/version");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.deepEqual(await res.json(), {
    ok: true,
    version: {
      released: { state: "tag", tag: "v0.2.0" },
      development: { state: "version", version: "0.3.0" },
      local: { state: "version", version: "0.1.0", branch: "develop" },
    },
  });
});

test("AC7 GitHub offline, rate-limited or repository missing: still 200 and the page data is complete", async () => {
  for (const [name, outcome] of Object.entries(failureOutcomes)) {
    const res = await get(setup(recordingGh(outcome).run, { pkg: "0.1.0" }), "/api/projects/story/version");
    assert.equal(res.status, 200, name);
    const j = (await res.json()) as { ok: boolean; version: { released: unknown; local: { state: string } } };
    assert.equal(j.ok, true, name);
    assert.deepEqual(j.version.released, { state: "unknown" }, name);
    assert.equal(j.version.local.state, "version", name);
  }
});

test("AC5/AC11 an unreadable local version is 'unknown' with a problem, not an error status, and shows no path", async () => {
  const res = await get(setup(recordingGh(okOutcome(versionJson([]))).run), "/api/projects/story/version");
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.ok(!text.includes(base));
  const j = JSON.parse(text) as { ok: boolean; version: { local: { state: string; problem?: string } } };
  assert.equal(j.version.local.state, "unknown");
  assert.ok(j.version.local.problem);
});

test("AC11 an unknown project id gives 404; a malformed id gives 404; gh is not called", async () => {
  const app = setup(noGh);
  assert.equal((await get(app, "/api/projects/nope/version")).status, 404);
  assert.equal((await get(app, "/api/projects/..%2Fx/version")).status, 404);
});

test("AC5 a broken registry gives the usual 200 with ok: false and problems", async () => {
  const res = await get(setup(noGh, { registryText: "not json" }), "/api/projects/story/version");
  assert.equal(res.status, 200);
  const j = (await res.json()) as { ok: boolean; message: string; problems: string[] };
  assert.equal(j.ok, false);
  assert.ok(j.message.length > 0 && Array.isArray(j.problems));
});

test("AC10 read-only: only GET; a wrong Host or a foreign Origin is refused; other methods give no success", async () => {
  const app = setup(noGh, { pkg: "0.1.0" });
  assert.notEqual((await get(app, "/api/projects/story/version", { Host: "evil.example" })).status, 200);
  assert.equal((await get(app, "/api/projects/story/version", { ...H, Origin: "https://evil.example" })).status, 403);
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    const res = await app.request("/api/projects/story/version", {
      method,
      headers: { ...H, Origin: `http://${H.Host}` },
    });
    assert.ok(res.status >= 400, method);
  }
});

test("AC10 a reload within the cache time does not call GitHub again", async () => {
  const g = recordingGh(okOutcome(versionJson(["v0.2.0"])));
  const app = setup(g.run, { pkg: "0.1.0" });
  await get(app, "/api/projects/story/version");
  await get(app, "/api/projects/story/version");
  assert.equal(g.calls.length, 1);
});
