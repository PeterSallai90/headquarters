// #45 AC8: links (symlinks, junctions) are listed as "Link"; targets outside the project are refused and
// never read. Fixtures in a temp directory only. Run: node --test tests/server/files-links.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { linkTargetLooksInside } from "../../src/server/project-files.ts";
import {
  assertNoLocalPath,
  canLink,
  filesFixture,
  files as get,
  type Listing,
  listing,
  put,
  q,
} from "../helpers/files-app.ts";

const dirLinks = canLink("dir");
const fileLinks = canLink("file");
const row = (l: Listing, name: string) => l.rows.find((r) => r.name === name);

test("AC8 a link to a folder inside the project is a 'Link' row that opens and lists the target", async (t) => {
  if (!dirLinks) return t.skip("cannot create folder links here");
  const f = filesFixture((root) => put(root, "real/inner.txt", "abc"));
  fs.symlinkSync(path.join(f.root, "real"), path.join(f.root, "lnk"), "junction");
  const l = await listing(f);
  assert.deepEqual(
    l.rows.map((r) => r.name),
    ["real", "lnk"], // the link sorts with the files, after the folders
  );
  const r = row(l, "lnk");
  assert.equal(r?.type, "Link");
  assert.equal(r?.note, null);
  assert.equal(r?.opens, true);
  assert.equal(r?.size, null);
  assert.equal(typeof r?.modified, "string");
  const inside = await listing(f, q({ path: "lnk" }));
  assert.deepEqual(inside.path, ["lnk"]);
  assert.deepEqual(
    inside.rows.map((x) => x.name),
    ["inner.txt"],
  );
});

test("AC8 a link to a folder outside the project is refused: marked, not clickable, nothing read from the target", async (t) => {
  if (!dirLinks) return t.skip("cannot create folder links here");
  const f = filesFixture();
  fs.symlinkSync(f.outside, path.join(f.root, "out"), "junction");
  const statCalls: string[] = [];
  const realStat = fs.promises.stat;
  t.mock.method(fs.promises, "stat", async (p: fs.PathLike, ...rest: unknown[]) => {
    statCalls.push(String(p));
    return (realStat as (...a: unknown[]) => unknown)(p, ...rest);
  });
  const res = await get(f);
  const text = await res.text();
  const l = JSON.parse(text) as Listing;
  assert.deepEqual(row(l, "out"), {
    name: "out",
    type: "Link",
    note: "refused-link",
    opens: false,
    size: null,
    modified: null,
  });
  assertNoLocalPath(text);
  assert.ok(!text.includes("secret.txt"));
  const outsideNorm = path.resolve(f.outside).toLowerCase();
  assert.ok(
    statCalls.every((p) => !path.resolve(p).toLowerCase().startsWith(outsideNorm)),
    "stat never receives a path outside the project",
  );
});

test("AC8 opening a folder through an outside link is refused with 400", async (t) => {
  if (!dirLinks) return t.skip("cannot create folder links here");
  const f = filesFixture();
  fs.symlinkSync(f.outside, path.join(f.root, "out"), "junction");
  for (const p of ["out", "out/sub", "out\\secret.txt"]) {
    const res = await get(f, q({ path: p }));
    assert.equal(res.status, 400, p);
    const text = await res.text();
    assert.equal((JSON.parse(text) as { kind: string }).kind, "refused");
    assertNoLocalPath(text);
    assert.ok(!text.includes("secret.txt") || p.includes("secret.txt"));
  }
});

test("AC8 a link whose target cannot be resolved (dangling) is refused", async (t) => {
  if (!dirLinks) return t.skip("cannot create folder links here");
  const f = filesFixture();
  const target = path.join(f.root, "gone-target");
  fs.mkdirSync(target);
  try {
    fs.symlinkSync(target, path.join(f.root, "dangling"), "junction");
    fs.rmdirSync(target);
  } catch {
    return t.skip("cannot create a dangling link here");
  }
  const r = row(await listing(f), "dangling");
  assert.equal(r?.type, "Link");
  assert.equal(r?.note, "refused-link");
  assert.equal(r?.opens, false);
  assert.equal(r?.size, null);
  assert.equal(r?.modified, null);
});

test("AC8 a file symlink inside the project is a 'Link' with the target's size; outside is refused", async (t) => {
  if (!fileLinks) return t.skip("cannot create file symlinks here (EPERM)");
  const f = filesFixture((root) => put(root, "real.txt", "12345"));
  fs.symlinkSync(path.join(f.root, "real.txt"), path.join(f.root, "in.txt"), "file");
  fs.symlinkSync(path.join(f.outside, "secret.txt"), path.join(f.root, "out.txt"), "file");
  const l = await listing(f);
  const inside = row(l, "in.txt");
  assert.equal(inside?.type, "Link");
  assert.equal(inside?.note, null);
  assert.equal(inside?.opens, false);
  assert.equal(inside?.size, 5);
  assert.equal(typeof inside?.modified, "string");
  assert.deepEqual(row(l, "out.txt"), {
    name: "out.txt",
    type: "Link",
    note: "refused-link",
    opens: false,
    size: null,
    modified: null,
  });
});

test("AC8 many links in one folder are all listed (the resolve limit never drops rows)", async (t) => {
  if (!dirLinks) return t.skip("cannot create folder links here");
  const f = filesFixture((root) => fs.mkdirSync(path.join(root, "real")));
  for (let i = 0; i < 20; i++)
    fs.symlinkSync(path.join(f.root, "real"), path.join(f.root, `in${String(i).padStart(2, "0")}`), "junction");
  for (let i = 0; i < 20; i++)
    fs.symlinkSync(f.outside, path.join(f.root, `out${String(i).padStart(2, "0")}`), "junction");
  const l = await listing(f);
  assert.equal(l.total, 41);
  assert.equal(l.rows.filter((r) => r.note === "refused-link").length, 20);
  assert.equal(l.rows.filter((r) => r.type === "Link" && r.opens).length, 20);
});

test("AC8 linkTargetLooksInside on win32: prefixes, UNC, other drive, relative targets", () => {
  const w = path.win32;
  const root = "X:\\proj\\alpha";
  const link = "X:\\proj\\alpha\\sub\\lnk";
  const look = (target: string) => linkTargetLooksInside(root, link, target, w);
  assert.equal(look("X:\\proj\\alpha\\real"), true);
  assert.equal(look("\\\\?\\X:\\proj\\alpha\\real"), true);
  assert.equal(look("\\??\\X:\\proj\\alpha\\real"), true);
  assert.equal(look("..\\real"), true); // relative to the link's folder: X:\proj\alpha\real
  assert.equal(look("real"), true);
  assert.equal(look("..\\..\\..\\x"), false);
  assert.equal(look("X:\\proj\\alpha-old\\real"), false);
  assert.equal(look("X:\\proj"), false);
  assert.equal(look("Y:\\proj\\alpha\\real"), false);
  assert.equal(look("\\\\server\\share\\x"), false);
  assert.equal(look("\\\\?\\UNC\\server\\share\\x"), false);
  assert.equal(look("\\\\.\\C:\\x"), false);
  assert.equal(look("\\??\\UNC\\server\\share"), false);
});
