// #45: GET /api/projects/:id/files. Fixture folders and a registry file in a temp directory only.
// Run: node --test tests/server/files-api.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { isPagePath } from "../../src/server/pages.ts";
import {
  assertNoLocalPath,
  filesFixture,
  files as get,
  H,
  type Listing,
  listing,
  put,
  q,
  refusalMessage,
  snapshot,
} from "../helpers/files-app.ts";

const win = process.platform === "win32";
const logged: string[] = [];
before(() => {
  for (const level of ["error", "warn", "log", "info"] as const) {
    console[level] = (...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    };
  }
});

const names = (l: Listing) => l.rows.map((r) => r.name);

test("AC1 folders come first, then files, each group sorted by name case-insensitively", async () => {
  const f = filesFixture((root) => {
    for (const d of ["Zeta", "alpha", "Beta"]) fs.mkdirSync(path.join(root, d));
    put(root, "b.txt", "hello");
    put(root, "A.txt");
    put(root, "c.png");
    put(root, "d.bin");
  });
  const res = await get(f);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const l = (await res.json()) as Listing;
  assert.equal(l.ok, true);
  assert.deepEqual(l.project, { id: "alpha", name: "Alpha" });
  assert.deepEqual(l.path, []);
  assert.equal(l.hidden, false);
  assert.equal(l.total, 7);
  assert.equal(l.page, 1);
  assert.equal(l.pageCount, 1);
  assert.equal(l.pageSize, 500);
  assert.deepEqual(names(l), ["alpha", "Beta", "Zeta", "A.txt", "b.txt", "c.png", "d.bin"]);
});

test("AC1/AC3 each row has type, size, date and opens; folders have no size", async () => {
  const f = filesFixture((root) => {
    fs.mkdirSync(path.join(root, "story"));
    put(root, "b.txt", "hello");
    put(root, "c.png");
    put(root, "d.bin");
  });
  const rows = Object.fromEntries((await listing(f)).rows.map((r) => [r.name, r]));
  assert.deepEqual(
    { ...rows.story, modified: typeof rows.story?.modified },
    { name: "story", type: "Folder", note: null, opens: true, size: null, modified: "string" },
  );
  assert.equal(rows["b.txt"]?.type, "Text");
  assert.equal(rows["b.txt"]?.size, 5);
  assert.equal(rows["b.txt"]?.opens, false);
  assert.equal(rows["b.txt"]?.note, null);
  assert.equal(rows["c.png"]?.type, "Image");
  assert.equal(rows["d.bin"]?.type, "Other");
  for (const r of Object.values(rows)) {
    assert.ok(Math.abs(new Date(r.modified as string).getTime() - Date.now()) < 3600_000, "a recent ISO date");
    assert.match(r.modified as string, /^\d{4}-\d{2}-\d{2}T.*Z$/);
  }
});

test("AC2 a sub folder is listed through ?path= (both separators) and the answer carries clean segments", async () => {
  const f = filesFixture((root) => {
    put(root, "story/en/intro.ink", "x");
    put(root, "story/hu/x.txt", "x");
  });
  for (const p of ["story/en", "story\\en", "./story//en/"]) {
    const l = await listing(f, q({ path: p }));
    assert.deepEqual(l.path, ["story", "en"], p);
    assert.deepEqual(names(l), ["intro.ink"]);
  }
});

test("AC4 refused paths give 400 with the PathRefusedError message and no local path", async () => {
  const f = filesFixture((root) => put(root, "a/x.txt"));
  const bad = [
    "..",
    "../x",
    "a/../../x",
    "C:\\x",
    "C:x",
    "\\\\server\\share",
    "//server/share",
    "\\\\?\\C:\\x",
    "a:b",
    "NUL",
    "CON",
    "aux.txt",
    "a/CON",
    "/etc",
  ];
  for (const p of bad) {
    const res = await get(f, q({ path: p }));
    assert.equal(res.status, 400, p);
    const text = await res.text();
    const b = JSON.parse(text) as { ok: boolean; kind: string; message: string };
    assert.equal(b.ok, false);
    assert.equal(b.kind, "refused");
    assert.equal(b.message, await refusalMessage(f, p), p);
    assertNoLocalPath(text, `answer for ${p}`);
  }
});

test("AC4 a path of more than 1,000 characters is refused as too long", async () => {
  const f = filesFixture();
  const res = await get(f, q({ path: "a".repeat(1001) }));
  assert.equal(res.status, 400);
  const b = (await res.json()) as { kind: string; message: string };
  assert.equal(b.kind, "refused");
  assert.equal(b.message, "The path is too long.");
  assert.equal((await get(f, q({ path: "a".repeat(1000) }))).status, 200); // not refused; just not found
});

test("AC4 an unexpected fs error answers 500, logs only the code and shows no path", async () => {
  const f = filesFixture((root) => put(root, "x.txt"), {
    registry: (real) => ({
      ...real,
      resolveInProject: async (id: string, rel: string) => {
        if (rel === "") return real.resolveInProject(id, rel);
        const e = new Error(`EIO: i/o error, scandir '${f.root}'`) as NodeJS.ErrnoException;
        e.code = "EIO";
        throw e;
      },
    }),
  });
  const res = await get(f, q({ path: "x" }));
  assert.equal(res.status, 500);
  const text = await res.text();
  assert.match(text, /Internal error/);
  assertNoLocalPath(text, "500 body");
  assert.ok(
    logged.some((l) => l.includes("Files listing failed (EIO)")),
    "a log line with the code only",
  );
  assert.ok(
    logged.every((l) => !l.includes("i/o error")),
    "no fs message in the log",
  );
});

test("AC5 only the .git folder is hidden by default; the switch shows it as a normal folder", async () => {
  const f = filesFixture((root) => {
    fs.mkdirSync(path.join(root, ".git"));
    fs.mkdirSync(path.join(root, ".github"));
    put(root, ".env");
    put(root, ".gitignore");
    put(root, "readme.md");
  });
  const off = await listing(f);
  assert.equal(off.hidden, false);
  assert.deepEqual(names(off), [".github", ".env", ".gitignore", "readme.md"]);
  assert.equal(off.total, 4);
  const on = await listing(f, "?hidden=1");
  assert.equal(on.hidden, true);
  assert.deepEqual(names(on), [".git", ".github", ".env", ".gitignore", "readme.md"]);
  assert.deepEqual(on.rows[0], { ...on.rows[0], type: "Folder", opens: true, size: null, note: null });
  assert.equal(on.total, 5);
});

test("AC5 a .git that is a file (worktree) is shown even when hidden is off", async () => {
  const f = filesFixture((root) => put(root, "sub/.git", "gitdir: elsewhere"));
  assert.deepEqual(names(await listing(f, q({ path: "sub" }))), [".git"]);
});

test("AC6 an empty folder gives total 0 and no rows; a folder with only .git is empty until the switch is on", async () => {
  const f = filesFixture((root) => {
    fs.mkdirSync(path.join(root, "empty"));
    fs.mkdirSync(path.join(root, "only-git", ".git"), { recursive: true });
  });
  const e = await listing(f, q({ path: "empty" }));
  assert.equal(e.ok, true);
  assert.equal(e.total, 0);
  assert.deepEqual(e.rows, []);
  assert.equal(e.pageCount, 1);
  assert.equal((await listing(f, q({ path: "only-git" }))).total, 0);
  assert.equal((await listing(f, q({ path: "only-git", hidden: "1" }))).total, 1);
});

test("AC9 an entry whose lstat fails is a row 'unreadable' and the other rows are still listed", async (t) => {
  const f = filesFixture((root) => {
    put(root, "a.txt", "aa");
    put(root, "bad.txt", "bbb");
    put(root, "c.txt", "c");
  });
  const real = fs.promises.lstat;
  t.mock.method(fs.promises, "lstat", async (p: fs.PathLike, ...rest: unknown[]) => {
    if (path.basename(String(p)) === "bad.txt") {
      const e = new Error(`EACCES: permission denied, lstat '${String(p)}'`) as NodeJS.ErrnoException;
      e.code = "EACCES";
      throw e;
    }
    return (real as (...a: unknown[]) => unknown)(p, ...rest);
  });
  const res = await get(f);
  assert.equal(res.status, 200);
  const text = await res.text();
  assertNoLocalPath(text, "listing");
  const l = JSON.parse(text) as Listing;
  assert.deepEqual(names(l), ["a.txt", "bad.txt", "c.txt"]);
  const bad = l.rows[1];
  assert.equal(bad?.note, "unreadable");
  assert.equal(bad?.size, null);
  assert.equal(bad?.modified, null);
  assert.equal(bad?.opens, false);
  assert.equal(l.rows[0]?.size, 2);
  assert.equal(l.rows[2]?.size, 1);
});

test("AC9 a file that vanished after listing is a row 'unreadable' (ENOENT from lstat)", async (t) => {
  const f = filesFixture((root) => {
    put(root, "a.txt");
    put(root, "gone.txt");
  });
  const real = fs.promises.lstat;
  t.mock.method(fs.promises, "lstat", async (p: fs.PathLike, ...rest: unknown[]) => {
    if (path.basename(String(p)) === "gone.txt") {
      const e = new Error("ENOENT") as NodeJS.ErrnoException;
      e.code = "ENOENT";
      throw e;
    }
    return (real as (...a: unknown[]) => unknown)(p, ...rest);
  });
  const l = await listing(f);
  assert.equal(l.rows.find((r) => r.name === "gone.txt")?.note, "unreadable");
  assert.equal(l.rows.find((r) => r.name === "a.txt")?.note, null);
});

test("AC9 a name resolveInProject would refuse is 'Not available', not clickable, and never reaches lstat", async (t) => {
  const bad = ["bad.", "CON", "aux.txt", "trailing "];
  const made: string[] = [];
  const f = filesFixture((root) => {
    put(root, "fine.txt");
    for (const n of bad) {
      try {
        // On Windows the extended prefix is the only way to create such names.
        const abs = win ? `\\\\?\\${path.join(root, n)}` : path.join(root, n);
        if (n === "CON") fs.mkdirSync(abs);
        else fs.writeFileSync(abs, "x");
        made.push(n);
      } catch {
        // not creatable here
      }
    }
  });
  if (made.length === 0) return t.skip("this file system cannot hold such names");
  const real = fs.promises.lstat;
  const seen: string[] = [];
  t.mock.method(fs.promises, "lstat", async (p: fs.PathLike, ...rest: unknown[]) => {
    seen.push(path.basename(String(p)));
    return (real as (...a: unknown[]) => unknown)(p, ...rest);
  });
  const l = await listing(f);
  for (const n of made) {
    const row = l.rows.find((r) => r.name === n);
    assert.ok(row, `${n} is listed`);
    assert.equal(row?.note, "not-available", n);
    assert.equal(row?.opens, false, n);
    assert.equal(row?.size, null, n);
    assert.equal(row?.modified, null, n);
    assert.ok(!seen.includes(n), `${n} is never passed to lstat`);
  }
  assert.equal(l.rows.find((r) => r.name === "fine.txt")?.note, null);
});

test("AC9 POSIX: an unreadable sub folder is a row; listing it gives 'unreadable'", async (t) => {
  if (win || process.getuid?.() === 0) return t.skip("needs POSIX permissions and a non-root user");
  const f = filesFixture((root) => {
    put(root, "open/x.txt");
    fs.mkdirSync(path.join(root, "locked"));
  });
  fs.chmodSync(path.join(f.root, "locked"), 0);
  try {
    const l = await listing(f);
    assert.deepEqual(names(l), ["locked", "open"]);
    const res = await get(f, q({ path: "locked" }));
    assert.equal(res.status, 200);
    const b = (await res.json()) as { ok: boolean; kind: string; message: string };
    assert.deepEqual(b, { ok: false, kind: "unreadable", message: "This folder cannot be read." });
  } finally {
    fs.chmodSync(path.join(f.root, "locked"), 0o700);
  }
});

test("AC10 unknown id, invalid id and a missing project folder give 404 plain text without echo or path", async () => {
  const f = filesFixture();
  for (const id of ["nope", "a.b", "x".repeat(101)]) {
    const res = await get(f, "", id);
    assert.equal(res.status, 404, id);
    assert.match(res.headers.get("content-type") ?? "", /text\/plain/);
    const text = await res.text();
    assert.ok(!text.includes(id) || id.length < 5, "no echo of the id");
    assertNoLocalPath(text);
  }
  const gone = filesFixture(() => {}, { folderMissing: true });
  const res = await get(gone);
  assert.equal(res.status, 404);
  assertNoLocalPath(await res.text());
});

test("AC10 an invalid registry answers 200 kind 'registry' with a message and no rows", async () => {
  const f = filesFixture(() => {}, { registryText: "{ not json" });
  const res = await get(f);
  assert.equal(res.status, 200);
  const b = (await res.json()) as { ok: boolean; kind: string; message: string; problems: string[]; rows?: unknown };
  assert.equal(b.ok, false);
  assert.equal(b.kind, "registry");
  assert.equal(typeof b.message, "string");
  assert.ok(Array.isArray(b.problems));
  assert.equal(b.rows, undefined);
});

test("AC10 a path that does not exist, or is a file, gives 200 'not-found' with the plain sentence", async () => {
  const f = filesFixture((root) => put(root, "a.txt"));
  for (const p of ["missing", "a.txt", "a.txt/deeper", "missing/deeper"]) {
    const res = await get(f, q({ path: p }));
    assert.equal(res.status, 200, p);
    const text = await res.text();
    assert.deepEqual(JSON.parse(text), { ok: false, kind: "not-found", message: "This folder was not found." }, p);
    assertNoLocalPath(text);
  }
});

test("AC11 POST, PUT, PATCH and DELETE give 404 and the project folder is unchanged", async () => {
  const f = filesFixture((root) => {
    put(root, "a.txt", "aaa");
    put(root, "d/b.txt", "b");
  });
  const before = snapshot(f.root);
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    const res = await f.app.request(`/api/projects/alpha/files`, {
      method,
      headers: { ...H, Origin: `http://127.0.0.1:5195` },
    });
    assert.equal(res.status, 404, method);
  }
  await listing(f);
  await listing(f, q({ path: "d" }));
  await listing(f, "?hidden=1&page=3");
  assert.deepEqual(snapshot(f.root), before);
});

test("AC11 a cross-site request is refused with 403", async () => {
  const f = filesFixture();
  const res = await get(f, "", "alpha", { "Sec-Fetch-Site": "cross-site" });
  assert.equal(res.status, 403);
});

test("AC11 a file name is data only: the listing does not read file contents", async (t) => {
  const f = filesFixture((root) => put(root, "a.txt", "content"));
  const spies = ["readFile", "open", "createReadStream"].filter(
    (n) => typeof (fs.promises as Record<string, unknown>)[n] === "function",
  );
  const calls: string[] = [];
  const inside = (p: unknown): boolean => {
    if (typeof p !== "string" && !(p instanceof URL) && !Buffer.isBuffer(p)) return false;
    const abs = path.resolve(p instanceof URL ? fileURLToPath(p) : String(p));
    const rel = path.relative(path.resolve(f.root), abs);
    return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
  };
  const target = fs.promises as unknown as Record<string, (...a: unknown[]) => unknown>;
  for (const n of spies) {
    const original = target[n]!;
    // Only reads inside the project folder count; others (the registry file) pass through.
    t.mock.method(target, n, function (this: unknown, ...a: unknown[]) {
      if (inside(a[0])) {
        calls.push(n);
        throw new Error("must not be called");
      }
      return original.apply(this, a);
    });
  }
  const l = await listing(f);
  assert.equal(l.rows.length, 1);
  assert.deepEqual(calls, []);
});

test("AC12 Hungarian names round-trip through the API and the address", async () => {
  const f = filesFixture((root) => {
    put(root, "Ő mappa/árvíztűrő tükörfúrógép.txt", "x");
    put(root, "a+b c/plus.txt", "x");
  });
  const top = await listing(f);
  assert.deepEqual(names(top), ["a+b c", "Ő mappa"]);
  const hu = await listing(f, q({ path: "Ő mappa" }));
  assert.deepEqual(hu.path, ["Ő mappa"]);
  assert.deepEqual(names(hu), ["árvíztűrő tükörfúrógép.txt"]);
  const plus = await listing(f, q({ path: "a+b c" }));
  assert.deepEqual(plus.path, ["a+b c"]);
  assert.deepEqual(names(plus), ["plus.txt"]);
});

test("AC12 POSIX: a name with markup is returned as plain text", async (t) => {
  if (win) return t.skip("Windows refuses < and > in names");
  const f = filesFixture((root) => put(root, "<img src=x onerror=alert(1)>.txt"));
  const l = await listing(f);
  assert.equal(l.rows[0]?.name, "<img src=x onerror=alert(1)>.txt");
});

test("AC2 the files page path is a page; deeper paths and dotted ids are not", () => {
  assert.equal(isPagePath("/projects/a/files"), true);
  assert.equal(isPagePath("/projects/A_b-1/files"), true);
  assert.equal(isPagePath(`/projects/${"x".repeat(100)}/files`), true);
  for (const p of [
    "/projects/a/files/",
    "/projects/a/files/y",
    "/projects/x.y/files",
    `/projects/${"x".repeat(101)}/files`,
    "/projects//files",
  ]) {
    assert.equal(isPagePath(p), false, p);
  }
});

test("AC4 no log line of the whole file holds a local path", () => {
  for (const line of logged) assertNoLocalPath(line, "log line");
});
