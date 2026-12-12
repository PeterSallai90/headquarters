// #71 AC1, 4-8, 11-15: the settings routes. Fixture folders in a temp directory only.
// Run: node --test tests/server/settings-api.test.ts
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { ROOT, SETTINGS_FILE } from "../../src/server/config.ts";
import { isPagePath } from "../../src/server/pages.ts";
import { dir, fixture, get, H, json, ORIGIN, save, saveFolder } from "../helpers/settings-app.ts";

const win = process.platform === "win32";

test("AC1 /settings is a page path", () => {
  assert.equal(isPagePath("/settings"), true);
  assert.equal(isPagePath("/settings/"), false);
  assert.equal(isPagePath("/settings/x"), false);
});

test("AC5 the settings file is config/local/settings.json and is gitignored", () => {
  assert.equal(path.relative(ROOT, SETTINGS_FILE).split(path.sep).join("/"), "config/local/settings.json");
  execFileSync("git", ["check-ignore", "-q", "config/local/settings.json"], { cwd: ROOT });
});

test("AC2/AC14 nothing saved: not set, no notice, no-store", async () => {
  const f = fixture();
  const res = await get(f, "/api/settings");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const b = await json(res);
  assert.equal(b.backupFolder, null);
  assert.equal(b.notice, null);
  assert.equal(b.problem, null);
  assert.deepEqual(b.warnings, []);
});

test("AC5/AC14 a valid folder is saved as its real path, in the documented file shape, and survives a restart", async () => {
  const f = fixture();
  const target = dir("target-*");
  const res = await saveFolder(f, target);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const b = await json(res);
  assert.equal(b.ok, true);
  assert.equal(b.backupFolder, fs.realpathSync.native(target));
  assert.ok(Array.isArray(b.warnings));
  assert.deepEqual(JSON.parse(fs.readFileSync(f.settingsFile, "utf8")), {
    version: 1,
    backup: { folder: fs.realpathSync.native(target) },
  });
  const again = fixture({ settingsJson: fs.readFileSync(f.settingsFile, "utf8") });
  assert.equal((await json(await get(again, "/api/settings"))).backupFolder, fs.realpathSync.native(target));
  assert.deepEqual(fs.readdirSync(target), [], "no test file left in the folder");
});

test("AC4 a typed path with .. or a trailing separator saves the real path", async () => {
  const f = fixture();
  const target = dir("typed-*");
  const sub = path.join(target, "sub");
  fs.mkdirSync(sub);
  const real = fs.realpathSync.native(target);
  const typed = `${sub}${path.sep}..${path.sep}`;
  const b = await json(await saveFolder(f, typed));
  assert.equal(b.ok, true);
  assert.equal(b.backupFolder, real);
});

test("AC7 a folder on the same drive as a project is saved with a warning that names the project", async () => {
  const f = fixture();
  const b = await json(await saveFolder(f, dir("same-*")));
  assert.equal(b.ok, true);
  const warnings = b.warnings as string[];
  assert.equal(warnings.length, 1);
  assert.match(warnings[0] ?? "", /Story/);
  assert.match(warnings[0] ?? "", /same drive/i);
  assert.ok(!(warnings[0] ?? "").includes(f.projectFolder));
  // the next GET shows the same warning
  assert.deepEqual((await json(await get(f, "/api/settings"))).warnings, warnings);
});

const lexical: [string, string][] = [
  ["relative", "some/relative"],
  ["empty", ""],
  ["control character", `${base()}\u0007x`],
  ["too long", `${base()}${path.sep}${"a".repeat(1100)}`],
];
function base() {
  return dir("lex-*");
}
if (win) {
  lexical.push(
    ["drive-relative", "C:x"],
    ["device path ?", "\\\\?\\C:\\x"],
    ["device path .", "\\\\.\\x"],
    ["UNC without share", "\\\\"],
  );
}

for (const [name, input] of lexical) {
  test(`AC6 refused (not-absolute): ${name}`, async () => {
    const f = fixture();
    const res = await saveFolder(f, input);
    assert.equal(res.status, 400);
    const b = await json(res);
    assert.equal(b.ok, false);
    assert.equal(b.code, "not-absolute");
    assert.equal(typeof b.message, "string");
    assert.equal(fs.existsSync(f.settingsFile), false);
  });
}

test("AC6 refused: not found, and not a folder", async () => {
  const f = fixture();
  const holder = dir("nf-*");
  const file = path.join(holder, "a.txt");
  fs.writeFileSync(file, "x");
  for (const [input, code] of [
    [path.join(holder, "missing"), "not-found"],
    [file, "not-a-folder"],
  ] as const) {
    const res = await saveFolder(f, input);
    assert.equal(res.status, 400);
    const b = await json(res);
    assert.equal(b.code, code);
    assert.ok(!String(b.message).includes(input), "the message does not echo the input");
  }
  assert.equal(fs.existsSync(f.settingsFile), false);
});

test("AC6 refused: equal to, inside, or containing a managed project", async () => {
  const f = fixture();
  const inner = path.join(f.projectFolder, "backups");
  fs.mkdirSync(inner);
  const cases: [string, string][] = [
    [f.projectFolder, "inside-project"],
    [inner, "inside-project"],
    [path.dirname(f.projectFolder), "contains-project"],
  ];
  for (const [input, code] of cases) {
    const res = await saveFolder(f, input);
    assert.equal(res.status, 400, input);
    const b = await json(res);
    assert.equal(b.code, code, input);
    assert.match(String(b.message), /Story/, "names the project by display name");
    assert.ok(!JSON.stringify(b).includes(f.projectFolder.replaceAll("\\", "\\\\")), "no project path");
    assert.ok(!JSON.stringify(b).includes(f.projectFolder));
  }
  assert.equal(fs.existsSync(f.settingsFile), false);
  assert.deepEqual(fs.readdirSync(inner), [], "no probe file left");
});

test("AC6 refused: inside or containing the Headquarters repository", async () => {
  const f = fixture();
  const real = fs.realpathSync.native(ROOT);
  for (const [input, code] of [
    [real, "inside-headquarters"],
    [path.join(real, "src"), "inside-headquarters"],
    [path.dirname(real), "contains-headquarters"],
  ] as const) {
    const res = await saveFolder(f, input);
    assert.equal(res.status, 400, input);
    assert.equal((await json(res)).code, code, input);
  }
  assert.equal(fs.existsSync(f.settingsFile), false);
});

test("AC6 a sibling folder with a shared name prefix is not treated as inside a project", async () => {
  const f = fixture();
  const sibling = `${f.projectFolder}-backup`;
  fs.mkdirSync(sibling);
  const res = await saveFolder(f, sibling);
  assert.equal(res.status, 200);
});

test("AC6 refused: not writable (probe), nothing saved", { skip: win || process.getuid?.() === 0 }, async () => {
  const f = fixture();
  const ro = dir("ro-*");
  fs.chmodSync(ro, 0o555);
  try {
    const res = await saveFolder(f, ro);
    assert.equal(res.status, 400);
    assert.equal((await json(res)).code, "not-writable");
    assert.equal(fs.existsSync(f.settingsFile), false);
  } finally {
    fs.chmodSync(ro, 0o755);
  }
});

test("AC6 a failed save keeps the old setting", async () => {
  const f = fixture();
  const good = dir("keep-*");
  await saveFolder(f, good);
  const before = fs.readFileSync(f.settingsFile, "utf8");
  const res = await saveFolder(f, path.join(good, "missing"));
  assert.equal(res.status, 400);
  assert.equal(fs.readFileSync(f.settingsFile, "utf8"), before);
});

test("AC5 a write that fails answers 500 save-failed and leaves no temp file", async () => {
  const f = fixture();
  // a directory where the file should be makes the final rename fail
  fs.mkdirSync(f.settingsFile, { recursive: true });
  fs.writeFileSync(path.join(f.settingsFile, "keep.txt"), "x");
  const res = await saveFolder(f, dir("sf-*"));
  assert.equal(res.status, 500);
  const b = await json(res);
  assert.equal(b.code, "save-failed");
  assert.equal(b.ok, false);
  assert.deepEqual(fs.readdirSync(path.dirname(f.settingsFile)), ["settings.json"]);
  assert.deepEqual(fs.readdirSync(f.settingsFile), ["keep.txt"]);
});

test("AC12 an active backup run refuses the save with 409 run-active and saves nothing", async () => {
  const f = fixture({ isRunActive: () => true });
  const res = await saveFolder(f, dir("run-*"));
  assert.equal(res.status, 409);
  const b = await json(res);
  assert.equal(b.code, "run-active");
  assert.equal(b.message, "A backup is running. Try again when it has finished.");
  assert.equal(fs.existsSync(f.settingsFile), false);
});

test("AC12 without a wired run the save goes through", async () => {
  const f = fixture();
  assert.equal((await saveFolder(f, dir("norun-*"))).status, 200);
});

test("AC13 an unreadable registry refuses the save and the settings page still answers", async () => {
  const f = fixture({ registryText: "not json {" });
  const res = await saveFolder(f, dir("badreg-*"));
  assert.equal(res.status, 400);
  assert.equal((await json(res)).code, "registry-invalid");
  assert.equal(fs.existsSync(f.settingsFile), false);
  const g = await get(f, "/api/settings");
  assert.equal(g.status, 200);
  assert.equal((await json(g)).problem, null);
  assert.equal((await get(f, "/settings")).status, 200);
});

test("AC13 a saved folder that has since gone is reported as a problem, not an error", async () => {
  const gone = dir("gone-*");
  const f = fixture({ settingsJson: JSON.stringify({ version: 1, backup: { folder: gone } }) });
  fs.rmSync(gone, { recursive: true });
  const res = await get(f, "/api/settings");
  assert.equal(res.status, 200);
  const b = await json(res);
  assert.equal(b.backupFolder, gone);
  assert.equal(typeof b.problem, "string");
});

test("AC14 invalid JSON, wrong shape and an unreadable file show not set plus a notice, never a 500", async () => {
  const cases = ["{ nope", JSON.stringify({ version: 1, backup: { folder: 5 } }), JSON.stringify([1, 2]), ""];
  for (const text of cases) {
    const f = fixture({ settingsJson: text });
    const res = await get(f, "/api/settings");
    assert.equal(res.status, 200, text);
    const b = await json(res);
    assert.equal(b.backupFolder, null, text);
    assert.equal(b.notice, "The settings file could not be read; the backup folder is not set.", text);
  }
  const f = fixture();
  fs.mkdirSync(f.settingsFile, { recursive: true }); // unreadable as a file
  const res = await get(f, "/api/settings");
  assert.equal(res.status, 200);
  assert.equal((await json(res)).backupFolder, null);
  assert.equal(typeof (await json(await get(f, "/api/settings"))).notice, "string");
});

test("AC14 saving over an unreadable settings file replaces it", async () => {
  const f = fixture({ settingsJson: "{ nope" });
  const target = dir("over-*");
  assert.equal((await saveFolder(f, target)).status, 200);
  const b = await json(await get(f, "/api/settings"));
  assert.equal(b.backupFolder, fs.realpathSync.native(target));
  assert.equal(b.notice, null);
});

test("AC5 unknown keys in the file are dropped on write", async () => {
  const f = fixture({ settingsJson: JSON.stringify({ version: 1, backup: { folder: null, extra: 1 }, other: true }) });
  await saveFolder(f, dir("keys-*"));
  const written = JSON.parse(fs.readFileSync(f.settingsFile, "utf8"));
  assert.deepEqual(Object.keys(written).sort(), ["backup", "version"]);
  assert.deepEqual(Object.keys(written.backup), ["folder"]);
});

test("AC11 no answer of the settings routes contains a registered project folder path", async () => {
  const f = fixture({ projects: 2 });
  const answers: string[] = [];
  const take = async (res: Response) => answers.push(await res.text());
  await take(await get(f, "/api/settings"));
  await take(await saveFolder(f, f.projectFolders[0] ?? ""));
  await take(await saveFolder(f, path.dirname(f.projectFolders[0] ?? "")));
  await take(await saveFolder(f, dir("ok-*")));
  await take(await get(f, "/api/settings"));
  await take(await saveFolder(f, 5));
  await take(await get(f, `/api/folders?path=${encodeURIComponent(path.dirname(f.projectFolders[0] ?? ""))}`));
  await take(await get(f, `/api/folders?path=${encodeURIComponent(f.projectFolders[0] ?? "")}`));
  for (const p of f.projectFolders) {
    for (const text of answers) {
      assert.ok(!text.includes(p), `answer leaks ${p}`);
      assert.ok(!text.includes(p.replaceAll("\\", "\\\\")), "answer leaks escaped project path");
    }
  }
  assert.ok(!answers.some((t) => t.includes(f.settingsFile) || t.includes(f.registryFile)));
});

test("AC15 write guard: no Origin 403, form content type 415, extra key 400, wrong type 400", async () => {
  const f = fixture();
  const target = dir("g-*");
  const noOrigin = await f.app.request("/api/settings/backup-folder", {
    method: "POST",
    headers: { ...H, "Content-Type": "application/json" },
    body: JSON.stringify({ folder: target }),
  });
  assert.equal(noOrigin.status, 403);
  const form = await f.app.request("/api/settings/backup-folder", {
    method: "POST",
    headers: { ...H, Origin: ORIGIN, "Content-Type": "application/x-www-form-urlencoded" },
    body: `folder=${encodeURIComponent(target)}`,
  });
  assert.equal(form.status, 415);
  assert.equal((await save(f, { folder: target, extra: 1 })).status, 400);
  assert.equal((await save(f, {})).status, 400);
  assert.equal((await saveFolder(f, 5)).status, 400);
  assert.equal((await save(f, "not json")).status, 400);
  assert.equal(fs.existsSync(f.settingsFile), false);
});

test("AC15 a bad Host is refused on all three routes", async () => {
  const f = fixture();
  for (const p of ["/api/settings", "/api/folders"]) {
    assert.equal((await f.app.request(p, { headers: { Host: "evil.example" } })).status, 403);
  }
  const post = await f.app.request("/api/settings/backup-folder", {
    method: "POST",
    headers: { Host: "evil.example", Origin: ORIGIN, "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(post.status, 403);
});

test("AC15 methods not listed answer 404", async () => {
  const f = fixture();
  for (const p of ["/api/settings", "/api/settings/backup-folder", "/api/folders", "/api/settings/other"]) {
    for (const method of ["PUT", "DELETE", "PATCH"]) {
      const res = await f.app.request(p, { method, headers: { ...H, Origin: ORIGIN } });
      assert.equal(res.status, 404, `${method} ${p}`);
    }
  }
  assert.equal(
    (await f.app.request("/api/settings", { method: "POST", headers: { ...H, Origin: ORIGIN } })).status,
    404,
  );
  assert.equal(
    (await f.app.request("/api/folders", { method: "POST", headers: { ...H, Origin: ORIGIN } })).status,
    404,
  );
  assert.equal((await get(f, "/api/settings/backup-folder")).status, 404);
});

test("a stored folder inside a project gives backupFolder null plus the problem, no project path", async () => {
  const f = fixture();
  const inner = path.join(f.projectFolder, "inner");
  fs.mkdirSync(inner);
  fs.mkdirSync(path.dirname(f.settingsFile), { recursive: true });
  fs.writeFileSync(f.settingsFile, JSON.stringify({ version: 1, backup: { folder: inner } }));
  const text = await (await get(f, "/api/settings")).text();
  const b = JSON.parse(text) as Record<string, unknown>;
  assert.equal(b.backupFolder, null);
  assert.match(String(b.problem), /Story/);
  assert.ok(!text.includes(f.projectFolder));
});
