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

// #68 AC3: otherFolders becomes a list of { folder, code }; the refusal code is the one of the other folder.
test("#68 AC3 each other folder gives its own refusal code (equal, inside, containing)", async () => {
  const registry = { ok: true, warnings: [], message: "", projects: [] } as unknown as RegistryState;
  const root = dir("ov-*");
  const manual = path.join(root, "manual");
  const auto = path.join(root, "auto");
  const { mkdirSync } = await import("node:fs");
  mkdirSync(manual);
  mkdirSync(auto);
  const inside = path.join(auto, "deeper");
  mkdirSync(inside);
  const repoRoot = path.resolve(import.meta.dirname, "..", "..");
  const against = (code: string, folder: string) => ({
    registry,
    repoRoot,
    otherFolders: [{ folder, code }],
  });
  for (const target of [auto, inside, root]) {
    const r = await checkBackupFolder(target, against("overlaps-auto-backup-folder", auto) as never, {
      probeWrite: false,
    });
    assert.equal(r.ok, false, target);
    assert.equal(r.ok === false && r.code, "overlaps-auto-backup-folder");
    assert.equal(r.ok === false && r.message, "That folder overlaps the folder used for the automatic backup.");
  }
  const m = await checkBackupFolder(auto, against("overlaps-backup-folder", manual) as never, { probeWrite: false });
  assert.equal(m.ok, true);
  const both = await checkBackupFolder(
    manual,
    { registry, repoRoot, otherFolders: [{ folder: auto, code: "overlaps-auto-backup-folder" }] } as never,
    { probeWrite: false },
  );
  assert.equal(both.ok, true);
});
