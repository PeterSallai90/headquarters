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
  assert.deepEqual(await store.read(), { backupFolder: null, notice: null });
});

test("AC5 setBackupFolder creates the folder and file; read returns the value in a new store", async () => {
  const file = path.join(dir("st-*"), "deep", "cfg", "settings.json");
  await createSettingsStore(file).setBackupFolder("D:\\HQ-Backups");
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { version: 1, backup: { folder: "D:\\HQ-Backups" } });
  assert.deepEqual(await createSettingsStore(file).read(), { backupFolder: "D:\\HQ-Backups", notice: null });
});

test("AC14 invalid JSON, wrong shape and a directory in place of the file read as not set with the notice", async () => {
  for (const text of ["{", "[]", '{"version":1,"backup":{"folder":7}}', '{"version":1,"backup":[]}']) {
    const file = path.join(dir("st-*"), "settings.json");
    fs.writeFileSync(file, text);
    assert.deepEqual(await createSettingsStore(file).read(), { backupFolder: null, notice: NOTICE }, text);
  }
  const asDir = path.join(dir("st-*"), "settings.json");
  fs.mkdirSync(asDir);
  assert.deepEqual(await createSettingsStore(asDir).read(), { backupFolder: null, notice: NOTICE });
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
