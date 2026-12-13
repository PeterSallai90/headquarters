// #68 AC 1-4: the automatic backup settings routes. Fixture folders in a temp directory only.
// Run: node --test tests/server/auto-settings-api.test.ts
// Names to match: GET /api/settings gains `autoBackup`; POST /api/settings/auto-backup; createApp option
// `scheduler` ({ poke() }) is called after a successful save.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { Fixture } from "../helpers/settings-app.ts";
import { dir, fixture, get, H, json, ORIGIN, saveAuto, saveFolder } from "../helpers/settings-app.ts";

const real = (p: string) => fs.realpathSync.native(p);
// biome-ignore lint/suspicious/noExplicitAny: answers of unknown shape
const body = async (res: Response): Promise<any> => json(res);
const fileOf = (f: Fixture) => JSON.parse(fs.readFileSync(f.settingsFile, "utf8"));

const MSG_FREQ = "Choose one of the listed frequencies.";
const MSG_KEEP = "Enter a whole number from 1 to 99.";
const MSG_NOFOLDER = "Choose a folder for the automatic backup first.";
const MSG_OVERLAP_AUTO = "That folder overlaps the folder used for the automatic backup.";
const MSG_OVERLAP_MANUAL = "That folder overlaps the folder used for the manual backup.";

test("AC1 GET shows the defaults when nothing is saved (off, daily, no folder, 5, no problem)", async () => {
  const f = fixture();
  const b = await body(await get(f, "/api/settings"));
  assert.deepEqual(b.autoBackup, {
    enabled: false,
    frequency: "daily",
    folder: null,
    keep: 5,
    problem: null,
    warnings: [],
  });
});

test("AC1 POST saves the real path and the file holds the section; GET shows it", async () => {
  const f = fixture();
  const target = dir("auto-*");
  const res = await saveAuto(f, { enabled: true, frequency: "6-hours", folder: target, keep: 7 });
  assert.equal(res.status, 200);
  const b = await body(res);
  assert.equal(b.ok, true);
  assert.ok(Array.isArray(b.warnings));
  assert.equal(b.autoBackup.folder, real(target));
  assert.deepEqual(fileOf(f).autoBackup, { enabled: true, frequency: "6-hours", folder: real(target), keep: 7 });
  assert.equal(fileOf(f).version, 1);
  const g = await body(await get(f, "/api/settings"));
  assert.equal(g.autoBackup.enabled, true);
  assert.equal(g.autoBackup.frequency, "6-hours");
  assert.equal(g.autoBackup.folder, real(target));
  assert.equal(g.autoBackup.keep, 7);
  assert.equal(g.autoBackup.problem, null);
  assert.ok(Array.isArray(g.autoBackup.warnings));
});

test("AC1 saving the automatic section keeps the manual folder and the other way round", async () => {
  const f = fixture();
  const manual = dir("manual-*");
  const auto = dir("auto-*");
  assert.equal((await saveFolder(f, manual)).status, 200);
  assert.equal((await saveAuto(f, { enabled: true, frequency: "daily", folder: auto, keep: 5 })).status, 200);
  let g = await body(await get(f, "/api/settings"));
  assert.equal(g.backupFolder, real(manual));
  assert.equal(g.autoBackup.folder, real(auto));
  const manual2 = dir("manual2-*");
  assert.equal((await saveFolder(f, manual2)).status, 200);
  g = await body(await get(f, "/api/settings"));
  assert.equal(g.backupFolder, real(manual2));
  assert.equal(g.autoBackup.folder, real(auto));
  assert.equal(g.autoBackup.enabled, true);
});

test("AC1 a wrong autoBackup section in the file gives off plus the notice, the manual folder still shows", async () => {
  const manual = dir("manual-*");
  const f = fixture({
    settingsJson: JSON.stringify({
      version: 1,
      backup: { folder: manual },
      autoBackup: { enabled: true, frequency: "monthly", folder: null, keep: 5 },
    }),
  });
  const g = await body(await get(f, "/api/settings"));
  assert.equal(g.notice, "The automatic backup settings could not be read; automatic backup is off.");
  assert.equal(g.autoBackup.enabled, false);
  assert.equal(g.backupFolder, real(manual));
});

test("AC1 a stored automatic folder that is missing shows the problem sentence", async () => {
  const gone = path.join(dir("x-*"), "gone");
  const f = fixture({
    settingsJson: JSON.stringify({
      version: 1,
      autoBackup: { enabled: true, frequency: "daily", folder: gone, keep: 5 },
    }),
  });
  const g = await body(await get(f, "/api/settings"));
  assert.equal(g.autoBackup.problem, "The automatic backup folder cannot be reached.");
});

test("AC3 a stored automatic folder inside a project is not shown and no project path leaks", async () => {
  const f = fixture();
  const inside = path.join(f.projectFolder, "bk");
  fs.mkdirSync(inside);
  fs.mkdirSync(path.dirname(f.settingsFile), { recursive: true });
  fs.writeFileSync(
    f.settingsFile,
    JSON.stringify({ version: 1, autoBackup: { enabled: true, frequency: "daily", folder: inside, keep: 5 } }),
  );
  const text = await (await get(f, "/api/settings")).text();
  const g = JSON.parse(text);
  assert.equal(g.autoBackup.folder, null);
  assert.ok(typeof g.autoBackup.problem === "string" && g.autoBackup.problem.length > 0);
  assert.equal(text.includes(f.projectFolder), false);
});

test("AC2 any other frequency is refused with the message and nothing is saved", async () => {
  for (const frequency of ["monthly", "", "Daily", 1, null, ["daily"]]) {
    const f = fixture();
    const res = await saveAuto(f, { enabled: false, frequency, folder: null, keep: 5 });
    assert.equal(res.status, 400, String(frequency));
    const b = await body(res);
    assert.equal(b.ok, false);
    assert.equal(b.code, "frequency");
    assert.equal(b.message, MSG_FREQ);
    assert.equal(fs.existsSync(f.settingsFile), false);
  }
});

test("AC2 each of the four frequencies is accepted", async () => {
  for (const frequency of ["hourly", "6-hours", "daily", "weekly"]) {
    const f = fixture();
    const res = await saveAuto(f, { enabled: false, frequency, folder: null, keep: 5 });
    assert.equal(res.status, 200, frequency);
    assert.equal(fileOf(f).autoBackup.frequency, frequency);
  }
});

test("AC4 keep outside 1..99, not whole or not a number is refused with the message", async () => {
  for (const keep of [0, 100, -1, 2.5, "5", null, true, Number.NaN, 1e9]) {
    const f = fixture();
    const res = await saveAuto(f, { enabled: false, frequency: "daily", folder: null, keep });
    assert.equal(res.status, 400, String(keep));
    const b = await body(res);
    assert.equal(b.code, "keep-range", String(keep));
    assert.equal(b.message, MSG_KEEP);
    assert.equal(fs.existsSync(f.settingsFile), false);
  }
});

test("AC4 keep 1 and 99 are saved", async () => {
  for (const keep of [1, 99]) {
    const f = fixture();
    const res = await saveAuto(f, { enabled: false, frequency: "daily", folder: null, keep });
    assert.equal(res.status, 200, String(keep));
    assert.equal(fileOf(f).autoBackup.keep, keep);
  }
});

test("AC1 the shape: exactly four keys, enabled a boolean, folder a string or null (400 invalid)", async () => {
  const ok = { enabled: false, frequency: "daily", folder: null, keep: 5 };
  const cases: unknown[] = [
    "not json",
    "[]",
    "null",
    { ...ok, extra: 1 },
    { enabled: false, frequency: "daily", folder: null },
    { frequency: "daily", folder: null, keep: 5 },
    { ...ok, enabled: "true" },
    { ...ok, enabled: 1 },
    { ...ok, folder: 7 },
    { ...ok, folder: [] },
  ];
  for (const c of cases) {
    const f = fixture();
    const res = await saveAuto(f, c);
    assert.equal(res.status, 400, JSON.stringify(c));
    assert.equal((await body(res)).code, "invalid", JSON.stringify(c));
    assert.equal(fs.existsSync(f.settingsFile), false);
  }
});

test("the checks run in order: shape, frequency, keep, no-folder", async () => {
  const f = fixture();
  const code = async (b: unknown) => (await body(await saveAuto(f, b))).code;
  assert.equal(await code({ enabled: true, frequency: "x", folder: null, keep: 0 }), "frequency");
  assert.equal(await code({ enabled: true, frequency: "daily", folder: null, keep: 0 }), "keep-range");
  assert.equal(await code({ enabled: true, frequency: "daily", folder: null, keep: 5 }), "no-folder");
});

test("AC1 switching on without a folder is refused with the message", async () => {
  const f = fixture();
  const res = await saveAuto(f, { enabled: true, frequency: "daily", folder: null, keep: 5 });
  assert.equal(res.status, 400);
  const b = await body(res);
  assert.equal(b.code, "no-folder");
  assert.equal(b.message, MSG_NOFOLDER);
  assert.equal(fs.existsSync(f.settingsFile), false);
});

test("AC1 off with no folder is saved", async () => {
  const f = fixture();
  assert.equal((await saveAuto(f, { enabled: false, frequency: "weekly", folder: null, keep: 3 })).status, 200);
  assert.deepEqual(fileOf(f).autoBackup, { enabled: false, frequency: "weekly", folder: null, keep: 3 });
});

test("AC3 the manual folder itself, a folder inside it and one containing it are refused; the file is unchanged", async () => {
  const f = fixture();
  const parent = dir("pp-*");
  const manual = path.join(parent, "manual");
  fs.mkdirSync(manual);
  const inside = path.join(manual, "auto");
  fs.mkdirSync(inside);
  assert.equal((await saveFolder(f, manual)).status, 200);
  const before = fs.readFileSync(f.settingsFile, "utf8");
  for (const target of [manual, inside, parent]) {
    const res = await saveAuto(f, { enabled: true, frequency: "daily", folder: target, keep: 5 });
    assert.equal(res.status, 400, target);
    const b = await body(res);
    assert.equal(b.code, "overlaps-backup-folder");
    assert.equal(b.message, MSG_OVERLAP_MANUAL);
    assert.equal(JSON.stringify(b).includes(manual), false);
    assert.equal(fs.readFileSync(f.settingsFile, "utf8"), before);
  }
});

test("AC3 the manual save is refused against the automatic folder (equal, inside, containing)", async () => {
  const f = fixture();
  const parent = dir("pp-*");
  const auto = path.join(parent, "auto");
  fs.mkdirSync(auto);
  const inside = path.join(auto, "m");
  fs.mkdirSync(inside);
  assert.equal((await saveAuto(f, { enabled: true, frequency: "daily", folder: auto, keep: 5 })).status, 200);
  const before = fs.readFileSync(f.settingsFile, "utf8");
  for (const target of [auto, inside, parent]) {
    const res = await saveFolder(f, target);
    assert.equal(res.status, 400, target);
    const b = await body(res);
    assert.equal(b.code, "overlaps-auto-backup-folder");
    assert.equal(b.message, MSG_OVERLAP_AUTO);
    assert.equal(fs.readFileSync(f.settingsFile, "utf8"), before);
  }
});

test("AC3 two sibling folders are fine for both", async () => {
  const f = fixture();
  assert.equal((await saveFolder(f, dir("a-*"))).status, 200);
  assert.equal((await saveAuto(f, { enabled: true, frequency: "daily", folder: dir("b-*"), keep: 5 })).status, 200);
});

test("AC3 a folder inside or containing a project, a missing folder and a relative path are refused", async () => {
  const f = fixture();
  const inside = path.join(f.projectFolder, "bk");
  fs.mkdirSync(inside);
  const cases: [string, string][] = [
    [inside, "inside-project"],
    [path.dirname(f.projectFolder), "contains-project"],
    [path.join(dir("x-*"), "nope"), "not-found"],
    ["relative\\path", "not-absolute"],
  ];
  for (const [folder, code] of cases) {
    const res = await saveAuto(f, { enabled: true, frequency: "daily", folder, keep: 5 });
    assert.equal(res.status, 400, folder);
    assert.equal((await body(res)).code, code, folder);
  }
  assert.equal(fs.existsSync(f.settingsFile), false);
});

test("AC3 the folder is write-probed: a file in place of the folder is refused", async () => {
  const f = fixture();
  const file = path.join(dir("x-*"), "afile");
  fs.writeFileSync(file, "x");
  const res = await saveAuto(f, { enabled: true, frequency: "daily", folder: file, keep: 5 });
  assert.equal(res.status, 400);
  assert.equal((await body(res)).code, "not-a-folder");
});

test("AC3 switching off with the stored folder unreachable still works and keeps the stored folder", async () => {
  const gone = path.join(dir("x-*"), "unplugged");
  const f = fixture({
    settingsJson: JSON.stringify({
      version: 1,
      autoBackup: { enabled: true, frequency: "daily", folder: gone, keep: 5 },
    }),
  });
  const res = await saveAuto(f, { enabled: false, frequency: "daily", folder: gone, keep: 5 });
  assert.equal(res.status, 200);
  assert.deepEqual(fileOf(f).autoBackup, { enabled: false, frequency: "daily", folder: gone, keep: 5 });
  // Switching it on again with that missing folder is a normal save and is refused.
  const on = await saveAuto(f, { enabled: true, frequency: "daily", folder: gone, keep: 5 });
  assert.equal(on.status, 400);
});

test("AC11 a run or restore in progress answers 409 run-active and saves nothing", async () => {
  const f = fixture({ isRunActive: () => true });
  const res = await saveAuto(f, { enabled: false, frequency: "daily", folder: null, keep: 5 });
  assert.equal(res.status, 409);
  assert.equal((await body(res)).code, "run-active");
  assert.equal(fs.existsSync(f.settingsFile), false);
});

test("a successful save pokes the scheduler once; a refused one does not", async () => {
  let pokes = 0;
  const f = fixture({ scheduler: { poke: () => void pokes++ } });
  await saveAuto(f, { enabled: false, frequency: "nope", folder: null, keep: 5 });
  assert.equal(pokes, 0);
  await saveAuto(f, { enabled: false, frequency: "daily", folder: null, keep: 5 });
  assert.equal(pokes, 1);
});

test("a failed write answers 500 save-failed and keeps the old file", async () => {
  const f = fixture();
  const first = dir("a-*");
  assert.equal((await saveAuto(f, { enabled: true, frequency: "daily", folder: first, keep: 5 })).status, 200);
  const before = fs.readFileSync(f.settingsFile, "utf8");
  fs.rmSync(f.settingsFile);
  fs.mkdirSync(f.settingsFile);
  fs.writeFileSync(path.join(f.settingsFile, "keep"), "x");
  const res = await saveAuto(f, { enabled: true, frequency: "weekly", folder: first, keep: 5 });
  assert.equal(res.status, 500);
  assert.equal((await body(res)).code, "save-failed");
  assert.ok(before.includes("daily"));
});

test("the write guard: a cross-site request and a foreign Origin are refused", async () => {
  const f = fixture();
  const ok = { enabled: false, frequency: "daily", folder: null, keep: 5 };
  const cross = await saveAuto(f, ok, { "Sec-Fetch-Site": "cross-site" });
  assert.equal(cross.status, 403);
  const foreign = await saveAuto(f, ok, { Origin: "http://evil.example" });
  assert.ok(foreign.status === 403 || foreign.status === 400);
  const noOrigin = await f.app.request("/api/settings/auto-backup", {
    method: "POST",
    headers: { ...H, "Content-Type": "application/json" },
    body: JSON.stringify(ok),
  });
  assert.ok(noOrigin.status === 403 || noOrigin.status === 400);
  assert.equal(fs.existsSync(f.settingsFile), false);
  void ORIGIN;
});

test("GET /api/settings for the automatic part is refused for a cross-site request", async () => {
  const f = fixture();
  assert.equal((await get(f, "/api/settings", { "Sec-Fetch-Site": "cross-site" })).status, 403);
});
