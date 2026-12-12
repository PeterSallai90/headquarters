// #71 AC7: the same-drive comparison with a stubbed stat (a second volume cannot be made in CI).
// Run: node --test tests/server/folder-check.test.ts
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { checkBackupFolder } from "../../src/server/backup/folder-check.ts";
import type { RegistryState } from "../../src/server/registry.ts";
import { dir } from "../helpers/settings-app.ts";

test("AC7 a project on another volume gives no warning, on the same volume a warning with its name", async () => {
  const project = dir("dd-*", "proj");
  const target = dir("dd-*");
  const registry = {
    ok: true,
    warnings: [],
    message: "",
    projects: [{ id: "story", name: "Story", folder: project }],
  } as unknown as RegistryState;
  const ctx = { registry, repoRoot: path.resolve(import.meta.dirname, "..", ".."), otherFolders: [] };
  const stubFor = (projectDev: number) => async (p: string) => ({ dev: p.includes("proj") ? projectDev : 1 });
  const other = await checkBackupFolder(target, ctx, { probeWrite: false, stat: stubFor(2) });
  assert.deepEqual(other, { ok: true, real: (other as { real: string }).real, warnings: [] });
  const same = await checkBackupFolder(target, ctx, { probeWrite: false, stat: stubFor(1) });
  assert.equal(same.ok && same.warnings.length, 1);
  assert.match(same.ok ? (same.warnings[0] ?? "") : "", /^Story is on the same drive\./);
});
