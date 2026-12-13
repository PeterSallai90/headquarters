// #46: POST /api/projects/:id/open with a fake launcher. Fixture folders and a registry file in a temp
// directory only; no real program starts. Run: node --test tests/server/open-api.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { before, test } from "node:test";
import { H } from "../helpers/files-app.ts";
import {
  assertNoLocalPath,
  canLink,
  fakeLauncher,
  ORIGIN,
  openFixture,
  openPath,
  post,
  put,
  refusalMessage,
  snapshot,
} from "../helpers/open-app.ts";

const win = process.platform === "win32";
const logged: string[] = [];
const answers: string[] = [];
before(() => {
  for (const level of ["error", "warn", "log", "info"] as const) {
    console[level] = (...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    };
  }
});
async function read(res: Response) {
  const text = await res.text();
  answers.push(text);
  try {
    return JSON.parse(text) as { ok: boolean; name?: string; code?: string; message?: string };
  } catch {
    return { ok: false, message: text } as { ok: boolean; name?: string; code?: string; message?: string };
  }
}
const TYPE_MSG = "This file type cannot be opened from here.";

test("AC2 an allowed file is opened with its real absolute path and the answer names it", async () => {
  const f = openFixture((root) => put(root, "Assets/cover.png"));
  const res = await openPath(f, "Assets/cover.png");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.deepEqual(await read(res), { ok: true, name: "cover.png" });
  assert.deepEqual(f.launcher.calls, [path.join(f.root, "Assets", "cover.png")]);
});

test("AC2 a folder is opened (the file explorer gets that folder)", async () => {
  const f = openFixture((root) => fs.mkdirSync(path.join(root, "Assets", "sub"), { recursive: true }));
  const res = await openPath(f, "Assets/sub");
  assert.equal(res.status, 200);
  assert.deepEqual(await read(res), { ok: true, name: "sub" });
  assert.deepEqual(f.launcher.calls, [path.join(f.root, "Assets", "sub")]);
});

test("AC1/AC2 every allowed extension opens, in any case", async () => {
  const exts = "png jpg jpeg gif webp svg bmp txt md json ink po pot csv log pdf mp3 wav ogg flac mp4 webm mkv".split(
    " ",
  );
  const f = openFixture((root) => {
    for (const e of exts) put(root, `f.${e}`);
    put(root, "UP.PNG");
    put(root, "Mixed.Md");
  });
  for (const e of exts) assert.equal((await openPath(f, `f.${e}`)).status, 200, e);
  assert.equal((await openPath(f, "UP.PNG")).status, 200);
  assert.equal((await openPath(f, "Mixed.Md")).status, 200);
  assert.equal(f.launcher.calls.length, exts.length + 2);
});

test("AC6 names with spaces, quotes, & ; % ^ , and non-ASCII open that exact file and run nothing else", async () => {
  const names = [
    "with space.png",
    "a & b.png",
    "a;b.png",
    "100%.png",
    "a^b.png",
    "a,b.png",
    "kép Ünnep ő.png",
    "it's.png",
    "😀.png",
    "$(calc).png",
  ];
  const f = openFixture((root) => {
    for (const n of names) put(root, `d/${n}`);
  });
  for (const n of names) {
    const res = await openPath(f, `d/${n}`);
    assert.equal(res.status, 200, n);
    assert.equal((await read(res)).name, n);
  }
  assert.deepEqual(
    f.launcher.calls,
    names.map((n) => path.join(f.root, "d", n)),
  );
});

test("AC3 GET never opens anything", async () => {
  const f = openFixture((root) => put(root, "a.png"));
  const res = await f.app.request("/api/projects/alpha/open?path=a.png", { headers: H });
  assert.equal(res.status, 404);
  const res2 = await f.app.request("/api/projects/alpha/open", { headers: H });
  assert.equal(res2.status, 404);
  assert.equal(f.launcher.calls.length, 0);
});

test("AC3 wrong Host, missing, foreign or null Origin, cross-site, form and text bodies are refused and open nothing", async () => {
  const f = openFixture((root) => put(root, "a.png"));
  const cases: [string, Record<string, string>, number][] = [
    ["no Origin", { Origin: "" }, 403],
    ["foreign Origin", { Origin: "http://evil.example" }, 403],
    ["null Origin", { Origin: "null" }, 403],
    ["wrong Host", { Host: "evil.example" }, 403],
    ["cross-site", { "Sec-Fetch-Site": "cross-site" }, 403],
    ["same-site", { "Sec-Fetch-Site": "same-site" }, 403],
    ["text/plain", { "Content-Type": "text/plain" }, 415],
    ["form", { "Content-Type": "application/x-www-form-urlencoded" }, 415],
  ];
  for (const [name, h, status] of cases) {
    const res = await post(f, { path: "a.png" }, h);
    assert.equal(res.status, status, name);
    await read(res);
  }
  assert.equal(f.launcher.calls.length, 0);
  // a same-origin browser request is accepted
  assert.equal((await post(f, { path: "a.png" }, { "Sec-Fetch-Site": "same-origin" })).status, 200);
  assert.equal(f.launcher.calls.length, 1);
});

test("AC3 an unusable body is 400 invalid and opens nothing", async () => {
  const f = openFixture((root) => put(root, "a.png"));
  for (const body of [
    "{not json",
    "null",
    "[]",
    '"a.png"',
    "{}",
    '{"path":5}',
    '{"path":null}',
    '{"path":["a.png"]}',
    '{"path":"a.png","extra":1}',
    '{"path":""}',
    '{"path":"."}',
    '{"path":"./"}',
  ]) {
    const res = await post(f, body);
    assert.equal(res.status, 400, body);
    const b = await read(res);
    assert.equal(b.ok, false);
    assert.equal(b.code, "invalid", body);
    assert.equal(b.message, "The request is not valid.");
  }
  assert.equal(f.launcher.calls.length, 0);
});

test("AC4 paths outside the project are refused with the plain message and open nothing", async () => {
  const f = openFixture((root) => put(root, "a.png"));
  const bad = [
    "../outside/secret.png",
    "..",
    "a/../../outside/secret.png",
    "/x.png",
    "C:\\x.png",
    "C:x.png",
    "\\\\srv\\s\\x.png",
    "\\\\?\\C:\\x.png",
    "a.png:x",
    "..\\outside\\secret.png",
  ];
  for (const p of bad) {
    const res = await openPath(f, p);
    assert.equal(res.status, 400, p);
    const b = await read(res);
    assert.equal(b.ok, false);
    assert.equal(b.code, "refused", p);
    assert.equal(b.message, await refusalMessage(f, p), p);
  }
  assert.equal(f.launcher.calls.length, 0);
});

test("AC4 a folder link that leaves the project is refused and its target is not opened", async (t) => {
  if (!canLink("dir")) return t.skip("cannot create folder links here");
  const f = openFixture();
  fs.symlinkSync(path.join(f.outside), path.join(f.root, "lnk"), "junction");
  for (const p of ["lnk", "lnk/secret.png"]) {
    const res = await openPath(f, p);
    assert.equal(res.status, 400, p);
    const b = await read(res);
    assert.equal(b.code, "refused", p);
  }
  assert.equal(f.launcher.calls.length, 0);
});

test("AC4 a file link that leaves the project is refused", async (t) => {
  if (!canLink("file")) return t.skip("cannot create file links here");
  const f = openFixture();
  fs.symlinkSync(path.join(f.outside, "secret.png"), path.join(f.root, "x.png"), "file");
  const res = await openPath(f, "x.png");
  assert.equal(res.status, 400);
  assert.equal((await read(res)).code, "refused");
  assert.equal(f.launcher.calls.length, 0);
});

test("AC4 an unknown or malformed project id is 404 Project not found", async () => {
  const f = openFixture((root) => put(root, "a.png"));
  for (const id of ["nope", "Bad..Id", "a%20b"]) {
    const res = await post(f, { path: "a.png" }, {}, id);
    assert.equal(res.status, 404, id);
    assert.equal(await res.text(), "Project not found");
  }
  assert.equal(f.launcher.calls.length, 0);
});

test("AC4 a missing project folder is 409 folder-missing without the folder path", async () => {
  const f = openFixture(() => {}, { folderMissing: true });
  const res = await openPath(f, "a.png");
  assert.equal(res.status, 409);
  const b = await read(res);
  assert.equal(b.code, "folder-missing");
  assert.equal(b.message, "The folder of this project was not found. Check the project list.");
  assert.equal(f.launcher.calls.length, 0);
});

test("AC4 an unreadable registry answers ok:false registry and opens nothing", async () => {
  const f = openFixture(() => {}, { registryText: "not json" });
  const res = await openPath(f, "a.png");
  assert.equal(res.status, 200);
  const b = await read(res);
  assert.equal(b.ok, false);
  assert.equal(b.code, "registry");
  assert.equal(f.launcher.calls.length, 0);
});

test("AC5 files whose type is not on the list are refused on the real file, with the plain message", async () => {
  const bad = [
    "tool.bat",
    "tool.exe",
    "x.cmd",
    "x.ps1",
    "x.lnk",
    "x.msi",
    "x.vbs",
    "x.js",
    "x.jar",
    "x.com",
    "x.scr",
    "x.url",
    "x.reg",
    "x.sh",
    "x.app",
    "x.dll",
    "x.html",
    "a.png.exe",
    "noext",
    "TOOL.EXE",
  ];
  const f = openFixture((root) => {
    for (const n of bad) put(root, n);
  });
  for (const n of bad) {
    const res = await openPath(f, n);
    assert.equal(res.status, 400, n);
    const b = await read(res);
    assert.equal(b.code, "type-refused", n);
    assert.equal(b.message, TYPE_MSG);
  }
  assert.equal(f.launcher.calls.length, 0);
});

test("AC5 a double extension whose first part is dangerous but last is allowed opens (Windows uses the last one)", async () => {
  const f = openFixture((root) => put(root, "a.exe.png"));
  assert.equal((await openPath(f, "a.exe.png")).status, 200);
  assert.equal(f.launcher.calls.length, 1);
});

test("AC5 trailing dot, trailing space and alternate data streams never open anything", async () => {
  const f = openFixture((root) => {
    put(root, "a.png");
    put(root, "tool.bat");
  });
  for (const p of [
    "a.png.",
    "a.png ",
    "a.png:x",
    "a.png::$DATA",
    "tool.bat.",
    "tool.bat ",
    "tool.bat::$DATA",
    "a.png.exe",
  ]) {
    const res = await openPath(f, p);
    assert.ok(res.status >= 400 && res.status < 500, `${p} gave ${res.status}`);
    await read(res);
  }
  assert.equal(f.launcher.calls.length, 0);
});

test("AC5 a link named x.png that points to tool.bat inside the project is refused", async (t) => {
  if (!canLink("file")) return t.skip("cannot create file links here");
  const f = openFixture((root) => put(root, "tool.bat"));
  fs.symlinkSync(path.join(f.root, "tool.bat"), path.join(f.root, "x.png"), "file");
  const res = await openPath(f, "x.png");
  assert.equal(res.status, 400);
  assert.equal((await read(res)).code, "type-refused");
  assert.equal(f.launcher.calls.length, 0);
});

test("AC5 a link named tool.bat that points to x.png inside the project is refused (requested name)", async (t) => {
  if (!canLink("file")) return t.skip("cannot create file links here");
  const f = openFixture((root) => put(root, "x.png"));
  fs.symlinkSync(path.join(f.root, "x.png"), path.join(f.root, "tool.bat"), "file");
  const res = await openPath(f, "tool.bat");
  assert.equal(res.status, 400);
  assert.equal((await read(res)).code, "type-refused");
  assert.equal(f.launcher.calls.length, 0);
});

test("AC5 a link to an allowed file inside the project opens the real target path", async (t) => {
  if (!canLink("file")) return t.skip("cannot create file links here");
  const f = openFixture((root) => put(root, "real.png"));
  fs.symlinkSync(path.join(f.root, "real.png"), path.join(f.root, "alias.png"), "file");
  const res = await openPath(f, "alias.png");
  assert.equal(res.status, 200);
  assert.deepEqual(f.launcher.calls, [path.join(f.root, "real.png")]);
});

test("AC5 a shell namespace folder name is refused", async (t) => {
  const name = "x.{21EC2020-3AEA-1069-A2DD-08002B30309D}";
  const f = openFixture();
  try {
    fs.mkdirSync(path.join(f.root, name));
  } catch {
    return t.skip("cannot create that folder name here");
  }
  const res = await openPath(f, name);
  assert.equal(res.status, 400);
  assert.equal((await read(res)).code, "type-refused");
  assert.equal(f.launcher.calls.length, 0);
});

test("AC5 a device-like item on Linux is refused", { skip: process.platform !== "linux" }, async () => {
  const f = openFixture();
  // a unix socket is neither a regular file nor a folder
  const net = await import("node:net");
  const server = net.createServer().listen(path.join(f.root, "s.png"));
  await new Promise((r) => server.once("listening", r));
  try {
    const res = await openPath(f, "s.png");
    assert.equal(res.status, 400);
    assert.equal((await read(res)).code, "type-refused");
  } finally {
    server.close();
  }
  assert.equal(f.launcher.calls.length, 0);
});

test("AC5 the 8.3 short name of x.pngexe is refused (Windows, when short names exist)", { skip: !win }, async (t) => {
  const f = openFixture((root) => put(root, "x.pngexe"));
  let short = "";
  try {
    const out = (await import("node:child_process")).execFileSync(
      process.env.ComSpec ?? "cmd.exe",
      ["/d", "/c", "dir", "/x", path.join(f.root, "x.pngexe")],
      { encoding: "utf8" },
    );
    short = /\b(\S+~\d\.\S+)\s+x\.pngexe/i.exec(out)?.[1] ?? "";
  } catch {
    // ignore
  }
  if (!short) return t.skip("8.3 names are off on this volume");
  const res = await openPath(f, short);
  assert.equal(res.status, 400);
  assert.equal((await read(res)).code, "type-refused");
  assert.equal(f.launcher.calls.length, 0);
});

test("AC7 launcher results map to plain messages and codes, with no path and no details", async () => {
  const table: [string, number, string, string][] = [
    ["no-app", 409, "no-app", "No program is set to open this type on this PC."],
    ["cancelled", 409, "cancelled", "Opening was cancelled."],
    ["failed", 500, "failed", "The item could not be opened."],
    ["timeout", 500, "failed", "The item could not be opened."],
    ["busy", 409, "busy", "Still opening the last item. Try again in a moment."],
    ["missing", 404, "missing", "That file no longer exists."],
  ];
  for (const [kind, status, code, message] of table) {
    const f = openFixture((root) => put(root, "a.png"), { launcher: fakeLauncher({ kind }) });
    const res = await openPath(f, "a.png");
    assert.equal(res.status, status, kind);
    const b = await read(res);
    assert.equal(b.ok, false);
    assert.equal(b.code, code, kind);
    assert.equal(b.message, message, kind);
    assert.equal(f.launcher.calls.length, 1);
  }
});

test("AC7 an unexpected outcome or a launcher that throws is a plain failure without a stack or path", async () => {
  const throwing = {
    supported: true,
    calls: [] as string[],
    open: async (p: string) => {
      throwing.calls.push(p);
      throw new Error("SENTINEL-boom at C:\\secret\\place.js:1:1");
    },
  };
  const f = openFixture((root) => put(root, "a.png"), { launcher: throwing });
  const res = await openPath(f, "a.png");
  assert.equal(res.status, 500);
  const text = await res.text();
  answers.push(text);
  assert.ok(!text.includes("SENTINEL"));
  assert.ok(!text.includes("at "));
  assert.equal((JSON.parse(text) as { message: string }).message, "The item could not be opened.");
});

test("AC7 a platform without a launcher answers 501 not-supported and starts nothing", async () => {
  const f = openFixture((root) => put(root, "a.png"), { launcher: fakeLauncher({ kind: "opened" }, false) });
  const res = await openPath(f, "a.png");
  assert.equal(res.status, 501);
  const b = await read(res);
  assert.equal(b.code, "not-supported");
  assert.equal(b.message, "Opening files is only available on Windows.");
  assert.equal(f.launcher.calls.length, 0);
});

test("AC8 a file that is gone by click time is 404 missing with the plain message", async () => {
  const f = openFixture((root) => put(root, "a.png"));
  fs.rmSync(path.join(f.root, "a.png"));
  const res = await openPath(f, "a.png");
  assert.equal(res.status, 404);
  assert.match(res.headers.get("content-type") ?? "", /json/);
  const b = await read(res);
  assert.equal(b.code, "missing");
  assert.equal(b.message, "That file no longer exists.");
  const res2 = await openPath(f, "no/such/dir/b.png");
  assert.equal(res2.status, 404);
  assert.equal((await read(res2)).code, "missing");
  assert.equal(f.launcher.calls.length, 0);
});

test("AC9 neither answers nor logs contain the project's folder path", async () => {
  const f = openFixture((root) => {
    put(root, "a.png");
    put(root, "t.bat");
  });
  for (const p of ["a.png", "t.bat", "nope.png", "../x.png", "C:\\x.png"]) await read(await openPath(f, p));
  const ok = openFixture((root) => put(root, "a.png"), { launcher: fakeLauncher({ kind: "failed" }) });
  await read(await openPath(ok, "a.png"));
  for (const a of answers) assertNoLocalPath(a, "an answer");
  for (const l of logged) assertNoLocalPath(l, "a log line");
  assert.ok(!logged.join("\n").includes("a.png"), "logs carry the outcome only, not names");
});

test("AC10 a path of exactly 4,096 characters is checked normally; 4,097 and 5,000 are too long", async () => {
  const f = openFixture();
  const exact = `${"a".repeat(4092)}.png`;
  assert.equal(exact.length, 4096);
  const res = await openPath(f, exact);
  assert.ok([400, 404].includes(res.status), `status ${res.status}`);
  assert.ok(["refused", "missing"].includes((await read(res)).code ?? ""));
  for (const len of [4097, 5000]) {
    const r = await openPath(f, `${"a".repeat(len - 4)}.png`);
    assert.equal(r.status, 400, String(len));
    const b = await read(r);
    assert.equal(b.code, "too-long");
    assert.equal(b.message, "That path is too long to open (over 4,096 characters).");
  }
  assert.equal(f.launcher.calls.length, 0);
});

test("AC10 300 nested segments under the limit give a plain refusal or missing, no crash", async () => {
  const f = openFixture();
  const deep = `${Array.from({ length: 300 }, () => "d").join("/")}/x.png`;
  assert.ok(deep.length <= 4096);
  const res = await openPath(f, deep);
  assert.ok([400, 404].includes(res.status), `status ${res.status}`);
  assert.ok(["refused", "missing"].includes((await read(res)).code ?? ""));
  assert.equal(f.launcher.calls.length, 0);
  // the server still answers
  put(f.root, "ok.png");
  assert.equal((await openPath(f, "ok.png")).status, 200);
});

test("AC11 opening changes nothing in the project and starts no git or gh command", async () => {
  const f = openFixture((root) => {
    put(root, "Assets/cover.png", "abc");
    fs.mkdirSync(path.join(root, "Assets", "sub"));
    put(root, "t.bat");
  });
  const before = snapshot(f.root);
  assert.equal((await openPath(f, "Assets/cover.png")).status, 200);
  assert.equal((await openPath(f, "Assets/sub")).status, 200);
  assert.equal((await openPath(f, "t.bat")).status, 400);
  assert.deepEqual(snapshot(f.root), before);
  assert.equal(fs.existsSync(path.join(f.root, ".git")), false);
  // the app's gh runner (noGh) would have failed the test if it had been called
});

test("AC3 a foreign Origin never reaches the route even for a valid body (Origin value is compared exactly)", async () => {
  const f = openFixture((root) => put(root, "a.png"));
  const res = await post(f, { path: "a.png" }, { Origin: `${ORIGIN}.evil.example` });
  assert.equal(res.status, 403);
  assert.equal(f.launcher.calls.length, 0);
});
