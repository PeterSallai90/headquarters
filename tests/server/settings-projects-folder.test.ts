// #96 AC1: the projects folder setting (ADR 0007 rules 24 to 27) and its route.
// Run: node --test tests/server/settings-projects-folder.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { createSettingsStore } from "../../src/server/settings.ts";
import { fresh, j, mkProject, POST_H, setup } from "../helpers/discover-app.ts";

const win = process.platform === "win32";

test("AC1 the store round-trips the projects section and keeps the other sections", async () => {
  const file = path.join(fresh("st"), "settings.json");
  const b1 = win ? "D:\\B" : "/b";
  const b2 = win ? "D:\\B2" : "/b2";
  const projects = win ? "D:\\Projects" : "/projects";
  const s = createSettingsStore(file);
  assert.equal((await s.read()).projectsFolder, null);
  await s.setBackupFolder(b1);
  await (s as any).setProjectsFolder(projects);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), {
    version: 1,
    backup: { folder: b1 },
    projects: { folder: projects },
  });
  await s.setBackupFolder(b2);
  const r = await s.read();
  assert.equal(r.projectsFolder, projects);
  assert.equal(r.backupFolder, b2);
  await (s as any).setProjectsFolder(null);
  assert.equal((await s.read()).projectsFolder, null);
  assert.equal((await s.read()).backupFolder, b2);
});
test("AC1 a wrong projects section is ignored on its own; the backup section still reads", async () => {
  const file = path.join(fresh("st"), "settings.json");
  fs.writeFileSync(file, JSON.stringify({ version: 1, backup: { folder: "D:\\B" }, projects: { folder: 5 } }));
  const r = await createSettingsStore(file).read();
  assert.equal(r.projectsFolder, null);
  assert.equal(r.backupFolder, "D:\\B");
});

test("AC1 GET /api/settings without a saved value shows the default folder (injected), isDefault and found", async () => {
  const t = setup();
  const b = await j(await t.get("/api/settings"));
  assert.deepEqual(b.projectsFolder, { path: t.root, isDefault: true, found: true });
});
test("AC1 the default folder is reported as not found when it does not exist", async () => {
  const t = setup({ root: path.join(fresh("gone"), "nope") });
  const b = await j(await t.get("/api/settings"));
  assert.equal(b.projectsFolder.found, false);
  assert.equal(b.projectsFolder.isDefault, true);
});
test("AC1 POST saves the real path in the documented file shape; null returns to the default", async () => {
  const t = setup();
  const chosen = fresh("chosen");
  const res = await t.post("/api/settings/projects-folder", { path: chosen });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal((await j(res)).ok, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(t.settingsFile, "utf8")), {
    version: 1,
    projects: { folder: fs.realpathSync.native(chosen) },
  });
  const b = await j(await t.get("/api/settings"));
  assert.deepEqual(b.projectsFolder, { path: fs.realpathSync.native(chosen), isDefault: false, found: true });
  assert.equal((await t.post("/api/settings/projects-folder", { path: null })).status, 200);
  assert.equal((await j(await t.get("/api/settings"))).projectsFolder.isDefault, true);
});
test("AC1 a saved folder is the one the scan uses", async () => {
  const t = setup();
  const chosen = fresh("chosen");
  mkProject(chosen, "only-here", { git: true });
  mkProject(t.root, "in-default", { git: true });
  await t.post("/api/settings/projects-folder", { path: chosen });
  const scan = await j(await t.scan());
  assert.deepEqual(
    scan.rows.map((r: any) => r.folderName),
    ["only-here"],
  );
});
test("AC1 a missing folder, a file, a relative path, control characters and unknown keys are refused and nothing is saved", async () => {
  const t = setup();
  const file = path.join(fresh("f"), "a-file.txt");
  fs.writeFileSync(file, "x");
  const bodies: unknown[] = [
    { path: path.join(fresh("m"), "missing") },
    { path: file },
    { path: "relative/dir" },
    { path: `${t.root}\u0000x` },
    { path: "" },
    { path: 5 },
    { path: t.root, extra: 1 },
    {},
    "not json",
  ];
  if (win) bodies.push({ path: "\\\\server\\share\\x" }, { path: "\\\\?\\C:\\" });
  for (const body of bodies) {
    const res = await t.post("/api/settings/projects-folder", body);
    assert.equal(res.status, 400, JSON.stringify(body));
    const b = await j(res);
    assert.equal(b.ok, false);
    assert.equal(typeof b.code, "string");
    assert.ok(!JSON.stringify(b).includes(t.root));
  }
  assert.equal(fs.existsSync(t.settingsFile), false);
});
test("AC3 the route refuses a foreign Origin, a missing Origin and a wrong content type", async () => {
  const t = setup();
  const body = { path: t.root };
  for (const h of [
    { ...POST_H, Origin: "http://evil.example" },
    { ...POST_H, "Sec-Fetch-Site": "cross-site" },
    { Host: POST_H.Host, "Content-Type": "application/json" },
    { ...POST_H, "Content-Type": "text/plain" },
  ]) {
    const st = (await t.post("/api/settings/projects-folder", body, h)).status;
    assert.ok(st >= 400 && st < 500, `status ${st}`);
  }
  assert.equal(fs.existsSync(t.settingsFile), false);
});

test("AC1 (ADR 0007 rule 26) a hand-edited UNC, device or relative projects folder is a wrong section: notice, default applies, never scanned", async () => {
  for (const bad of ["\\\\server\\share\\x", "\\\\?\\C:\\", "\\\\.\\C:\\", "relative/dir", "..", "."]) {
    const file = path.join(fresh("st"), "settings.json");
    fs.writeFileSync(file, JSON.stringify({ version: 1, backup: { folder: "D:\\B" }, projects: { folder: bad } }));
    const r = (await createSettingsStore(file).read()) as unknown as Record<string, unknown>;
    assert.equal(r.projectsFolder, null, bad);
    assert.equal(r.backupFolder, "D:\\B", bad);

    const t = setup({ settingsJson: JSON.stringify({ version: 1, projects: { folder: bad } }) });
    mkProject(t.root, "in-default", { git: true });
    const g = await j(await t.get("/api/settings"));
    assert.deepEqual(g.projectsFolder, { path: t.root, isDefault: true, found: true }, bad);
    assert.equal(typeof g.projectsNotice === "string" || typeof g.notice === "string", true, `a notice for ${bad}`);
    const scan = await j(await t.scan());
    assert.deepEqual(
      scan.rows.map((x: any) => x.folderName),
      ["in-default"],
      bad,
    );
  }
});
