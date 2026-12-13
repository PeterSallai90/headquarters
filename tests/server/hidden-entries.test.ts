// #73 owner addition: the folder browser hides entries with both the Hidden and System attributes.
// Run: node --test tests/server/hidden-entries.test.ts
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { listFolders, MAX_FOLDERS } from "../../src/server/folders.ts";
import * as attrs from "../../src/server/win-attributes.ts";

const win = process.platform === "win32";
const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "hq-hidden-")));
const mk = (...names: string[]) => {
  const d = fs.mkdtempSync(path.join(tmp, "t-"));
  for (const n of names) fs.mkdirSync(path.join(d, n));
  return d;
};
const names = (r: Awaited<ReturnType<typeof listFolders>>) => {
  assert.equal(r.ok, true);
  return r.ok ? r.folders : [];
};

test("entries the injected check marks hidden are left out, the others stay, sorted", async () => {
  const d = mk("b", "Application Data", "a", "OneDrive");
  const seen: string[] = [];
  const r = await listFolders(d, {
    hidden: (abs: string) => {
      seen.push(abs);
      return path.basename(abs) === "Application Data";
    },
  } as never);
  assert.deepEqual(names(r), ["a", "b", "OneDrive"]);
  assert.ok(
    seen.every((p) => path.dirname(p) === d),
    "the check gets the absolute path of each entry",
  );
});

test("the 2,000 cap and the truncated flag count only the entries that are kept", async () => {
  const d = mk();
  for (let i = 0; i < MAX_FOLDERS + 5; i++) fs.mkdirSync(path.join(d, `f${String(i).padStart(5, "0")}`));
  fs.mkdirSync(path.join(d, "hidden-one"));
  const r = await listFolders(d, { hidden: (abs: string) => path.basename(abs) === "hidden-one" } as never);
  assert.equal(r.ok && r.folders.length, MAX_FOLDERS);
  assert.equal(r.ok && r.truncated, true);
  assert.ok(r.ok && !r.folders.includes("hidden-one"));
});

test("a check that throws does not break the listing", async () => {
  const d = mk("a", "b");
  const r = await listFolders(d, {
    hidden: () => {
      throw new Error("boom");
    },
  } as never);
  assert.deepEqual(names(r), ["a", "b"]);
});

test("isHiddenSystemAttr needs both Hidden (0x2) and System (0x4) and refuses 0xFFFFFFFF", () => {
  const f = attrs.isHiddenSystemAttr;
  assert.equal(f(0x6), true);
  assert.equal(f(0x16), true); // directory + hidden + system
  assert.equal(f(0x400 | 0x6 | 0x10), true); // reparse point too
  assert.equal(f(0x2), false);
  assert.equal(f(0x4), false);
  assert.equal(f(0x10), false);
  assert.equal(f(0), false);
  assert.equal(f(0xffffffff), false);
});

test("loadHiddenCheck gives null on a platform that is not Windows", async () => {
  assert.equal(await attrs.loadHiddenCheck("linux"), null);
});

test("on Windows, real attributes: Hidden+System folder and junction are left out; others are listed", {
  skip: !win,
}, async () => {
  const d = mk("plain", "hiddenOnly", "systemOnly", "hs", "target");
  const attrib = (flags: string[], p: string) => execFileSync("attrib.exe", [...flags, p], { windowsHide: true });
  attrib(["+h"], path.join(d, "hiddenOnly"));
  attrib(["+s"], path.join(d, "systemOnly"));
  attrib(["+h", "+s"], path.join(d, "hs"));
  fs.symlinkSync(path.join(d, "target"), path.join(d, "linkHS"), "junction");
  fs.symlinkSync(path.join(d, "target"), path.join(d, "linkPlain"), "junction");
  attrib(["+h", "+s", "/l"], path.join(d, "linkHS"));
  const r = names(await listFolders(d));
  assert.deepEqual([...r].sort(), ["hiddenOnly", "linkPlain", "plain", "systemOnly", "target"].sort());
});

test("on Windows, the user folder does not list 'Application Data' but keeps real folders", {
  skip: !win,
}, async () => {
  const home = os.homedir();
  if (!fs.existsSync(path.join(home, "Application Data"))) return;
  const r = names(await listFolders(home));
  assert.ok(!r.includes("Application Data"));
  assert.ok(r.length > 0);
});

test("on Windows, loadHiddenCheck returns a working check", { skip: !win }, async () => {
  const check = await attrs.loadHiddenCheck("win32");
  assert.equal(typeof check, "function");
  assert.equal(check?.(tmp), false);
});

test("AC9 node:ffi is imported only in win-attributes.ts", () => {
  const root = path.resolve(import.meta.dirname, "..", "..", "src");
  const users = fs
    .readdirSync(root, { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile() && /\.(ts|tsx)$/.test(e.name))
    .map((e) => path.join(e.parentPath, e.name))
    .filter((f) => /node:ffi/.test(fs.readFileSync(f, "utf8")))
    .map((f) => path.basename(f));
  assert.deepEqual(users, ["win-attributes.ts"]);
});
