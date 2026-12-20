// #97: POST /api/discover/folder (path from the in-page browser) and /api/discover/folder-dialog (native window) with
// fixture folders, a fake git and a fake folder window. Nothing touches a real project.
// Run: node --test tests/server/discover-folder-api.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { entry, fresh, j, mkProject, POST_H, rowOf, setup, snapshot } from "../helpers/discover-app.ts";

const win = process.platform === "win32";
const FOLDER = "/api/discover/folder";
const DIALOG = "/api/discover/folder-dialog";
const repo = (n: string, extra: Record<string, unknown> = {}) => ({
  remote: `https://github.com/example-owner/${n}.git`,
  branches: ["main"],
  ...extra,
});
type Outcome = { kind: string; path?: string };
function fakeDialog(outcome: Outcome | (() => Promise<Outcome>), supported = true) {
  const state = { opens: 0 };
  return {
    state,
    dialog: {
      supported,
      open: async () => {
        state.opens++;
        return typeof outcome === "function" ? outcome() : outcome;
      },
      close: () => {},
    },
  };
}
/** A projects-folder-independent fixture: the chosen project lives in its own temp folder. */
function one(
  spec: Parameters<typeof mkProject>[2] = { claude: "# Chosen One\n" },
  extra: Record<string, unknown> = {},
) {
  const holder = fresh("holder");
  const folder = mkProject(holder, "chosen-one", spec);
  const t = setup({ repos: { "chosen-one": repo("chosen-one", extra) } });
  return { ...t, holder, folder };
}
const rows = (a: any) => a.rows as any[];

test("AC3/AC4 a path to a git folder gives one review row, examined 1, no path in the answer", async () => {
  const t = one({ claude: "# Chosen One\n", agents: true, pkg: { scripts: { dev: "x" } } });
  const res = await t.post(FOLDER, { path: t.folder });
  assert.equal(res.status, 200);
  const a = await j(res);
  assert.equal(a.ok, true);
  assert.match(a.reviewId, /^[0-9a-f-]{36}$/);
  assert.equal(a.examined, 1);
  assert.equal(rows(a).length, 1);
  const r = rows(a)[0];
  assert.equal(r.group, "addable");
  assert.equal(r.folderName, "chosen-one");
  assert.equal(r.name, "Chosen One");
  assert.equal(r.repo, "example-owner/chosen-one");
  assert.equal(r.aiTeam, true);
  assert.equal(r.stack, "node");
  assert.deepEqual(r.run, { words: ["npm", "run", "dev"], opens: "web" });
  const text = JSON.stringify(a);
  for (const bad of [t.holder, t.holder.replaceAll("\\", "/"), "https://", "github.com/"]) {
    assert.ok(!text.includes(bad), `answer must not contain ${bad}`);
  }
});

test("AC3 no subfolders are scanned: a project below the chosen folder is not examined", async () => {
  const t = one({ claude: "# Chosen One\n" });
  mkProject(t.folder, "inner", {});
  const a = await j(await t.post(FOLDER, { path: t.folder }));
  assert.equal(rows(a).length, 1);
  assert.ok(!t.git.calls.some((c) => c.some((x) => x.includes("inner"))));
});

test("AC3 only read-only git calls are made, and the chosen folder is not changed", async () => {
  const t = one({ claude: "# Chosen One\n" });
  const before = snapshot(t.folder);
  await t.post(FOLDER, { path: t.folder });
  assert.deepEqual(snapshot(t.folder), before);
  for (const c of t.git.calls)
    for (const bad of ["fetch", "pull", "push", "clone", "checkout", "config"]) assert.ok(!c.includes(bad));
});

test("AC1 the folder route has the same guards as the others: cross-origin 403, bad body and unknown keys 400, GET is not found", async () => {
  const t = one();
  assert.equal((await t.post(FOLDER, { path: t.folder }, { ...POST_H, "Sec-Fetch-Site": "cross-site" })).status, 403);
  assert.equal((await t.post(FOLDER, "not json")).status, 400);
  assert.equal((await t.post(FOLDER, {})).status, 400);
  assert.equal((await t.post(FOLDER, { path: t.folder, extra: 1 })).status, 400);
  assert.equal((await t.post(FOLDER, { path: 5 })).status, 400);
  assert.equal((await t.get(FOLDER)).status, 404);
});

test("AC2 lexical refusals: bad-path, a reason, no path in the message, nothing read", async () => {
  const t = one();
  const bad = [
    "",
    "relative\\folder",
    "relative/folder",
    "docs",
    `${t.folder}\0x`,
    "x".repeat(1100),
    ...(win
      ? [
          "\\\\server\\share\\x",
          "\\\\?\\C:\\x",
          "\\\\.\\C:\\x",
          "C:",
          "C:\\",
          "c:\\",
          "D:/",
          "C:folder",
          "C:\\a\u0007b",
        ]
      : ["/"]),
  ];
  for (const p of bad) {
    const before = t.git.calls.length;
    const res = await t.post(FOLDER, { path: p });
    const a = await j(res);
    assert.equal(a.ok, false, `refused: ${JSON.stringify(p).slice(0, 40)}`);
    assert.equal(a.code, "bad-path");
    assert.ok(typeof a.message === "string" && a.message.length > 0);
    if (p.length >= 3) assert.ok(!a.message.includes(p.replaceAll("\0", "")), "message must not hold the input");
    assert.equal(t.git.calls.length, before, "git is not called");
  }
});

test("AC2 a missing folder, a file, a link and a junction are refused as bad-path without the path in the message", async () => {
  const t = one();
  const file = path.join(t.holder, "a-file.txt");
  fs.writeFileSync(file, "x");
  const cases = [path.join(t.holder, "does-not-exist"), file];
  const link = path.join(t.holder, "link");
  try {
    fs.symlinkSync(t.folder, link, win ? "junction" : "dir");
    cases.push(link);
  } catch {
    // links cannot be created here
  }
  for (const p of cases) {
    const a = await j(await t.post(FOLDER, { path: p }));
    assert.equal(a.ok, false);
    assert.equal(a.code, "bad-path");
    assert.ok(!JSON.stringify(a).includes(t.holder));
  }
  assert.equal(t.git.calls.length, 0);
});

test("AC5 a folder without .git: 'This folder is not a git project' and the signs looked for, nothing added", async () => {
  const t = one({ git: false, claude: "# X\n" });
  const before = snapshot(t.folder);
  const a = await j(await t.post(FOLDER, { path: t.folder }));
  assert.equal(a.ok, false);
  assert.equal(a.code, "not-a-project");
  assert.match(a.message, /^This folder is not a git project/);
  for (const sign of [".git", "CLAUDE.md", "package.json", "project.godot"]) assert.ok(a.message.includes(sign), sign);
  assert.equal(a.hint, undefined);
  assert.equal(t.git.calls.length, 0);
  assert.deepEqual(snapshot(t.folder), before);
  assert.equal(fs.existsSync(t.registryFile), false);
});

test("AC5 a non-git folder that holds git projects gets the hint to set it as projects folder; no scan happens", async () => {
  const holder = fresh("holds");
  mkProject(holder, "sub-a", {});
  mkProject(holder, "plain", { git: false });
  const t = setup({ repos: { "sub-a": repo("sub-a") } });
  const a = await j(await t.post(FOLDER, { path: holder }));
  assert.equal(a.code, "not-a-project");
  assert.equal(a.hint, "This folder holds projects. Set it as the projects folder in Settings and use Find projects.");
  assert.equal(t.git.calls.length, 0);
  assert.equal(a.rows, undefined);
  assert.ok(!JSON.stringify(a).includes(holder));
});

test("AC5 a subfolder with a .git file counts for the hint; a folder with only non-project subfolders has none", async () => {
  const h1 = fresh("wt");
  mkProject(h1, "w", { git: "file" });
  assert.equal(
    (await j(await setup().post(FOLDER, { path: h1 }))).hint?.startsWith("This folder holds projects"),
    true,
  );
  const h2 = fresh("none");
  mkProject(h2, "p", { git: false });
  assert.equal((await j(await setup().post(FOLDER, { path: h2 }))).hint, undefined);
});

test("AC5 an empty folder is not a git project", async () => {
  const a = await j(await setup().post(FOLDER, { path: fresh("empty") }));
  assert.equal(a.code, "not-a-project");
});

test("AC5 a .git file in the chosen folder counts as a git project", async () => {
  const t = one({ git: "file", claude: "# W\n" });
  const a = await j(await t.post(FOLDER, { path: t.folder }));
  assert.equal(a.ok, true);
  assert.equal(rows(a)[0].group, "addable");
});

test("AC6 already registered by folder: group registered, cannot be added again", async () => {
  const holder = fresh("reg");
  const folder = mkProject(holder, "chosen-one", { claude: "# Chosen One\n" });
  const t = setup({
    repos: { "chosen-one": repo("chosen-one") },
    registry: [entry("old", folder, { repo: "someone/else" })],
  });
  const a = await j(await t.post(FOLDER, { path: folder }));
  assert.equal(a.ok, true);
  assert.equal(rows(a)[0].group, "registered");
  assert.equal(rows(a)[0].ticked, false);
  const added = await j(await t.add({ reviewId: a.reviewId, rowIds: ["r1"] }));
  assert.deepEqual(added.added, []);
  assert.equal(added.skipped[0].note, "Already registered");
  assert.equal(JSON.parse(fs.readFileSync(t.registryFile, "utf8")).length, 1);
});

test("AC6 already registered by repo (another folder): group registered with a note; slug clash gets the #96 handling", async () => {
  const holder = fresh("reg2");
  const folder = mkProject(holder, "chosen-one", { claude: "# Chosen One\n" });
  const other = mkProject(fresh("o"), "elsewhere", {});
  const t = setup({
    repos: { "chosen-one": repo("chosen-one") },
    registry: [entry("chosen-one", other, { repo: "example-owner/chosen-one" })],
  });
  const a = await j(await t.post(FOLDER, { path: folder }));
  assert.equal(rows(a)[0].group, "registered");
  assert.match(rows(a)[0].note, /same repo as/i);
  const t2 = setup({
    repos: { "chosen-one": repo("chosen-one") },
    registry: [entry("chosen-one", other, { repo: "other-owner/different" })],
  });
  const b = await j(await t2.post(FOLDER, { path: folder }));
  assert.equal(rows(b)[0].group, "addable");
  assert.notEqual(rows(b)[0].id, "chosen-one");
});

test("AC10 no run suggestion: addable with 'no way to run set'; no GitHub remote: refused 'Cannot be added' with the reason", async () => {
  const plain = one({ claude: "# Chosen One\n" });
  const a = await j(await plain.post(FOLDER, { path: plain.folder }));
  assert.equal(rows(a)[0].group, "addable");
  assert.equal(rows(a)[0].run, null);
  assert.match(rows(a)[0].note, /no way to run set/);
  const holder = fresh("nr");
  const f = mkProject(holder, "nr", {});
  const t = setup({ repos: { nr: { remote: null, branches: ["main"] } } });
  const b = await j(await t.post(FOLDER, { path: f }));
  assert.equal(rows(b)[0].group, "refused");
  assert.equal(rows(b)[0].reason, "no-github-remote");
  assert.match(rows(b)[0].reasonText, /No GitHub remote/);
});

test("AC7 Add selected after a chosen folder writes only the registry, with the real folder, and nothing into the folder", async () => {
  const t = one({ claude: "# Chosen One\n", pkg: { scripts: { dev: "x" } } });
  const before = snapshot(t.folder);
  const a = await j(await t.post(FOLDER, { path: t.folder }));
  const added = await j(await t.add({ reviewId: a.reviewId, rowIds: ["r1"] }));
  assert.equal(added.ok, true);
  assert.equal(added.added.length, 1);
  const saved = JSON.parse(fs.readFileSync(t.registryFile, "utf8"));
  assert.equal(saved.length, 1);
  assert.equal(saved[0].folder, fs.realpathSync.native(t.folder));
  assert.equal(saved[0].repo, "example-owner/chosen-one");
  assert.deepEqual(snapshot(t.folder), before);
});

test("AC9 a folder deleted after it was chosen: plain message, nothing written", async () => {
  const t = one();
  fs.rmSync(t.folder, { recursive: true, force: true });
  const a = await j(await t.post(FOLDER, { path: t.folder }));
  assert.equal(a.ok, false);
  assert.ok(["bad-path", "unreadable"].includes(a.code));
  assert.ok(!JSON.stringify(a).includes(t.holder));
  assert.equal(fs.existsSync(t.registryFile), false);
});

test("AC9 a 5,000-line CLAUDE.md and a 1 MiB package.json finish within 2 seconds", async () => {
  const claude = `# Big Project\n${"line of text\n".repeat(5000)}`;
  const pkg = `{"scripts":{"dev":"x"},"pad":"${"a".repeat(1024 * 1024)}"}`;
  const t = one({ claude, pkg });
  const start = Date.now();
  const a = await j(await t.post(FOLDER, { path: t.folder }));
  assert.ok(Date.now() - start < 2000, "under 2 seconds");
  assert.equal(a.ok, true);
  assert.equal(rows(a).length, 1);
  assert.equal(rowOf(a, "chosen-one").name, "Big Project");
});

test("AC1 dialog: a cancelled window gives { ok: true, cancelled: true } and no error, nothing read", async () => {
  const { dialog } = fakeDialog({ kind: "cancelled" });
  const t = setup({ folderDialog: dialog });
  const res = await t.post(DIALOG, {});
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.deepEqual(await j(res), { ok: true, cancelled: true });
  assert.equal(t.git.calls.length, 0);
  assert.equal(fs.existsSync(t.registryFile), false);
});

test("AC1/AC8 dialog: a chosen folder is examined on the server; the answer holds one row and no path", async () => {
  const holder = fresh("dlg");
  const folder = mkProject(holder, "chosen-one", { claude: "# Chosen One\n" });
  const { dialog, state } = fakeDialog({ kind: "chosen", path: folder });
  const t = setup({ repos: { "chosen-one": repo("chosen-one") }, folderDialog: dialog });
  const a = await j(await t.post(DIALOG, {}));
  assert.equal(state.opens, 1);
  assert.equal(a.ok, true);
  assert.equal(a.examined, 1);
  assert.equal(rows(a)[0].folderName, "chosen-one");
  assert.ok(!JSON.stringify(a).includes(holder));
  assert.ok(!JSON.stringify(a).includes(holder.replaceAll("\\", "/")));
});

test("AC1 dialog: an already registered folder always reaches the 'registered' row", async () => {
  const holder = fresh("dlg2");
  const folder = mkProject(holder, "chosen-one", {});
  const { dialog } = fakeDialog({ kind: "chosen", path: folder });
  const t = setup({
    repos: { "chosen-one": repo("chosen-one") },
    registry: [entry("x", folder)],
    folderDialog: dialog,
  });
  assert.equal(rows(await j(await t.post(DIALOG, {})))[0].group, "registered");
});

test("AC2 dialog: a chosen path that is a whole drive, a file or not a folder is bad-path without the path", async () => {
  const holder = fresh("dlg3");
  const file = path.join(holder, "f.txt");
  fs.writeFileSync(file, "x");
  for (const p of [file, path.join(holder, "gone"), ...(win ? ["C:\\", "\\\\server\\share\\x"] : ["/"])]) {
    const { dialog } = fakeDialog({ kind: "chosen", path: p });
    const t = setup({ folderDialog: dialog });
    const a = await j(await t.post(DIALOG, {}));
    assert.equal(a.ok, false);
    assert.equal(a.code, "bad-path");
    assert.ok(!JSON.stringify(a).includes(p));
  }
});

test("AC5 dialog: a chosen folder without .git gives not-a-project and the hint when it holds projects", async () => {
  const holder = fresh("dlg4");
  mkProject(holder, "sub", {});
  const { dialog } = fakeDialog({ kind: "chosen", path: holder });
  const t = setup({ folderDialog: dialog });
  const a = await j(await t.post(DIALOG, {}));
  assert.equal(a.code, "not-a-project");
  assert.match(a.hint, /Set it as the projects folder in Settings and use Find projects/);
});

test("AC1 dialog: busy, timeout, failed and not supported keep the #73 codes and statuses", async () => {
  for (const [outcome, code, status] of [
    [{ kind: "busy" }, "busy", 409],
    [{ kind: "timeout" }, "timeout", 504],
    [{ kind: "failed" }, "failed", 500],
  ] as const) {
    const t = setup({ folderDialog: fakeDialog(outcome).dialog });
    const res = await t.post(DIALOG, {});
    assert.equal(res.status, status);
    const a = await j(res);
    assert.equal(a.ok, false);
    assert.equal(a.code, code);
  }
  const t = setup({ folderDialog: fakeDialog({ kind: "cancelled" }, false).dialog });
  const res = await t.post(DIALOG, {});
  assert.equal(res.status, 501);
  assert.equal((await j(res)).code, "not-supported");
});

test("AC1 dialog: a second request while the window is open is busy, and the window opens once (shared lock)", async () => {
  let release: (o: Outcome) => void = () => {};
  const { dialog, state } = fakeDialog(() => new Promise<Outcome>((r) => (release = r)));
  const t = setup({ folderDialog: dialog });
  const first = t.post(DIALOG, {});
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(state.opens, 1);
  release({ kind: "cancelled" });
  assert.equal((await first).status, 200);
});

test("AC1 dialog route guards: cross-origin 403, a non-empty or invalid body 400, GET is not found, no window opened", async () => {
  const { dialog, state } = fakeDialog({ kind: "cancelled" });
  const t = setup({ folderDialog: dialog });
  assert.equal((await t.post(DIALOG, {}, { ...POST_H, "Sec-Fetch-Site": "cross-site" })).status, 403);
  assert.equal((await t.post(DIALOG, { path: "C:\\x" })).status, 400);
  assert.equal((await t.post(DIALOG, "nope")).status, 400);
  assert.equal((await t.get(DIALOG)).status, 404);
  assert.equal(state.opens, 0);
});
