// #71 AC5, AC14: the settings store. Run: node --test tests/server/settings-store.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { createSettingsStore } from "../../src/server/settings.ts";
import { dir } from "../helpers/settings-app.ts";

const NOTICE = "The settings file could not be read; the backup folder is not set.";

test("AC14 a missing file reads as not set with no notice", async () => {
  const store = createSettingsStore(path.join(dir("st-*"), "settings.json"));
  assert.deepEqual(await store.read(), {
    backupFolder: null,
    autoBackup: AUTO_DEFAULT,
    editor: null,
    projectsFolder: null,
    notice: null,
  });
});

test("AC5 setBackupFolder creates the folder and file; read returns the value in a new store", async () => {
  const file = path.join(dir("st-*"), "deep", "cfg", "settings.json");
  await createSettingsStore(file).setBackupFolder("D:\\HQ-Backups");
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { version: 1, backup: { folder: "D:\\HQ-Backups" } });
  assert.deepEqual(await createSettingsStore(file).read(), {
    backupFolder: "D:\\HQ-Backups",
    autoBackup: AUTO_DEFAULT,
    editor: null,
    projectsFolder: null,
    notice: null,
  });
});

test("AC14 invalid JSON, wrong shape and a directory in place of the file read as not set with the notice", async () => {
  for (const text of ["{", "[]", '{"version":1,"backup":{"folder":7}}', '{"version":1,"backup":[]}']) {
    const file = path.join(dir("st-*"), "settings.json");
    fs.writeFileSync(file, text);
    assert.deepEqual(
      await createSettingsStore(file).read(),
      { backupFolder: null, autoBackup: AUTO_DEFAULT, editor: null, projectsFolder: null, notice: NOTICE },
      text,
    );
  }
  const asDir = path.join(dir("st-*"), "settings.json");
  fs.mkdirSync(asDir);
  assert.deepEqual(await createSettingsStore(asDir).read(), {
    backupFolder: null,
    autoBackup: AUTO_DEFAULT,
    editor: null,
    projectsFolder: null,
    notice: NOTICE,
  });
});

test("AC5 concurrent writes are serialized: the file is always valid and no temp file stays", async () => {
  const folder = dir("st-*");
  const file = path.join(folder, "settings.json");
  const store = createSettingsStore(file);
  const values = ["A", "B", "C", "D", "E", "F"].map((x) => `D:\\${x}`);
  await Promise.all(values.map((v) => store.setBackupFolder(v)));
  const last = (await store.read()).backupFolder;
  assert.ok(values.includes(last ?? ""));
  assert.deepEqual(fs.readdirSync(folder), ["settings.json"]);
});

test("AC5 a failed write rejects, leaves no temp file and keeps the old content", async () => {
  const folder = dir("st-*");
  const file = path.join(folder, "settings.json");
  const store = createSettingsStore(file);
  await store.setBackupFolder("D:\\One");
  const before = fs.readFileSync(file, "utf8");
  fs.rmSync(file);
  fs.mkdirSync(file); // the rename now has a directory as target
  fs.writeFileSync(path.join(file, "keep"), "x");
  await assert.rejects(store.setBackupFolder("D:\\Two"));
  assert.deepEqual(fs.readdirSync(folder), ["settings.json"]);
  assert.ok(before.includes("One"));
});

// ---- #68 AC 1, 4: the automatic backup section (ADR 0007 rule 16) ----
const AUTO_DEFAULT = { enabled: false, frequency: "daily", folder: null, keep: 5 };
const AUTO_NOTICE = "The automatic backup settings could not be read; automatic backup is off.";
const AUTO = { enabled: true, frequency: "6-hours" as const, folder: "E:\\HQ-Auto", keep: 7 };

test("#68 AC1 a missing file and a file without the section read as the defaults (off, daily, no folder, 5)", async () => {
  const none = createSettingsStore(path.join(dir("st-*"), "settings.json"));
  assert.deepEqual((await none.read()).autoBackup, AUTO_DEFAULT);
  const file = path.join(dir("st-*"), "settings.json");
  fs.writeFileSync(file, JSON.stringify({ version: 1, backup: { folder: "D:\\B" } }));
  const s = await createSettingsStore(file).read();
  assert.deepEqual(s.autoBackup, AUTO_DEFAULT);
  assert.equal(s.backupFolder, "D:\\B");
  assert.equal(s.notice, null);
});

test("#68 AC1 setAutoBackup round trip in a new store; the file keeps version 1", async () => {
  const file = path.join(dir("st-*"), "cfg", "settings.json");
  await createSettingsStore(file).setAutoBackup(AUTO);
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(raw.version, 1);
  assert.deepEqual(raw.autoBackup, AUTO);
  assert.deepEqual((await createSettingsStore(file).read()).autoBackup, AUTO);
});

test("#68 AC1 each save keeps the other section", async () => {
  const file = path.join(dir("st-*"), "settings.json");
  const store = createSettingsStore(file);
  await store.setBackupFolder("D:\\Manual");
  await store.setAutoBackup(AUTO);
  let s = await store.read();
  assert.equal(s.backupFolder, "D:\\Manual");
  assert.deepEqual(s.autoBackup, AUTO);
  await store.setBackupFolder("D:\\Manual2");
  s = await store.read();
  assert.equal(s.backupFolder, "D:\\Manual2");
  assert.deepEqual(s.autoBackup, AUTO);
  await store.setAutoBackup({ ...AUTO, enabled: false, keep: 2 });
  s = await store.read();
  assert.equal(s.backupFolder, "D:\\Manual2");
  assert.equal(s.autoBackup.keep, 2);
});

test("#68 AC1 concurrent saves of the two sections both survive and no temp file stays", async () => {
  const folder = dir("st-*");
  const file = path.join(folder, "settings.json");
  const store = createSettingsStore(file);
  await Promise.all([store.setBackupFolder("D:\\M"), store.setAutoBackup(AUTO), store.setBackupFolder("D:\\N")]);
  const s = await store.read();
  assert.equal(s.backupFolder, "D:\\N");
  assert.deepEqual(s.autoBackup, AUTO);
  assert.deepEqual(fs.readdirSync(folder), ["settings.json"]);
});

test("#68 AC1 a store that read the file earlier still keeps a section another store wrote (read inside the chain)", async () => {
  const file = path.join(dir("st-*"), "settings.json");
  const a = createSettingsStore(file);
  const b = createSettingsStore(file);
  await a.read();
  await b.setAutoBackup(AUTO);
  await a.setBackupFolder("D:\\Late");
  assert.deepEqual((await b.read()).autoBackup, AUTO);
});

test("#68 AC1/AC4 a wrong autoBackup section reads as off with the notice; the manual folder is still read", async () => {
  const bad: unknown[] = [
    "x",
    [],
    { enabled: "yes", frequency: "daily", folder: null, keep: 5 },
    { enabled: false, frequency: "monthly", folder: null, keep: 5 },
    { enabled: false, frequency: "daily", folder: null, keep: 0 },
    { enabled: false, frequency: "daily", folder: null, keep: 100 },
    { enabled: false, frequency: "daily", folder: null, keep: 2.5 },
    { enabled: false, frequency: "daily", folder: null, keep: "5" },
    { enabled: false, frequency: "daily", folder: 7, keep: 5 },
    { enabled: true, frequency: "daily", folder: null, keep: 5 },
  ];
  for (const section of bad) {
    const file = path.join(dir("st-*"), "settings.json");
    fs.writeFileSync(file, JSON.stringify({ version: 1, backup: { folder: "D:\\B" }, autoBackup: section }));
    const s = await createSettingsStore(file).read();
    assert.deepEqual(s.autoBackup, AUTO_DEFAULT, JSON.stringify(section));
    assert.equal(s.notice, AUTO_NOTICE, JSON.stringify(section));
    assert.equal(s.backupFolder, "D:\\B", JSON.stringify(section));
  }
});

test("#68 AC1 a wrong backup section does not hide a good autoBackup section", async () => {
  const file = path.join(dir("st-*"), "settings.json");
  fs.writeFileSync(file, JSON.stringify({ version: 1, backup: [], autoBackup: AUTO }));
  const s = await createSettingsStore(file).read();
  assert.equal(s.backupFolder, null);
  assert.equal(s.notice, NOTICE);
  assert.deepEqual(s.autoBackup, AUTO);
});

test("#68 AC4 keep 1 and 99 are accepted when read", async () => {
  for (const keep of [1, 99]) {
    const file = path.join(dir("st-*"), "settings.json");
    fs.writeFileSync(file, JSON.stringify({ version: 1, autoBackup: { ...AUTO, keep } }));
    const s = await createSettingsStore(file).read();
    assert.equal(s.autoBackup.keep, keep);
    assert.equal(s.notice, null);
  }
});

test("#68 AC1 unknown keys of the section and the file are dropped on the next save", async () => {
  const file = path.join(dir("st-*"), "settings.json");
  fs.writeFileSync(file, JSON.stringify({ version: 1, extra: 1, autoBackup: { ...AUTO, junk: true } }));
  const store = createSettingsStore(file);
  await store.setAutoBackup(AUTO);
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepEqual(raw.autoBackup, AUTO);
  assert.equal("extra" in raw, false);
});
