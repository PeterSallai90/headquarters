// #4 AC10: path containment. Run: node --test tests/server/project-path.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { mock, test } from "node:test";
import { isInside, normalizeRelative, resolveInRoot } from "../../src/server/project-path.ts";
import { createRegistry } from "../../src/server/registry.ts";

function reason(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    return (e as { reason?: string }).reason ?? "no-reason";
  }
  return undefined;
}

test("AC10 normalizeRelative accepts inside paths with both separators", () => {
  assert.deepEqual(normalizeRelative(""), []);
  assert.deepEqual(normalizeRelative("."), []);
  assert.deepEqual(normalizeRelative("a/b"), ["a", "b"]);
  assert.deepEqual(normalizeRelative("a\\b"), ["a", "b"]);
  assert.deepEqual(normalizeRelative("a/../b"), ["b"]);
  assert.deepEqual(normalizeRelative("./a//b/"), ["a", "b"]);
});

const outside = ["..", "../x", "a/../../x", "..\\alpha-old\\x", "..\\ALPHA\\x", "a/b/../../.."];
for (const p of outside) {
  test(`AC10 escaping path ${JSON.stringify(p)} is refused as outside`, () => {
    assert.equal(
      reason(() => normalizeRelative(p)),
      "outside",
    );
  });
}

const absolute = [
  "X:\\proj\\alpha\\x",
  "C:x",
  "D:\\x",
  "\\\\server\\share\\x",
  "//server/share",
  "\\\\?\\C:\\x",
  "\\\\.\\C:\\x",
  "/etc/x",
  "\\x",
];
for (const p of absolute) {
  test(`AC10 absolute path ${JSON.stringify(p)} is refused`, () => {
    assert.equal(
      reason(() => normalizeRelative(p)),
      "absolute",
    );
  });
}

const badName = ["a\0b", "a/CON", "a/aux.txt", "a/f.txt:s", "a/.. /x", "a/x.", "a/b?"];
for (const p of badName) {
  test(`AC10 bad name ${JSON.stringify(p)} is refused`, () => {
    assert.equal(
      reason(() => normalizeRelative(p)),
      "bad-name",
    );
  });
}

test("AC10 isInside on win32: case, prefix siblings, drives, UNC", () => {
  const w = path.win32;
  const r = "X:\\proj\\alpha";
  assert.equal(isInside(r, r, w), true);
  assert.equal(isInside(r, "x:\\PROJ\\Alpha\\f", w), true);
  assert.equal(isInside(r, "X:\\proj\\alpha-old\\f", w), false);
  assert.equal(isInside(r, "X:\\proj\\alpha-old", w), false);
  assert.equal(isInside(r, "Y:\\proj\\alpha\\f", w), false);
  assert.equal(isInside(r, "\\\\server\\share\\f", w), false);
  assert.equal(isInside(r, "X:\\proj", w), false);
  assert.equal(isInside(r, "X:\\proj\\alpha\\..foo\\f", w), true);
});

test("AC10 isInside on posix", () => {
  const p = path.posix;
  assert.equal(isInside("/proj/cozy", "/proj/cozy/a", p), true);
  assert.equal(isInside("/proj/cozy", "/proj/cozy-old/a", p), false);
  assert.equal(isInside("/proj/cozy", "/proj", p), false);
});

// Real file system
function setup() {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "hq-path-")));
  const folder = path.join(base, "root");
  const out = path.join(base, "outside");
  fs.mkdirSync(path.join(folder, "inner"), { recursive: true });
  fs.mkdirSync(out);
  fs.writeFileSync(path.join(out, "secret.txt"), "s");
  fs.mkdirSync(path.join(base, "root-old"));
  const file = path.join(base, "p.json");
  const write = (f: string) =>
    fs.writeFileSync(
      file,
      JSON.stringify([
        {
          id: "alpha",
          name: "Alpha",
          folder: f,
          repo: "o/alpha",
          defaultBranch: "main",
          run: { url: "https://example.com/" },
          translations: "none",
        },
      ]),
    );
  write(folder);
  return { base, folder, out, file, write };
}
async function reg(file: string) {
  const r = createRegistry(file);
  const s = await r.reload();
  assert.equal(s.ok, true, JSON.stringify(s));
  return r;
}
const refused = (p: Promise<string>, why: string) => assert.rejects(p, (e: { reason?: string }) => e.reason === why);

test("AC10 empty and dot give the folder itself", async () => {
  const s = setup();
  const r = await reg(s.file);
  assert.equal(await r.resolveInProject("alpha", ""), fs.realpathSync.native(s.folder));
  assert.equal(await r.resolveInProject("alpha", "."), fs.realpathSync.native(s.folder));
});

test("AC10 unknown project id is refused", async () => {
  const r = await reg(setup().file);
  await refused(r.resolveInProject("nope", "a"), "unknown-project");
});

test("AC10 an invalid registry refuses with registry-invalid", async () => {
  const f = path.join(setup().base, "bad.json");
  fs.writeFileSync(f, "[");
  const r = createRegistry(f);
  await r.reload();
  await refused(r.resolveInProject("alpha", "a"), "registry-invalid");
});

test("AC10 escapes, absolute paths and sibling-prefix folders are refused", async () => {
  const s = setup();
  const r = await reg(s.file);
  await refused(r.resolveInProject("alpha", "../outside/secret.txt"), "outside");
  await refused(r.resolveInProject("alpha", "a/../../x"), "outside");
  await refused(r.resolveInProject("alpha", "..\\root-old\\x"), "outside");
  await refused(r.resolveInProject("alpha", path.join(s.folder, "inner")), "absolute");
});

test("AC10 a not yet existing path resolves under the real root", async () => {
  const s = setup();
  const r = await reg(s.file);
  assert.equal(
    await r.resolveInProject("alpha", "new/dir/f.txt"),
    path.join(fs.realpathSync.native(s.folder), "new", "dir", "f.txt"),
  );
  assert.equal(
    await r.resolveInProject("alpha", "inner\\f.txt"),
    path.join(fs.realpathSync.native(s.folder), "inner", "f.txt"),
  );
});

test("AC10 a link or junction leading outside is refused", async () => {
  const s = setup();
  fs.symlinkSync(s.out, path.join(s.folder, "link"), "junction");
  const r = await reg(s.file);
  await refused(r.resolveInProject("alpha", "link"), "through-link");
  await refused(r.resolveInProject("alpha", "link/secret.txt"), "through-link");
  await refused(r.resolveInProject("alpha", "link/new.txt"), "through-link");
});

test("AC10 a link whose target is missing is refused, also with a path below it", async () => {
  const s = setup();
  fs.symlinkSync(path.join(s.base, "gone"), path.join(s.folder, "dj"), "junction");
  const r = await reg(s.file);
  await refused(r.resolveInProject("alpha", "dj"), "through-link");
  await refused(r.resolveInProject("alpha", "dj/x/y"), "through-link");
});

test("AC10 a link that stays inside is allowed", async () => {
  const s = setup();
  fs.symlinkSync(path.join(s.folder, "inner"), path.join(s.folder, "ok"), "junction");
  const r = await reg(s.file);
  const got = await r.resolveInProject("alpha", "ok/f.txt");
  assert.equal(got, path.join(fs.realpathSync.native(s.folder), "inner", "f.txt"));
});

test("AC10 a registered folder that is itself a junction works", async () => {
  const s = setup();
  const link = path.join(s.base, "linked-root");
  fs.symlinkSync(s.folder, link, "junction");
  s.write(link);
  const r = await reg(s.file);
  assert.equal(await r.resolveInProject("alpha", "inner/x"), path.join(fs.realpathSync.native(s.folder), "inner", "x"));
  await refused(r.resolveInProject("alpha", "../outside/secret.txt"), "outside");
});

test("AC10 Windows: a folder registered in other case still contains its paths", {
  skip: process.platform !== "win32" && "Windows only",
}, async () => {
  const s = setup();
  s.write(s.folder.toUpperCase());
  const r = await reg(s.file);
  assert.equal(await r.resolveInProject("alpha", "inner/x"), path.join(fs.realpathSync.native(s.folder), "inner", "x"));
  await refused(r.resolveInProject("alpha", "..\\ROOT-OLD\\x"), "outside");
});

const DEVICE_NAMES = [
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9].flatMap((n) => [`COM${n}`, `LPT${n}`]),
  "COM¹",
  "COM²",
  "COM³",
  "LPT¹",
  "LPT²",
  "LPT³",
  "CONIN$",
  "CONOUT$",
];

test("#23 reserved device names are refused: plain, lower case, with extension, in the middle", () => {
  for (const name of DEVICE_NAMES) {
    for (const p of [name, name.toLowerCase(), `${name}.txt`, `${name.toLowerCase()}.log`, `a/${name}/b`]) {
      assert.throws(() => normalizeRelative(p), { reason: "bad-name" }, p);
    }
  }
});

test("#23 names that only start like a device stay allowed", () => {
  for (const name of [
    "com10",
    "console",
    "lpt",
    "comx",
    "conin",
    "CONIN$x",
    "communication.txt",
    "price$list.txt",
    "a$b",
  ]) {
    assert.deepEqual(normalizeRelative(name), [name]);
  }
});

test("#23 a 5,000-segment path is checked quickly", () => {
  const p = Array.from({ length: 5000 }, (_, i) => `dir${i}`).join("/");
  const t = Date.now();
  assert.equal(normalizeRelative(p).length, 5000);
  assert.ok(Date.now() - t < 500);
});

test("#88 a next segment that exists but cannot be resolved is refused", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hq-88-"));
  try {
    fs.mkdirSync(path.join(dir, "a", "b"), { recursive: true });
    const realDir = fs.realpathSync(dir);
    const target = path.join(realDir, "a", "b");
    const realpath = fs.promises.realpath as (...a: unknown[]) => Promise<string>;
    const lstat = fs.promises.lstat as (...a: unknown[]) => Promise<fs.Stats>;
    // realpath cannot resolve a/b, and the first lstat of it wrongly says "not there".
    let lstatCalls = 0;
    const m1 = mock.method(fs.promises, "realpath", async (p: fs.PathLike, ...rest: unknown[]) => {
      if (String(p) === target) throw Object.assign(new Error("fake"), { code: "ENOENT" });
      return realpath(p, ...rest);
    });
    const m2 = mock.method(fs.promises, "lstat", async (p: fs.PathLike, ...rest: unknown[]) => {
      if (String(p) === target && lstatCalls++ === 0) throw Object.assign(new Error("fake"), { code: "ENOENT" });
      return lstat(p, ...rest);
    });
    try {
      await assert.rejects(resolveInRoot(dir, "a/b"), { reason: "check-failed" });
    } finally {
      m1.mock.restore();
      m2.mock.restore();
    }
    assert.equal(await resolveInRoot(dir, "missing/b"), path.join(realDir, "missing", "b"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("#88 a next segment whose name is too long counts as missing", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hq-88-long-"));
  try {
    fs.mkdirSync(path.join(dir, "a"), { recursive: true });
    const realDir = fs.realpathSync(dir);
    const target = path.join(realDir, "a", "b");
    const realpath = fs.promises.realpath as (...a: unknown[]) => Promise<string>;
    const lstat = fs.promises.lstat as (...a: unknown[]) => Promise<fs.Stats>;
    const tooLong = () => Object.assign(new Error("fake"), { code: "ENAMETOOLONG" });
    const m1 = mock.method(fs.promises, "realpath", async (p: fs.PathLike, ...rest: unknown[]) => {
      if (String(p) === target) throw tooLong();
      return realpath(p, ...rest);
    });
    const m2 = mock.method(fs.promises, "lstat", async (p: fs.PathLike, ...rest: unknown[]) => {
      if (String(p) === target) throw tooLong();
      return lstat(p, ...rest);
    });
    try {
      assert.equal(await resolveInRoot(dir, "a/b"), target);
    } finally {
      m1.mock.restore();
      m2.mock.restore();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
