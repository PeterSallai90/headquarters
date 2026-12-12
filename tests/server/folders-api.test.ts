// #71 AC3, AC9, AC10: the folder browser's server side. Fixture folders in a temp directory only.
// Run: node --test tests/server/folders-api.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { parseBrowsePath } from "../../src/server/backup/folder-check.ts";
import { listDrives } from "../../src/server/folders.ts";
import { dir, fixture, get, json } from "../helpers/settings-app.ts";

const win = process.platform === "win32";
const q = (p: string) => `/api/folders?path=${encodeURIComponent(p)}`;
type Listing = {
  ok: boolean;
  path: string | null;
  parent: string | null;
  drives: { path: string; available: boolean }[];
  folders: string[];
  truncated: boolean;
  message?: string;
};

test("AC3 without a path: the drives, path and parent null, no folders, no-store", async () => {
  const res = await get(fixture(), "/api/folders");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const b = (await res.json()) as Listing;
  assert.equal(b.ok, true);
  assert.equal(b.path, null);
  assert.equal(b.parent, null);
  assert.deepEqual(b.folders, []);
  assert.equal(b.truncated, false);
  assert.ok(b.drives.length >= 1);
  for (const d of b.drives) {
    assert.equal(typeof d.path, "string");
    assert.equal(typeof d.available, "boolean");
  }
  if (win) assert.ok(b.drives.every((d) => /^[A-Z]:\\$/.test(d.path)));
  else assert.deepEqual(b.drives, [{ path: "/", available: true }]);
});

test("AC3 with a path: folders only, sorted, no files, parent is the folder above", async () => {
  const f = fixture();
  const root = dir("fb-*");
  for (const n of ["b", "A", "c", "Zed"]) fs.mkdirSync(path.join(root, n));
  fs.writeFileSync(path.join(root, "file.txt"), "x");
  const b = (await (await get(f, q(root))).json()) as Listing;
  assert.equal(b.ok, true);
  assert.equal(b.path, root);
  assert.equal(b.parent, path.dirname(root));
  assert.deepEqual(b.folders, ["A", "b", "c", "Zed"]);
  assert.equal(b.truncated, false);
  assert.deepEqual(b.drives, []);
});

test("AC3 links and junctions to folders are listed, links to files and broken links are not", async () => {
  const f = fixture();
  const root = dir("fb-*");
  const real = path.join(root, "real");
  fs.mkdirSync(real);
  fs.symlinkSync(real, path.join(root, "link"), win ? "junction" : "dir");
  const gone = path.join(root, "gone");
  fs.mkdirSync(gone);
  fs.symlinkSync(gone, path.join(root, "broken"), win ? "junction" : "dir");
  fs.rmdirSync(gone);
  fs.writeFileSync(path.join(root, "file.txt"), "x");
  try {
    fs.symlinkSync(path.join(root, "file.txt"), path.join(root, "filelink"), "file");
  } catch {
    // creating file links may need a privilege on Windows
  }
  const b = (await (await get(f, q(root))).json()) as Listing;
  assert.deepEqual(b.folders, ["link", "real"]);
});

test("AC3 at a root the parent is null (back to the drive list)", async () => {
  const root = path.parse(dir("fb-*")).root;
  const b = (await (await get(fixture(), q(root))).json()) as Listing;
  assert.equal(b.ok, true);
  assert.equal(b.parent, null);
});

test("AC3 a relative or empty path is refused with 400, a file or missing folder is ok:false", async () => {
  const f = fixture();
  for (const p of ["relative/path", "..", "bad\u0007path"]) {
    const res = await get(f, q(p));
    assert.equal(res.status, 400, p);
    assert.equal((await json(res)).ok, false);
  }
  const root = dir("fb-*");
  fs.writeFileSync(path.join(root, "a.txt"), "x");
  for (const p of [path.join(root, "a.txt"), path.join(root, "missing")]) {
    const res = await get(f, q(p));
    assert.ok(res.status === 200 || res.status === 400);
    const b = await json(res);
    assert.equal(b.ok, false);
    assert.equal(typeof b.message, "string");
    assert.ok(!String(b.message).includes(p));
  }
});

test("AC10 more than 2000 folders: the first 2000 and truncated", async () => {
  const root = dir("big-*");
  for (let i = 0; i < 2001; i++) fs.mkdirSync(path.join(root, `d${String(i).padStart(4, "0")}`));
  const b = (await (await get(fixture(), q(root))).json()) as Listing;
  assert.equal(b.ok, true);
  assert.equal(b.folders.length, 2000);
  assert.equal(b.truncated, true);
  assert.equal(b.folders[0], "d0000");
});

test("AC10 exactly 2000 folders is not truncated", async () => {
  const root = dir("big-*");
  for (let i = 0; i < 2000; i++) fs.mkdirSync(path.join(root, `d${i}`));
  const b = (await (await get(fixture(), q(root))).json()) as Listing;
  assert.equal(b.folders.length, 2000);
  assert.equal(b.truncated, false);
});

test("AC10 an empty folder lists nothing", async () => {
  const b = (await (await get(fixture(), q(dir("empty-*")))).json()) as Listing;
  assert.deepEqual(b.folders, []);
  assert.equal(b.ok, true);
});

test("AC10 an unreadable folder gives a plain error and still a parent", {
  skip: win || process.getuid?.() === 0,
}, async () => {
  const root = dir("unread-*");
  fs.chmodSync(root, 0o000);
  try {
    const res = await get(fixture(), q(root));
    assert.equal(res.status, 200);
    const b = (await res.json()) as Listing;
    assert.equal(b.ok, false);
    assert.equal(b.message, "This folder cannot be read.");
    assert.equal(b.parent, path.dirname(root));
    assert.equal(b.path, root);
  } finally {
    fs.chmodSync(root, 0o755);
  }
});

const enoent = () => Object.assign(new Error("nope"), { code: "ENOENT" });

test("AC9 a drive that does not answer is unavailable after about 2 s, absent drives are left out, the rest are listed; a repeat call does not probe it again", {
  timeout: 15000,
}, async () => {
  const calls: string[] = [];
  const stat = (p: string): Promise<unknown> => {
    calls.push(p);
    if (p === "Q:\\") return new Promise(() => {}); // never answers
    if (p === "R:\\") return Promise.reject(Object.assign(new Error("denied"), { code: "EACCES" }));
    if (p === "C:\\" || p === "D:\\") return Promise.resolve({});
    return Promise.reject(enoent());
  };
  const started = Date.now();
  const first = listDrives({ stat, platform: "win32" } as never);
  const second = listDrives({ stat, platform: "win32" } as never); // while Q: still hangs
  const [a, b] = (await Promise.all([first, second])) as unknown as { path: string; available: boolean }[][];
  const elapsed = Date.now() - started;
  assert.ok(elapsed >= 1500 && elapsed < 3500, `took ${elapsed} ms`);
  for (const list of [a, b]) {
    const byPath = new Map((list ?? []).map((d) => [d.path, d.available]));
    assert.equal(byPath.get("C:\\"), true);
    assert.equal(byPath.get("D:\\"), true);
    assert.equal(byPath.get("Q:\\"), false);
    assert.equal(byPath.get("R:\\"), false);
    assert.equal(byPath.has("A:\\"), false);
    assert.equal(byPath.has("Z:\\"), false);
    assert.equal(byPath.size, 4);
  }
  assert.equal(calls.filter((p) => p === "Q:\\").length, 1, "one probe per hanging drive");
  const third = (await listDrives({ stat, platform: "win32" } as never)) as unknown as { path: string }[];
  assert.ok(third.some((d) => d.path === "Q:\\"));
  assert.equal(calls.filter((p) => p === "Q:\\").length, 1, "still one probe while the first hangs");
});

test("a network (UNC) path is refused with 400 and the file system is never touched", async () => {
  let touched = 0;
  const folders = {
    listDrives: async () => [],
    listFolders: async () => {
      touched++;
      return { ok: true, folders: [], truncated: false };
    },
  };
  const f = fixture({ folders });
  const real = fs.promises.stat;
  const statCalls: string[] = [];
  (fs.promises as { stat: unknown }).stat = (p: string, ...r: unknown[]) => {
    statCalls.push(String(p));
    return (real as (...a: unknown[]) => unknown)(p, ...r);
  };
  try {
    const paths = win
      ? ["\\\\server\\share", "\\\\server\\share\\x", "//server/share"]
      : ["\\\\server\\share", "\\\\server\\share\\x"];
    for (const p of paths) {
      const res = await get(f, q(p));
      assert.equal(res.status, 400, p);
    }
  } finally {
    (fs.promises as { stat: unknown }).stat = real;
  }
  assert.equal(touched, 0);
  assert.equal(parseBrowsePath("//server/share", "win32"), null);
  assert.equal(parseBrowsePath("\\\\server\\share", "win32"), null);
  assert.ok(!statCalls.some((p) => p.includes("server")));
});

test("a cross-site request to the folder and settings reads is refused with 403", async () => {
  const f = fixture();
  for (const p of ["/api/folders", "/api/settings"]) {
    assert.equal((await get(f, p, { "Sec-Fetch-Site": "cross-site" })).status, 403, p);
    assert.equal((await get(f, p, { "Sec-Fetch-Site": "same-origin" })).status, 200, p);
    assert.equal((await get(f, p)).status, 200, p);
  }
});

test("a folder that is a project folder by its real path is refused", async () => {
  const f = fixture();
  const link = path.join(dir("fb-*"), "alias");
  fs.symlinkSync(f.projectFolder, link, win ? "junction" : "dir");
  const res = await get(f, q(link));
  assert.equal(res.status, 400);
  assert.equal((await json(res)).ok, false);
});
