// #67 ADR 0008 rules 1(b) and 5: a path whose link-free resolution fails is never reported ignored and is never
// sent to git. checkIgnored answers it separately: { ok: true, ignored: Map<string, boolean>, linked: Set<string> }.
// Run: node --test tests/server/restore-linked.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { createGhRunner, type GhRunner } from "../../src/server/github/gh.ts";
import { checkIgnored } from "../../src/server/restore/git-ignored.ts";
import { applyAndWait, forgeBackup, markers, rharness, rows, setFolder, startReview } from "../helpers/restore-app.ts";

/** A git stand-in: every path is "ignored"; it records the paths it was asked about. */
function stubGit(asked: string[]): GhRunner {
  return (async (_args: string[], o: { input?: string }) => {
    const paths = (o.input ?? "").split("\0").filter((p) => p !== "");
    asked.push(...paths);
    return {
      kind: "done",
      exitCode: 0,
      stderr: "",
      stdout: paths.map((p) => `.gitignore\0 1\0*\0${p}\0`).join(""),
    };
  }) as unknown as GhRunner;
}

const linkedOf = (r: unknown) => r as { linked: Set<string> };

function tmp(): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "hq-linked-")));
}

describe("#67 checkIgnored: paths that cannot be resolved link-free", () => {
  it("a path below a link or junction is linked, never ignored=true and never sent to git", async (t) => {
    const root = tmp();
    const outside = tmp();
    fs.mkdirSync(path.join(root, "previews"));
    try {
      fs.symlinkSync(outside, path.join(root, "previews", "lnk"), process.platform === "win32" ? "junction" : "dir");
    } catch {
      t.skip("links cannot be made here");
      return;
    }
    const asked: string[] = [];
    const res = await checkIgnored(stubGit(asked), root, ["previews/lnk/a.png", "previews/fine.png"]);
    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.notEqual(res.ignored.get("previews/lnk/a.png"), true);
    assert.equal(linkedOf(res).linked.has("previews/lnk/a.png"), true);
    assert.equal(linkedOf(res).linked.has("previews/fine.png"), false);
    assert.deepEqual(asked, ["previews/fine.png"], "git is asked only about the link-free path");
    assert.equal(res.ignored.get("previews/fine.png"), true);
  });
  it("when every path is linked, git is not called at all", async (t) => {
    const root = tmp();
    const outside = tmp();
    try {
      fs.symlinkSync(outside, path.join(root, "lnk"), process.platform === "win32" ? "junction" : "dir");
    } catch {
      t.skip("links cannot be made here");
      return;
    }
    const asked: string[] = [];
    let calls = 0;
    const git = stubGit(asked);
    const res = await checkIgnored(
      ((...a: Parameters<GhRunner>) => {
        calls++;
        return git(...a);
      }) as GhRunner,
      root,
      ["lnk/a.png"],
    );
    assert.equal(calls, 0);
    assert.equal(res.ok, true);
    if (res.ok) {
      assert.notEqual(res.ignored.get("lnk/a.png"), true);
      assert.equal(linkedOf(res).linked.has("lnk/a.png"), true);
    }
  });
  it("a realpath error other than ENOENT (a loop) is linked, not ignored", async (t) => {
    if (process.platform === "win32") {
      t.skip("symbolic link loops need POSIX");
      return;
    }
    const root = tmp();
    fs.symlinkSync(path.join(root, "b"), path.join(root, "a"));
    fs.symlinkSync(path.join(root, "a"), path.join(root, "b"));
    const asked: string[] = [];
    const res = await checkIgnored(stubGit(asked), root, ["a/x.png"]);
    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.notEqual(res.ignored.get("a/x.png"), true);
    assert.equal(linkedOf(res).linked.has("a/x.png"), true);
    assert.deepEqual(asked, []);
  });
  it("a missing parent folder is not linked (it is simply not there yet)", async () => {
    const root = tmp();
    const asked: string[] = [];
    const res = await checkIgnored(stubGit(asked), root, ["gone/deep/a.png"]);
    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(linkedOf(res).linked.has("gone/deep/a.png"), false);
    assert.deepEqual(asked, ["gone/deep/a.png"]);
  });
});

/** Replaces the junction by a normal folder while git runs, i.e. after the link check and before the later checks. */
function swapDuringGit(getLink: () => string, onCheckIgnore: number) {
  const real = createGhRunner({ command: "git" });
  let n = 0;
  const git: GhRunner = (async (args: string[], o: unknown) => {
    if (args.includes("check-ignore") && ++n === onCheckIgnore) {
      const link = getLink();
      fs.rmSync(link, { recursive: true, force: true });
      fs.mkdirSync(link);
    }
    return (real as (a: string[], b: unknown) => Promise<unknown>)(args, o);
  }) as unknown as GhRunner;
  return git;
}

function makeLink(link: string, t: { skip(m: string): void }): boolean {
  const outside = tmp();
  try {
    fs.symlinkSync(outside, link, process.platform === "win32" ? "junction" : "dir");
    return true;
  } catch {
    t.skip("links cannot be made here");
    return false;
  }
}

describe("#67 a link at the git check stays a link, whatever the later checks see", () => {
  it("review: refused as link even when the folder is a normal folder by the time of the later check", async (t) => {
    let link = "";
    const h = rharness({ git: swapDuringGit(() => link, 1) });
    link = path.join(h.project, "previews", "lnk");
    await setFolder(h);
    if (!makeLink(link, t)) return;
    forgeBackup(h, [{ path: "previews/lnk/a.png" }, { path: "previews/fine.png" }]);
    const { id } = await startReview(h);
    assert.equal(fs.lstatSync(link).isSymbolicLink(), false, "the swap happened");
    const m = await markers(h, id);
    assert.equal(m["previews/lnk/a.png"], "refused");
    assert.equal(m["previews/fine.png"], "new");
    const refused = (await rows(h, id, "refused")).rows.find((r: { path: string }) => r.path === "previews/lnk/a.png");
    assert.match(String(refused?.reason), /link/i);
  });
  it("apply: fails as link even when the link is replaced by a normal folder before the write", async (t) => {
    let link = "";
    // check-ignore call 1 is the review, call 2 is the one at apply.
    const h = rharness({ git: swapDuringGit(() => link, 2) });
    link = path.join(h.project, "previews", "lnk");
    await setFolder(h);
    forgeBackup(h, [{ path: "previews/lnk/a.png" }, { path: "previews/fine.png" }]);
    const { id } = await startReview(h);
    assert.equal((await markers(h, id))["previews/lnk/a.png"], "new", "a normal folder at review time");
    const outside = tmp();
    fs.rmSync(link, { recursive: true, force: true });
    try {
      fs.symlinkSync(outside, link, process.platform === "win32" ? "junction" : "dir");
    } catch {
      t.skip("links cannot be made here");
      return;
    }
    const done = await applyAndWait(h, id, { expect: { new: 2, overwrite: 0 } });
    assert.equal(fs.lstatSync(link).isSymbolicLink(), false, "the swap happened");
    const failure = done.result.failures.find((f: { path: string }) => f.path === "previews/lnk/a.png");
    assert.equal(failure?.reason, "link");
    assert.equal(fs.existsSync(path.join(link, "a.png")), false, "nothing was written below the link");
    assert.deepEqual(fs.readdirSync(outside), []);
    assert.equal(fs.existsSync(path.join(h.project, "previews", "fine.png")), true);
  });
});
