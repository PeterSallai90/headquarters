// #92 AC3-AC10, AC17: POST /api/projects/:id/open-editor with a fake editor launcher. Run:
// node --test tests/server/open-editor-api.test.ts
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { before, test } from "node:test";
import {
  assertNoLocalPath,
  canLink,
  editorFixture,
  fakeEditorLauncher,
  openDefault,
  openEditor,
  postTo,
  put,
  read,
  saveEditor,
  snapshot,
  win,
  withEditor,
} from "../helpers/editor-app.ts";

before(() => {
  for (const level of ["error", "warn", "log", "info"] as const) console[level] = () => {};
});
const opts = { skip: !win && "editor programs are Windows .exe files" };

test(
  "AC5/AC6 any file type is data: only the configured editor is launched with the real path as one argument",
  opts,
  async () => {
    const names = ["evil.html", "a.js", "run.bat", "tool.exe", "a.lnk", "Makefile", "-n.txt", "cover.png", "empty.txt"];
    const f = editorFixture((root) => {
      for (const n of names) put(root, `d/${n}`);
    });
    const editor = await withEditor(f);
    for (const n of names) {
      const res = await openEditor(f, `d/${n}`);
      assert.equal(res.status, 200, n);
      assert.deepEqual(await read(res), { ok: true, name: n });
    }
    assert.deepEqual(
      f.editorLauncher.calls,
      names.map((n) => ({ editor, file: path.join(f.root, "d", n) })),
    );
    for (const c of f.editorLauncher.calls) assert.match(c.file, /^[A-Za-z]:\\/, "always absolute, never a switch");
    assert.equal(f.launcher.calls.length, 0, "the default-app launcher is never called");
  },
);

test("AC6 a 0-byte file and a large sparse file open without being read", opts, async () => {
  const f = editorFixture((root) => {
    put(root, "zero.txt", "");
    const fd = fs.openSync(path.join(root, "big.bin"), "w");
    fs.ftruncateSync(fd, 60 * 1024 * 1024);
    fs.closeSync(fd);
  });
  await withEditor(f);
  assert.equal((await openEditor(f, "zero.txt")).status, 200);
  assert.equal((await openEditor(f, "big.bin")).status, 200);
  assert.equal(f.editorLauncher.calls.length, 2);
});

test("AC8 a folder is refused with 400 not-a-file and nothing starts", opts, async () => {
  const f = editorFixture((root) => fs.mkdirSync(path.join(root, "sub"), { recursive: true }));
  await withEditor(f);
  const res = await openEditor(f, "sub");
  assert.equal(res.status, 400);
  const b = await read(res);
  assert.equal(b.code, "not-a-file");
  assert.equal(b.message, "Only files can be opened in the editor.");
  assert.equal(f.editorLauncher.calls.length, 0);
});

test("AC3 no editor set: 409 no-editor with the fixed message", async () => {
  const f = editorFixture((root) => put(root, "a.txt"));
  const res = await openEditor(f, "a.txt");
  assert.equal(res.status, 409);
  const b = await read(res);
  assert.equal(b.code, "no-editor");
  assert.equal(b.message, "No editor is set. Choose one in Settings.");
  assert.equal(f.editorLauncher.calls.length, 0);
});

test(
  "AC3 the editor file was deleted after saving: 409 editor-failed, launcher not called, no path in the answer",
  opts,
  async () => {
    const f = editorFixture((root) => put(root, "a.txt"));
    const editor = await withEditor(f);
    fs.rmSync(editor);
    const res = await openEditor(f, "a.txt");
    assert.equal(res.status, 409);
    const text = await res.clone().text();
    const b = await read(res);
    assert.equal(b.code, "editor-failed");
    assert.equal(b.message, "The editor could not be started. Check it in Settings.");
    assert.equal(f.editorLauncher.calls.length, 0);
    assert.ok(!text.includes(editor) && !text.includes(f.root));
  },
);

test(
  "AC3 a launcher that fails or times out: 409 editor-failed, answer without paths or error text",
  opts,
  async () => {
    for (const kind of ["failed", "timeout"]) {
      const f = editorFixture((root) => put(root, "a.txt"), { editorLauncher: fakeEditorLauncher({ kind }) });
      const editor = await withEditor(f);
      const res = await openEditor(f, "a.txt");
      assert.equal(res.status, 409, kind);
      const text = await res.clone().text();
      assert.equal((await read(res)).code, "editor-failed");
      assert.ok(!text.includes(editor) && !text.includes(f.root), kind);
      assertNoLocalPath(text, kind);
    }
  },
);

test("AC4 the editor path never appears in the project, files or open answers", opts, async () => {
  const f = editorFixture((root) => put(root, "a.txt"));
  const editor = await withEditor(f);
  const urls = ["/api/projects", "/api/projects/alpha", "/api/projects/alpha/files"];
  for (const u of urls) {
    const res = await f.app.request(u, { headers: { Host: "127.0.0.1:5195" } });
    assert.ok(!(await res.text()).includes(editor), u);
  }
  assert.ok(!(await (await openEditor(f, "a.txt")).text()).includes(editor));
  assert.ok(!(await (await openEditor(f, "nope.txt")).text()).includes(editor));
});

test(
  "AC7 paths that leave the project, links, missing files and unknown projects are refused like /open and nothing starts",
  opts,
  async () => {
    const f = editorFixture((root) => {
      put(root, "a.txt");
      fs.mkdirSync(path.join(root, "d"));
    });
    await withEditor(f);
    const cases = [
      "../x.txt",
      "d/../../x.txt",
      path.join(f.dir, "tools", "myedit.exe"),
      "C:\\Windows\\win.ini",
      "nope.txt",
      "",
    ];
    for (const p of cases) {
      const a = await openEditor(f, p);
      const b = await openDefault(f, p);
      assert.equal(a.status, b.status, JSON.stringify(p));
      const ba = await read(a);
      const bb = await read(b);
      assert.equal(ba.code, bb.code, JSON.stringify(p));
      assert.equal(ba.message, bb.message, JSON.stringify(p));
      assert.equal(ba.ok, false);
    }
    const unknown = await openEditor(f, "a.txt", {}, "nope");
    const unknownOpen = await postTo(f, "/api/projects/nope/open", { path: "a.txt" });
    assert.equal(unknown.status, unknownOpen.status);
    assert.equal((await read(unknown)).code, (await read(unknownOpen)).code);
    assert.equal(f.editorLauncher.calls.length, 0);
  },
);

test("AC7 a link that leaves the project is refused", opts, async (t) => {
  if (!canLink("file")) return t.skip("links cannot be made here");
  const f = editorFixture((root) => put(root, "a.txt"));
  await withEditor(f);
  const target = path.join(f.dir, "outside.txt");
  fs.writeFileSync(target, "x");
  fs.symlinkSync(target, path.join(f.root, "lnk.txt"));
  const res = await openEditor(f, "lnk.txt");
  assert.ok(res.status >= 400);
  assert.equal(f.editorLauncher.calls.length, 0);
});

test("AC7/AC18 project folder missing and invalid registry are answered like /open", opts, async () => {
  for (const o of [{ folderMissing: true }, { registryText: "{bad" }]) {
    const f = editorFixture((root) => put(root, "a.txt"), o);
    await withEditor(f).catch(() => {});
    const a = await openEditor(f, "a.txt");
    const b = await openDefault(f, "a.txt");
    assert.equal(a.status, b.status);
    assert.equal((await read(a)).message, (await read(b)).message);
    assert.equal(f.editorLauncher.calls.length, 0);
  }
});

test(
  "AC9 route guards: no Origin, foreign Origin, cross-site, same-site, wrong type and bad bodies start nothing",
  opts,
  async () => {
    const f = editorFixture((root) => put(root, "a.txt"));
    await withEditor(f);
    const cases: [string, Record<string, string>, number][] = [
      ["no Origin", { Origin: "" }, 403],
      ["foreign Origin", { Origin: "http://evil.example" }, 403],
      ["wrong Host", { Host: "evil.example" }, 403],
      ["cross-site", { "Sec-Fetch-Site": "cross-site" }, 403],
      ["same-site", { "Sec-Fetch-Site": "same-site" }, 403],
      ["text/plain", { "Content-Type": "text/plain" }, 415],
    ];
    for (const [n, h, s] of cases) assert.equal((await openEditor(f, "a.txt", h)).status, s, n);
    for (const body of [
      "{bad",
      "null",
      "[]",
      "{}",
      '{"path":""}',
      '{"path":"a.txt","x":1}',
      `{"path":"${"a".repeat(5000)}"}`,
    ]) {
      const res = await postTo(f, "/api/projects/alpha/open-editor", body);
      assert.equal(res.status, 400, body.slice(0, 20));
    }
    assert.equal(f.editorLauncher.calls.length, 0);
    const get = await f.app.request("/api/projects/alpha/open-editor?path=a.txt", {
      headers: { Host: "127.0.0.1:5195" },
    });
    assert.equal(get.status, 404);
    assert.equal(f.editorLauncher.calls.length, 0);
  },
);
test("AC9 a second launch while one is running answers 409 busy; Open is not blocked by it", opts, async () => {
  let release: (v: { kind: string }) => void = () => {};
  let called: () => void = () => {};
  const launched = new Promise<void>((r) => (called = r));
  const hold = () =>
    new Promise<{ kind: string }>((r) => {
      release = r;
      called();
    });
  const el = fakeEditorLauncher(hold);
  const f = editorFixture((root) => put(root, "a.txt"), { editorLauncher: el });
  await withEditor(f);
  const first = openEditor(f, "a.txt");
  await launched;
  const other = await openDefault(f, "a.txt");
  assert.equal(other.status, 200, "Open is not blocked by the editor launch");
  release({ kind: "busy" });
  assert.equal((await first).status, 409);
});

test("AC10 a launcher that is not supported answers 501 not-supported", opts, async () => {
  const f = editorFixture((root) => put(root, "a.txt"), {
    editorLauncher: fakeEditorLauncher({ kind: "started" }, false),
  });
  await withEditor(f);
  const res = await openEditor(f, "a.txt");
  assert.equal(res.status, 501);
  const b = await read(res);
  assert.equal(b.code, "not-supported");
  assert.equal(b.message, "Opening files in the editor is only available on Windows.");
  assert.equal(f.editorLauncher.calls.length, 0);
});

test("AC17 no outcome changes the project (git status stays the same)", opts, async () => {
  const f = editorFixture((root) => {
    execFileSync("git", ["init", "-q"], { cwd: root });
    put(root, "a.txt");
    fs.mkdirSync(path.join(root, "sub"));
  });
  const git = () => execFileSync("git", ["status", "--porcelain"], { cwd: f.root }).toString();
  const before = git();
  const snap = snapshot(f.root);
  await openEditor(f, "a.txt"); // no-editor
  await withEditor(f);
  await openEditor(f, "a.txt"); // ok
  await openEditor(f, "sub"); // not-a-file
  await openEditor(f, "../x"); // refused
  await openEditor(f, "nope.txt"); // missing
  // Snapshot first: the git status call itself creates and removes a lock file in .git.
  assert.deepEqual(snapshot(f.root), snap);
  assert.equal(git(), before);
});

test("AC1 saving is only possible through the editor route and a bad path is refused", opts, async () => {
  const f = editorFixture();
  const res = await saveEditor(f, "relative\\x.exe");
  assert.equal(res.status >= 400, true);
  assert.equal((await read(res)).code, "not-absolute");
});
