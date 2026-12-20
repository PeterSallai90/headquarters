// #96 AC1 to AC13, AC15 to AC18: POST /api/discover/scan and /api/discover/add with fixture folders and a fake git.
// Run: node --test tests/server/discover-api.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  assertReadOnlyGit,
  entry,
  fresh,
  j,
  mkProject,
  POST_H,
  rowOf,
  setup,
  snapshot,
} from "../helpers/discover-app.ts";

// built at run time so no e-mail-like literal sits in the tracked file (hygiene test)
const AT = String.fromCharCode(64);
const win = process.platform === "win32";
const repo = (n: string, extra: Record<string, unknown> = {}) => ({
  remote: `https://github.com/example-owner/${n}.git`,
  branches: ["main"],
  ...extra,
});
const ids = (scan: any) => scan.rows.map((r: any) => r.rowId);

/** Three typical projects: Godot with AI team, Node with dev, plain git folder. */
function typical() {
  const t = setup({
    repos: {
      "example-game": repo("example-game", { branches: ["main", "develop"], files: ["po/de.po", "x.gd"] }),
      "example-web": repo("example-web", { branches: ["main"] }),
      "plain-repo": repo("plain-repo", { branches: [], current: "trunk" }),
    },
  });
  mkProject(t.root, "example-game", {
    claude: "# Example Game – rules for AI contributors\n",
    agents: true,
    godot: "game",
  });
  mkProject(t.root, "example-web", { pkg: { scripts: { start: "x", dev: "y" } } });
  mkProject(t.root, "plain-repo", {});
  return t;
}

test("AC6 a scan answers addable rows with name, id, repo, branch, stack, AI team, run and translations", async () => {
  const t = typical();
  const res = await t.scan();
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const a = await j(res);
  assert.equal(a.ok, true);
  assert.match(a.reviewId, /^[0-9a-f-]{36}$/);
  assert.equal(a.examined, 3);
  assert.equal(a.truncated, false);
  assert.deepEqual(ids(a).sort(), ["r1", "r2", "r3"]);
  const game = rowOf(a, "example-game");
  assert.equal(game.group, "addable");
  assert.equal(game.ticked, true);
  assert.equal(game.name, "Example Game");
  assert.equal(game.id, "example-game");
  assert.equal(game.repo, "example-owner/example-game");
  assert.equal(game.defaultBranch, "develop");
  assert.equal(game.stack, "godot");
  assert.equal(game.aiTeam, true);
  assert.deepEqual(game.run, { words: ["godot", "--path", "game"], opens: "window" });
  assert.equal(game.translations, "po");
  const web = rowOf(a, "example-web");
  assert.equal(web.name, "example-web");
  assert.equal(web.defaultBranch, "main");
  assert.equal(web.stack, "node");
  assert.equal(web.aiTeam, false);
  assert.deepEqual(web.run, { words: ["npm", "run", "dev"], opens: "web" });
  assert.equal(web.translations, "none");
});
test("AC18 a plain git folder with a GitHub remote is addable with run null and the note; branch falls back to the current one", async () => {
  const plain = rowOf(await j(await typical().scan()), "plain-repo");
  assert.equal(plain.group, "addable");
  assert.equal(plain.ticked, true);
  assert.equal(plain.stack, "unknown");
  assert.equal(plain.run, null);
  assert.match(plain.note, /no way to run set/);
  assert.equal(plain.defaultBranch, "trunk");
});
test("AC5 a Node project with only a start script gets npm run start; a .git file counts as git", async () => {
  const t = setup({ repos: { wt: repo("wt") } });
  mkProject(t.root, "wt", { git: "file", pkg: { scripts: { start: "node ." } } });
  assert.deepEqual(rowOf(await j(await t.scan()), "wt").run, { words: ["npm", "run", "start"], opens: "web" });
});
test("AC5 a Godot project at the folder root gets --path .", async () => {
  const t = setup({ repos: { g: repo("g") } });
  mkProject(t.root, "g", { godot: true });
  assert.deepEqual(rowOf(await j(await t.scan()), "g").run, { words: ["godot", "--path", "."], opens: "window" });
});
test("AC5 translations json-ink is suggested from tracked .ink.json files", async () => {
  const t = setup({ repos: { s: repo("s", { files: ["story/a.ink.json"] }) } });
  mkProject(t.root, "s", {});
  assert.equal(rowOf(await j(await t.scan()), "s").translations, "json-ink");
});

test("AC6 refused folders: not a git project, no GitHub remote, bad id, unreadable; each with its reason", async () => {
  const t = setup({
    repos: {
      "no-remote": { remote: null, branches: ["main"] },
      "gitlab-one": { remote: `git${AT}gitlab.com:o/n`, branches: ["main"] },
      日本語: repo("jp"),
      sick: { broken: true },
      "inside-other": repo("io", { toplevel: path.join(fresh("other"), "parent") }),
    },
  });
  mkProject(t.root, "plain-folder", { git: false });
  for (const n of ["no-remote", "gitlab-one", "日本語", "sick", "inside-other"]) mkProject(t.root, n, {});
  const a = await j(await t.scan());
  const reason = (n: string) => [rowOf(a, n)?.group, rowOf(a, n)?.reason];
  assert.deepEqual(reason("plain-folder"), ["refused", "not-git"]);
  assert.deepEqual(reason("no-remote"), ["refused", "no-github-remote"]);
  assert.deepEqual(reason("gitlab-one"), ["refused", "no-github-remote"]);
  assert.deepEqual(reason("日本語"), ["refused", "bad-id"]);
  assert.deepEqual(reason("sick"), ["refused", "unreadable"]);
  assert.deepEqual(reason("inside-other"), ["refused", "not-git"]);
  for (const r of a.rows) assert.ok(typeof r.reasonText === "string" && r.reasonText.length > 0);
  assert.match(rowOf(a, "no-remote").reasonText, /No GitHub remote/);
});
test("AC6 no answer field holds the absolute projects folder, a remote URL or a token", async () => {
  const t = setup({ repos: { tok: { remote: `https://secrettoken${AT}github.com/o/n.git`, branches: ["main"] } } });
  mkProject(t.root, "tok", { claude: "# Tok\n" });
  const text = JSON.stringify(await j(await t.scan()));
  for (const bad of [t.root, t.root.replaceAll("\\", "/"), "secrettoken", "https://", "github.com/o/n"]) {
    assert.ok(!text.includes(bad), `answer must not contain ${bad}`);
  }
  assert.ok(text.includes('"o/n"'));
});
test("AC5/AC17 a heading with control and bidi characters and 200 characters gives a clean name of at most 80", async () => {
  const t = setup({ repos: { h: repo("h") } });
  mkProject(t.root, "h", { claude: `# \u202eEvil\u0007${"x".repeat(200)}\n` });
  const name = rowOf(await j(await t.scan()), "h").name as string;
  assert.ok(name.length <= 80);
  assert.ok(
    [...name].every((ch) => {
      const c = ch.codePointAt(0) ?? 0;
      return c > 0x1f && !(c >= 0x202a && c <= 0x202e) && !(c >= 0x2066 && c <= 0x2069);
    }),
  );
  assert.ok(name.startsWith("Evil"));
});
test("AC4 a CLAUDE.md that is a link to a file outside the folder is not read (the folder name is the name)", async () => {
  const t = setup({ repos: { lk: repo("lk") } });
  const f = mkProject(t.root, "lk", {});
  const outside = path.join(fresh("out"), "secret.md");
  fs.writeFileSync(outside, "# Leaked Name\n");
  try {
    fs.symlinkSync(outside, path.join(f, "CLAUDE.md"), "file");
  } catch {
    return; // no permission to create links on this PC
  }
  assert.equal(rowOf(await j(await t.scan()), "lk").name, "lk");
});

test("AC2 links, junctions, dot folders, node_modules and hidden folders are not examined", async () => {
  const t = setup({
    repos: {
      real: repo("real"),
      linked: repo("linked"),
      ".dot": repo("dot"),
      node_modules: repo("nm"),
      hid: repo("hid"),
    },
    hidden: (abs) => path.basename(abs) === "hid",
  });
  for (const n of ["real", ".dot", "node_modules", "hid"]) mkProject(t.root, n, {});
  const target = mkProject(fresh("elsewhere"), "linked", {});
  fs.writeFileSync(path.join(t.root, "a-file.txt"), "x");
  try {
    fs.symlinkSync(target, path.join(t.root, "linked"), win ? "junction" : "dir");
  } catch {
    // links cannot be created here; the other entries are still checked
  }
  const a = await j(await t.scan());
  assert.deepEqual(
    a.rows.map((r: any) => r.folderName),
    ["real"],
  );
  assert.equal(a.examined, 1);
  assert.ok(!t.git.calls.some((c) => c.includes(path.join(t.root, "linked"))));
});
test("AC2 rows are sorted by folder name, case-insensitive", async () => {
  const t = setup({ repos: { b: repo("b"), A: repo("a"), c: repo("c") } });
  for (const n of ["b", "A", "c"]) mkProject(t.root, n, {});
  assert.deepEqual(
    (await j(await t.scan())).rows.map((r: any) => r.folderName),
    ["A", "b", "c"],
  );
});

test("AC1 a projects folder that does not exist gives folder-not-found and git is never called", async () => {
  const t = setup({ root: path.join(fresh("gone"), "nope") });
  const a = await j(await t.scan());
  assert.equal(a.ok, false);
  assert.equal(a.code, "folder-not-found");
  assert.equal(a.message, "Projects folder not found");
  assert.equal(t.git.calls.length, 0);
});
test("AC3 nothing runs at startup; a GET on the routes is 404; a cross-site POST is refused and scans nothing", async () => {
  const t = typical();
  assert.equal(t.git.calls.length, 0);
  assert.equal((await t.get("/api/discover/scan")).status, 404);
  assert.equal((await t.get("/api/discover/add")).status, 404);
  for (const h of [
    { ...POST_H, Origin: "http://evil.example" },
    { ...POST_H, "Sec-Fetch-Site": "cross-site" },
    { Host: POST_H.Host, "Content-Type": "application/json" },
  ]) {
    assert.equal((await t.post("/api/discover/scan", {}, h)).status, 403);
    assert.equal((await t.post("/api/discover/add", { reviewId: "x", rowIds: ["r1"] }, h)).status, 403);
  }
  assert.equal(t.git.calls.length, 0);
});
test("AC3 the routes answer 404 when no discover service is given", async () => {
  const { createApp } = await import("../../src/server/app.ts");
  const { createRegistry } = await import("../../src/server/registry.ts");
  const { noGh } = await import("../helpers/gh.ts");
  const app = createApp({
    port: () => 5196,
    ui: async (c: any) => c.html("x"),
    registry: createRegistry(path.join(fresh("n"), "p.json")),
    gh: noGh,
  } as never);
  const res = await app.request("/api/discover/scan", { method: "POST", headers: POST_H, body: "{}" });
  assert.equal(res.status, 404);
});
test("AC3 a body with unknown keys is refused with 400", async () => {
  const t = typical();
  assert.equal((await t.post("/api/discover/scan", { folder: "C:\\x" })).status, 400);
  assert.equal((await t.post("/api/discover/add", { reviewId: "x", rowIds: ["r1"], path: "C:\\x" })).status, 400);
  assert.equal(t.git.calls.length, 0);
});

test("AC4/AC9/AC11 a scan is read-only: every git call is on the allowed list and no file in the projects folder changes", async () => {
  const t = typical();
  mkProject(t.root, "x-not-git", { git: false, claude: "# X\n" });
  const before = snapshot(t.root);
  assert.equal((await j(await t.scan())).ok, true);
  assert.deepEqual(snapshot(t.root), before);
  assert.ok(t.git.calls.length > 0);
  assertReadOnlyGit(t.git.calls);
  assert.ok(!t.git.calls.some((c) => c.includes(path.join(t.root, "x-not-git"))), "a plain folder costs no git call");
});
test("AC13 a scan never contacts GitHub: gh would fail the test, only the fake git exists", async () => {
  assert.equal((await j(await typical().scan())).ok, true);
});
test("AC9 a scan writes neither the registry nor the settings", async () => {
  const t0 = typical();
  const reg = [entry("old", mkProject(fresh("o"), "old", {}))];
  const t = setup({ root: t0.root, registry: reg, repos: { "example-web": repo("example-web") } });
  const before = fs.readFileSync(t.registryFile, "utf8");
  const mtime = fs.statSync(t.registryFile).mtimeMs;
  await t.scan();
  assert.equal(fs.readFileSync(t.registryFile, "utf8"), before);
  assert.equal(fs.statSync(t.registryFile).mtimeMs, mtime);
  assert.equal(fs.existsSync(t.settingsFile), false);
  const none = typical();
  await none.scan();
  assert.equal(fs.existsSync(none.registryFile), false);
});

test("AC13 an empty projects folder gives rows [] and examined 0; plain folders are listed as refused", async () => {
  const t = setup();
  const a = await j(await t.scan());
  assert.equal(a.ok, true);
  assert.deepEqual([a.rows, a.examined, a.truncated, a.notEntered], [[], 0, false, 0]);
  mkProject(t.root, "docs", { git: false });
  const b = await j(await t.scan());
  assert.deepEqual(
    b.rows.map((r: any) => [r.folderName, r.group, r.reason]),
    [["docs", "refused", "not-git"]],
  );
});

test("AC7 registered by the same folder or the same repo (other case): listed as registered, never ticked, never written", async () => {
  const t0 = setup();
  const alpha = mkProject(t0.root, "alpha", {});
  mkProject(t0.root, "beta", {});
  mkProject(t0.root, "gamma", {});
  const t = setup({
    root: t0.root,
    registry: [
      entry("alpha-reg", alpha, { name: "Registered Alpha", repo: "z/alpha" }),
      entry("elsewhere", mkProject(fresh("e"), "elsewhere", {}), { repo: "EXAMPLE-OWNER/BETA" }),
    ],
    repos: { alpha: repo("alpha"), beta: repo("beta"), gamma: repo("gamma") },
  });
  const scan = await j(await t.scan());
  assert.equal(rowOf(scan, "alpha").group, "registered");
  assert.equal(rowOf(scan, "beta").group, "registered");
  assert.equal(rowOf(scan, "gamma").group, "addable");
  assert.ok(!rowOf(scan, "alpha").ticked && !rowOf(scan, "beta").ticked);
  const before = fs.readFileSync(t.registryFile, "utf8");
  const res = await j(await t.add({ reviewId: scan.reviewId, rowIds: ids(scan) }));
  assert.equal(res.ok, true);
  assert.deepEqual(
    res.added.map((x: any) => x.id),
    ["gamma"],
  );
  assert.equal(res.skipped.length, 2);
  const after = fs.readFileSync(t.registryFile, "utf8");
  assert.ok(after.startsWith(before.slice(0, before.lastIndexOf("}") + 1)));
  assert.equal(JSON.parse(after).length, 3);
});
test("AC7 a folder reached through a different case is the same real folder", { skip: !win }, async () => {
  const t0 = setup();
  const f = mkProject(t0.root, "Alpha", {});
  const t = setup({
    root: t0.root,
    registry: [entry("a", f.toUpperCase(), { repo: "z/z" })],
    repos: { Alpha: repo("alpha") },
  });
  assert.equal(rowOf(await j(await t.scan()), "Alpha").group, "registered");
});

test("AC8 two folders with the same repo: the second is unticked with 'same repo as <name>'", async () => {
  const t = setup({ repos: { one: repo("same"), two: repo("same") } });
  mkProject(t.root, "one", { claude: "# First\n" });
  mkProject(t.root, "two", {});
  const a = await j(await t.scan());
  assert.equal(rowOf(a, "one").ticked, true);
  assert.equal(rowOf(a, "two").ticked, false);
  assert.equal(rowOf(a, "two").note, "same repo as First");
});
test("AC8 a slug clash gets -2, and a clash with a registry id gets a suffix", async () => {
  const t0 = setup();
  for (const n of ["My App", "my-app", "taken"]) mkProject(t0.root, n, {});
  const t = setup({
    root: t0.root,
    registry: [entry("taken", mkProject(fresh("e"), "e", {}))],
    repos: { "My App": repo("a1"), "my-app": repo("a2"), taken: repo("a3") },
  });
  const a = await j(await t.scan());
  assert.deepEqual(a.rows.map((r: any) => r.id).sort(), ["my-app", "my-app-2", "taken-2"]);
});

test("AC9 add writes only the selected rows and answers with display names", async () => {
  const t = typical();
  const scan = await j(await t.scan());
  const res = await t.add({ reviewId: scan.reviewId, rowIds: [rowOf(scan, "example-game").rowId] });
  assert.equal(res.status, 200);
  assert.deepEqual(await j(res), { ok: true, added: [{ name: "Example Game", id: "example-game" }], skipped: [] });
  const written = JSON.parse(fs.readFileSync(t.registryFile, "utf8"));
  assert.equal(written.length, 1);
  assert.equal(written[0].id, "example-game");
  assert.equal(written[0].folder, fs.realpathSync.native(path.join(t.root, "example-game")));
  assert.equal(written[0].repo, "example-owner/example-game");
  assert.equal(written[0].defaultBranch, "develop");
  assert.deepEqual(written[0].run, { command: ["godot", "--path", "game"], opens: "window" });
  assert.equal(written[0].translations, "po");
});
test("AC18 add writes a run-less entry without a run key", async () => {
  const t = typical();
  const scan = await j(await t.scan());
  await t.add({ reviewId: scan.reviewId, rowIds: [rowOf(scan, "plain-repo").rowId] });
  assert.equal("run" in JSON.parse(fs.readFileSync(t.registryFile, "utf8"))[0], false);
});
test("AC9 refused or unknown rows are skipped, not written; with nothing to add there is no write", async () => {
  const t = typical();
  mkProject(t.root, "plain-folder", { git: false });
  const scan = await j(await t.scan());
  const res = await j(await t.add({ reviewId: scan.reviewId, rowIds: [rowOf(scan, "plain-folder").rowId, "r99"] }));
  assert.equal(res.ok, true);
  assert.deepEqual(res.added, []);
  assert.equal(res.skipped.length, 2);
  assert.equal(fs.existsSync(t.registryFile), false);
});
test("AC9 add refuses bad bodies: no ids, 201 ids, duplicates, wrong id shape, wrong types", async () => {
  const t = typical();
  const rid = (await j(await t.scan())).reviewId;
  const many = Array.from({ length: 201 }, (_, i) => `r${i + 1}`);
  for (const body of [
    { reviewId: rid, rowIds: [] },
    { reviewId: rid, rowIds: many },
    { reviewId: rid, rowIds: ["r1", "r1"] },
    { reviewId: rid, rowIds: ["R1"] },
    { reviewId: rid, rowIds: ["r0"] },
    { reviewId: rid, rowIds: ["C:\\x"] },
    { reviewId: rid, rowIds: "r1" },
    { rowIds: ["r1"] },
    { reviewId: 5, rowIds: ["r1"] },
  ]) {
    assert.equal((await t.add(body)).status, 400, JSON.stringify(body).slice(0, 60));
  }
  assert.equal(fs.existsSync(t.registryFile), false);
});
test("AC9 an unknown review id answers review-expired with the 'click Find projects again' message", async () => {
  const a = await j(await typical().add({ reviewId: "00000000-0000-4000-8000-000000000000", rowIds: ["r1"] }));
  assert.equal(a.ok, false);
  assert.equal(a.code, "review-expired");
  assert.match(a.message, /Find projects/);
});
test("AC9 a review expires after 30 minutes and only the 5 newest reviews are kept", async () => {
  const t = typical();
  const s1 = await j(await t.scan());
  t.clock.now = new Date(t.clock.now.getTime() + 31 * 60_000);
  assert.equal((await j(await t.add({ reviewId: s1.reviewId, rowIds: ["r1"] }))).code, "review-expired");
  const first = await j(await t.scan());
  for (let i = 0; i < 5; i++) await t.scan();
  assert.equal((await j(await t.add({ reviewId: first.reviewId, rowIds: ["r1"] }))).code, "review-expired");
});
test("AC9 a folder deleted after the scan is skipped with 'folder no longer found'", async () => {
  const t = typical();
  const scan = await j(await t.scan());
  fs.rmSync(path.join(t.root, "example-web"), { recursive: true, force: true });
  const res = await j(
    await t.add({
      reviewId: scan.reviewId,
      rowIds: [rowOf(scan, "example-web").rowId, rowOf(scan, "plain-repo").rowId],
    }),
  );
  assert.equal(res.ok, true);
  assert.deepEqual(
    res.added.map((x: any) => x.id),
    ["plain-repo"],
  );
  assert.match(res.skipped[0].note, /no longer found/);
});

test("AC10 an invalid registry file stops the scan with registry-invalid and the 'fix' message; nothing is scanned or written", async () => {
  const t = setup({ registry: "{ nope" });
  mkProject(t.root, "x", {});
  const a = await j(await t.scan());
  assert.equal(a.ok, false);
  assert.equal(a.code, "registry-invalid");
  assert.equal(a.message, "Fix config/local/projects.json first");
  assert.equal(t.git.calls.length, 0);
  assert.equal(fs.readFileSync(t.registryFile, "utf8"), "{ nope");
});
test("AC10 a registry that becomes invalid between scan and add: nothing is written", async () => {
  const t = typical();
  const scan = await j(await t.scan());
  fs.mkdirSync(path.dirname(t.registryFile), { recursive: true });
  fs.writeFileSync(t.registryFile, "{ broken by the owner");
  const a = await j(await t.add({ reviewId: scan.reviewId, rowIds: [rowOf(scan, "example-web").rowId] }));
  assert.equal(a.ok, false);
  assert.equal(a.code, "registry-invalid");
  assert.equal(fs.readFileSync(t.registryFile, "utf8"), "{ broken by the owner");
});
test("AC10/AC11 scan then add changes only the registry file; the projects folder snapshot is equal", async () => {
  const t = typical();
  const before = snapshot(t.root);
  const scan = await j(await t.scan());
  await t.add({ reviewId: scan.reviewId, rowIds: ids(scan) });
  assert.deepEqual(snapshot(t.root), before);
  assertReadOnlyGit(t.git.calls);
});
test("AC10 existing entries stay byte for byte when scanned projects are added", async () => {
  const t0 = typical();
  const old = entry("old", mkProject(fresh("o"), "old", {}));
  const t = setup({
    root: t0.root,
    registry: `[\n\t${JSON.stringify(old)}\n]\n`,
    repos: {
      "example-web": repo("example-web"),
      "example-game": repo("example-game"),
      "plain-repo": repo("plain-repo"),
    },
  });
  const scan = await j(await t.scan());
  await t.add({ reviewId: scan.reviewId, rowIds: ids(scan) });
  const after = fs.readFileSync(t.registryFile, "utf8");
  assert.ok(after.startsWith(`[\n\t${JSON.stringify(old)}`));
  assert.equal(JSON.parse(after).length, 4);
});

test("AC12 after add GET /api/projects lists the new projects without a restart", async () => {
  const t = typical();
  const before = await j(await t.get("/api/projects"));
  assert.equal(before.projectCount, 0);
  assert.equal(before.canAdd, true);
  const scan = await j(await t.scan());
  await t.add({ reviewId: scan.reviewId, rowIds: ids(scan) });
  const list = await j(await t.get("/api/projects"));
  assert.equal(list.ok, true);
  assert.deepEqual(list.projects.map((p: any) => p.id).sort(), ["example-game", "example-web", "plain-repo"]);
  assert.equal(list.projects.find((p: any) => p.id === "plain-repo").runKind, "none");
});

test("AC15 scanning twice and adding twice (one after the other) never duplicates an entry", async () => {
  const t = typical();
  const s1 = await j(await t.scan());
  const a1 = await j(await t.add({ reviewId: s1.reviewId, rowIds: ids(s1) }));
  assert.equal(a1.added.length, 3);
  const a2 = await j(await t.add({ reviewId: s1.reviewId, rowIds: ids(s1) }));
  assert.equal(a2.ok, true);
  assert.deepEqual(a2.added, []);
  const s2 = await j(await t.scan());
  assert.ok(s2.rows.every((r: any) => r.group === "registered"));
  assert.equal(JSON.parse(fs.readFileSync(t.registryFile, "utf8")).length, 3);
});
test("AC15 two adds at the same moment write each folder once", async () => {
  const t = typical();
  const s = await j(await t.scan());
  const body = { reviewId: s.reviewId, rowIds: ids(s) };
  const [a, b] = await Promise.all([t.add(body), t.add(body)]);
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  const written = JSON.parse(fs.readFileSync(t.registryFile, "utf8"));
  assert.equal(written.length, 3);
  assert.equal(new Set(written.map((p: any) => p.id)).size, 3);
});
test("AC15 two scans at the same moment share one result and one set of git calls", async () => {
  const t = typical();
  const [a, b] = await Promise.all([t.scan(), t.scan()]);
  assert.equal((await j(a)).reviewId, (await j(b)).reviewId);
  const single = typical();
  await single.scan();
  assert.equal(t.git.calls.length, single.git.calls.length);
});

test("AC16 a folder that is the Headquarters checkout (package.json with dev) is offered with npm run dev", async () => {
  const t = setup({ repos: { headquarters: repo("headquarters", { branches: ["develop", "main"] }) } });
  mkProject(t.root, "headquarters", {
    claude: "# Headquarters – rules for AI contributors\n",
    agents: true,
    pkg: { name: "headquarters", scripts: { dev: "node src/server/main.ts --dev", check: "x" } },
  });
  const r = rowOf(await j(await t.scan()), "headquarters");
  assert.equal(r.group, "addable");
  assert.equal(r.name, "Headquarters");
  assert.deepEqual(r.run, { words: ["npm", "run", "dev"], opens: "web" });
});

test("AC17 logs and messages hold no absolute path and no heading text beyond the shown name", async () => {
  const lines: string[] = [];
  const keep = { ...console };
  for (const k of ["log", "info", "warn", "error", "debug"] as const) {
    console[k] = (...a: unknown[]) => void lines.push(a.map(String).join(" "));
  }
  try {
    const t = setup({ repos: { sick: { broken: true }, ok: repo("ok") } });
    mkProject(t.root, "sick", { claude: "# SECRET-HEADING-TEXT\n\nSECRET-BODY-TEXT\n" });
    mkProject(t.root, "ok", { claude: "# Shown Name – SECRET-REST\n\nSECRET-BODY-TEXT\n" });
    mkProject(t.root, "bad-json", { pkg: "{ not json SECRET-BODY-TEXT" });
    const scan = await j(await t.scan());
    await t.add({ reviewId: scan.reviewId, rowIds: ids(scan) });
    await t.add({ reviewId: "nope", rowIds: ["r1"] });
    const all = lines.join("\n") + JSON.stringify(scan);
    assert.ok(!all.includes(t.root), "no absolute path");
    for (const secret of ["SECRET-BODY-TEXT", "SECRET-HEADING-TEXT", "SECRET-REST"])
      assert.ok(!all.includes(secret), secret);
  } finally {
    Object.assign(console, keep);
  }
});
