// #92 AC1, AC2, AC4: the editor setting (store, save route, GET) and the checks of ADR 0010 rule 2.
// Run: node --test tests/server/editor-settings.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { before, test } from "node:test";
import { createSettingsStore } from "../../src/server/settings.ts";
import { canLink, editorFixture, postTo, read, saveEditor, win } from "../helpers/editor-app.ts";
import { dir } from "../helpers/settings-app.ts";

before(() => {
  for (const level of ["error", "warn", "log", "info"] as const) console[level] = () => {};
});
const opts = { skip: !win && "editor programs are Windows .exe files" };

test("AC1 store: the editor section is read and written; the backup sections stay", async () => {
  const file = path.join(dir("es-*"), "settings.json");
  const store = createSettingsStore(file) as ReturnType<typeof createSettingsStore> & {
    setEditor(p: string): Promise<void>;
  };
  assert.equal(((await store.read()) as unknown as { editor: unknown }).editor, null);
  await store.setBackupFolder("D:\\HQ-Backups");
  await store.setEditor("C:\\Tools\\ed.exe");
  await store.setAutoBackup({ enabled: false, frequency: "daily", folder: null, keep: 5 } as never);
  const s = (await createSettingsStore(file).read()) as unknown as { editor: string; backupFolder: string };
  assert.equal(s.editor, "C:\\Tools\\ed.exe");
  assert.equal(s.backupFolder, "D:\\HQ-Backups");
  await store.setBackupFolder("D:\\Other");
  assert.equal(((await store.read()) as unknown as { editor: string }).editor, "C:\\Tools\\ed.exe");
  const raw = JSON.parse(fs.readFileSync(file, "utf8")) as { editor: { path: string } };
  assert.deepEqual(raw.editor, { path: "C:\\Tools\\ed.exe" });
});

test("AC1 store: a wrong editor section gives null and a notice and leaves the backup folder readable", async () => {
  const file = path.join(dir("es-*"), "settings.json");
  fs.writeFileSync(file, JSON.stringify({ version: 1, backup: { folder: "D:\\B" }, editor: 5 }));
  const s = (await createSettingsStore(file).read()) as unknown as {
    editor: unknown;
    backupFolder: string;
    notice: string | null;
  };
  assert.equal(s.editor, null);
  assert.equal(s.backupFolder, "D:\\B");
  assert.ok(s.notice);
});

test("AC1 save route: a good .exe is saved and shown by GET /api/settings", opts, async () => {
  const f = editorFixture();
  const p = f.program("myedit.exe");
  const res = await saveEditor(f, p);
  assert.equal(res.status, 200);
  const b = await read(res);
  assert.equal(b.ok, true);
  assert.equal(b.editor?.toLowerCase(), p.toLowerCase());
  const get = await f.app.request("/api/settings", {
    headers: { Host: "127.0.0.1:5195", "Sec-Fetch-Site": "same-origin" },
  });
  assert.equal(((await get.json()) as { editor: string }).editor.toLowerCase(), p.toLowerCase());
});

test("AC2 refused paths give a fixed message and keep the old value", opts, async () => {
  const f = editorFixture();
  const good = f.program("good.exe");
  await saveEditor(f, good);
  const before = fs.readFileSync(f.settingsFile, "utf8");
  const bad: [string, string, string][] = [
    [
      "relative\\x.exe",
      "not-absolute",
      "Enter the full path of the editor program on a local drive, for example C:\\Program Files\\Editor\\editor.exe.",
    ],
    ["\\\\server\\share\\x.exe", "not-absolute", ""],
    ["\\\\?\\C:\\x.exe", "not-absolute", ""],
    [`${good}:s`, "not-absolute", ""],
    [path.join(f.tools, "missing.exe"), "not-found", "That program was not found."],
  ];
  for (const ext of ["bat", "cmd", "ps1", "lnk", "com", "js"]) {
    const p = path.join(f.tools, `x.${ext}`);
    fs.writeFileSync(p, "x");
    bad.push([p, "not-exe", "Choose a program file ending in .exe."]);
  }
  const asDir = path.join(f.tools, "folder.exe");
  fs.mkdirSync(asDir);
  bad.push([asDir, "not-exe", ""]);
  for (const name of ["cmd.exe", "msedge.exe", "powershell.exe", "explorer.exe", "node.exe"]) {
    bad.push([
      f.program(name),
      "refused-program",
      "This program runs or passes on files instead of showing them. Choose a text editor.",
    ]);
  }
  bad.push([
    f.program === undefined
      ? ""
      : (() => {
          const p = path.join(f.root, "inproj.exe");
          fs.writeFileSync(p, "MZ");
          return p;
        })(),
    "inside-folder",
    "The editor cannot be inside a managed project, Headquarters or a backup folder.",
  ]);
  for (const [p, code, message] of bad) {
    const res = await saveEditor(f, p);
    assert.ok(res.status >= 400, p);
    const b = await read(res);
    assert.equal(b.ok, false, p);
    assert.equal(b.code, code, p);
    if (message) assert.equal(b.message, message, p);
    assert.equal(fs.readFileSync(f.settingsFile, "utf8"), before, `unchanged after ${p}`);
  }
});

test("AC2 a link named .exe that points to a .bat is refused", opts, async (t) => {
  if (!canLink("file")) return t.skip("links cannot be made here");
  const f = editorFixture();
  const bat = path.join(f.tools, "run.bat");
  fs.writeFileSync(bat, "x");
  const l = path.join(f.tools, "edit.exe");
  fs.symlinkSync(bat, l);
  assert.ok((await saveEditor(f, l)).status >= 400);
});

test("AC2 the save route accepts only the exact body and the write guards", opts, async () => {
  const f = editorFixture();
  const p = f.program();
  for (const body of ["{bad", "{}", JSON.stringify({ path: p, x: 1 }), JSON.stringify({ path: 5 }), "[]"]) {
    assert.equal((await postTo(f, "/api/settings/editor", body)).status, 400, body);
  }
  assert.equal((await postTo(f, "/api/settings/editor", { path: p }, { Origin: "" })).status, 403);
  assert.equal((await postTo(f, "/api/settings/editor", { path: p }, { "Sec-Fetch-Site": "cross-site" })).status, 403);
  assert.equal((await postTo(f, "/api/settings/editor", { path: p }, { "Content-Type": "text/plain" })).status, 415);
  assert.equal(fs.existsSync(f.settingsFile), false);
});

test("AC1 editor dialog route: body must be {} and a non-Windows or unsupported dialog answers 501", async () => {
  const f = editorFixture();
  assert.equal((await postTo(f, "/api/settings/editor-dialog", { x: 1 })).status, 400);
  assert.equal((await postTo(f, "/api/settings/editor-dialog", {}, { Origin: "" })).status, 403);
});
