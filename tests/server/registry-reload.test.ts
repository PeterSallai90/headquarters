// #130 AC 6 (T2): what npm run check still says about loading many projects, without a clock: the file is
// read once per reload and the file system work per project does not grow with the number of projects.
// Run: node --test tests/server/registry-reload.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";
import { createRegistry } from "../../src/server/registry.ts";

const originals = { readFile: fs.promises.readFile, stat: fs.promises.stat };
afterEach(() => {
  Object.assign(fs.promises, originals);
});

function makeList(n: number) {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "hq-reg-")));
  const list = Array.from({ length: n }, (_, i) => {
    const folder = path.join(base, `p${i}`);
    fs.mkdirSync(folder);
    const id = `p${i}`;
    return { id, name: id, folder, repo: "some-owner/alpha", defaultBranch: "develop", translations: "none" };
  });
  const file = path.join(base, "p.json");
  fs.writeFileSync(file, JSON.stringify(list));
  return file;
}

async function reloadWork(n: number) {
  const file = makeList(n);
  const reg = createRegistry(file);
  const calls = { readFile: 0, stat: 0 };
  for (const name of ["readFile", "stat"] as const) {
    const real = originals[name] as (...a: unknown[]) => unknown;
    (fs.promises as unknown as Record<string, unknown>)[name] = (...a: unknown[]) => {
      calls[name]++;
      return real(...a);
    };
  }
  const s = await reg.reload();
  Object.assign(fs.promises, originals);
  assert.equal(s.ok, true);
  if (s.ok) assert.equal(s.projects.length, n);
  return calls;
}

test("#130 AC6 100 projects: the registry file is read once and each project is checked once", async () => {
  // One stat is for the registry file itself.
  assert.deepEqual(await reloadWork(10), { readFile: 1, stat: 11 });
  assert.deepEqual(await reloadWork(100), { readFile: 1, stat: 101 });
});
