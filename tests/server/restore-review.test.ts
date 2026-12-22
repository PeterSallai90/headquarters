// #67: the status and the read-only review of a restore, through the HTTP API with real git repositories.
// Nothing is written to the project during a review (AC 3).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  FIXTURE,
  FIXTURE_GITIGNORE,
  forgeBackup,
  get,
  git,
  json,
  makeRepo,
  markers,
  post,
  rharness,
  rows,
  setFolder,
  snapshot,
  startReview,
  uniq,
  waitReview,
} from "../helpers/restore-app.ts";

const KEYS = `${FIXTURE_GITIGNORE}*.key\n!keep.key\n`;
const keyRepo = (folder: string) =>
  makeRepo(folder, {
    gitignore: KEYS,
    tracked: { "CLAUDE.md": "# rules\n", "secret.key": "tracked-secret\n" },
    ignored: { "other.key": "ignored\n", "previews/p.png": "png-bytes" },
  });

describe("#67 AC 1: restore status", () => {
  it("says the folder is not set, with no backups listed", async () => {
    const h = rharness();
    const s = await json(await get(h, "/api/restore"));
    assert.equal(s.folder.set, false);
    assert.equal(s.folder.problem, "not-set");
    assert.deepEqual(s.projects[0].backups, []);
  });
  it("says the folder cannot be found when it is gone", async () => {
    const h = rharness();
    await setFolder(h);
    fs.rmSync(h.backupRoot, { recursive: true });
    const s = await json(await get(h, "/api/restore"));
    assert.equal(s.folder.problem, "missing");
  });
  it("lists no backups for a project without any", async () => {
    const h = rharness();
    await setFolder(h);
    const s = await json(await get(h, "/api/restore"));
    assert.equal(s.folder.problem, null);
    assert.deepEqual(s.projects[0].backups, []);
  });
  it("lists backups newest first (manual and auto) with the restorable count, and a damaged folder as damaged", async () => {
    const h = rharness();
    await setFolder(h);
    forgeBackup(h, [{ path: "previews/a.png" }, { path: "CLAUDE.md", source: "tracked" }], {
      stamp: "2026-12-01_100000",
      createdAt: "2026-12-01T09:00:00.000Z",
    });
    forgeBackup(h, [{ path: "previews/a.png" }], {
      stamp: "2026-12-10_100000",
      createdAt: "2026-12-10T09:00:00.000Z",
      kind: "auto",
    });
    fs.mkdirSync(path.join(h.backupRoot, "story", "2026-12-12_100000", "files"), { recursive: true });
    const s = await json(await get(h, "/api/restore"));
    const b = s.projects[0].backups;
    assert.equal(b.length, 3);
    const ok = b.filter((x: { damaged: boolean }) => !x.damaged);
    assert.deepEqual(
      ok.map((x: { backupId: string }) => x.backupId),
      ["2026-12-10_100000", "2026-12-01_100000"],
    );
    assert.equal(ok[0].kind, "auto");
    assert.equal(ok[1].restorable, 1);
    assert.equal(ok[1].files, 2);
    assert.equal(b.filter((x: { damaged: boolean }) => x.damaged)[0].backupId, "2026-12-12_100000");
  });
  it("answers 404 for unknown restore routes", async () => {
    const h = rharness();
    assert.equal((await get(h, "/api/restore/nope")).status, 404);
  });
});

describe("#67 AC 2/3: the review", () => {
  it("marks new, overwrite (other size, same size other content) and identical, and writes nothing", async () => {
    const h = rharness();
    await setFolder(h);
    const p = h.project;
    fs.writeFileSync(path.join(p, "previews", "p.png"), "png-bytes"); // identical
    fs.writeFileSync(path.join(p, ".claude", "state", "s.json"), "x"); // other size
    fs.writeFileSync(path.join(p, "debug.log"), "LOG\n"); // same size as "log\n", other content
    fs.rmSync(path.join(p, "src", "generated"), { recursive: true }); // new
    forgeBackup(h, [
      { path: "previews/p.png", content: "png-bytes" },
      { path: ".claude/state/s.json", content: "{}\n" },
      { path: "debug.log", content: "log\n" },
      { path: "src/generated/g.ts", content: "gen\n" },
    ]);
    const before = snapshot(p);
    const { id, review } = await startReview(h);
    assert.equal(review.state, "ready");
    assert.equal(review.summary.identical, 1);
    assert.equal(review.summary.overwrite, 2);
    assert.equal(review.summary.new, 1);
    const m = await markers(h, id);
    assert.equal(m["previews/p.png"], "identical");
    assert.equal(m[".claude/state/s.json"], "overwrite");
    assert.equal(m["debug.log"], "overwrite");
    assert.equal(m["src/generated/g.ts"], "new");
    assert.deepEqual(snapshot(p), before);
    assert.equal(fs.existsSync(path.join(p, "src", "generated")), false);
  });
  it("shows tracked files as in-git and untracked files as not-in-git, with the backup files folder", async () => {
    const h = rharness();
    await setFolder(h);
    forgeBackup(h, [
      { path: "previews/a.png" },
      { path: "CLAUDE.md", source: "tracked" },
      { path: "docs/draft.md", source: "untracked" },
    ]);
    const { id, review } = await startReview(h);
    assert.equal(review.summary["in-git"], 1);
    assert.equal(review.summary["not-in-git"], 1);
    assert.equal(review.summary.new + review.summary.overwrite, 1);
    const m = await markers(h, id);
    assert.equal(m["CLAUDE.md"], "in-git");
    assert.equal(m["docs/draft.md"], "not-in-git");
    assert.equal(review.backupFilesFolder, path.join(h.backupRoot, "story", "2026-12-13_190405", "files"));
  });
  it("is empty and ready for a backup with no ignored files", async () => {
    const h = rharness();
    await setFolder(h);
    forgeBackup(h, [{ path: "CLAUDE.md", source: "tracked" }]);
    const { review } = await startReview(h);
    assert.equal(review.state, "ready");
    assert.equal(review.summary.new + review.summary.overwrite, 0);
  });
  it("only accepts an exact body with a known project and backup", async () => {
    const h = rharness();
    await setFolder(h);
    forgeBackup(h, [{ path: "previews/a.png" }]);
    assert.equal((await post(h, "/api/restore/reviews", { project: "story" })).status, 400);
    assert.equal(
      (
        await post(h, "/api/restore/reviews", {
          project: "story",
          backupId: "2026-12-13_190405",
          folder: "manual",
          x: 1,
        })
      ).status,
      400,
    );
    assert.equal(
      (await post(h, "/api/restore/reviews", { project: "story", backupId: "../x", folder: "manual" })).status,
      400,
    );
    assert.equal(
      (await post(h, "/api/restore/reviews", { project: "nope", backupId: "2026-12-13_190405", folder: "manual" }))
        .status,
      404,
    );
    assert.equal(
      (await post(h, "/api/restore/reviews", { project: "story", backupId: "2020-01-01_000000", folder: "manual" }))
        .status,
      404,
    );
  });
  it("answers 404 for an unknown review", async () => {
    const h = rharness();
    assert.equal((await get(h, "/api/restore/reviews/nope")).status, 404);
  });
});

describe("#67 AC 6: refusals", () => {
  it("refuses bad paths, duplicates in other case, tracked files that match an ignore rule, negated rules, folders as targets and git folders", async () => {
    const h = rharness({ projectOpts: { makeProject: keyRepo } });
    await setFolder(h);
    fs.mkdirSync(path.join(h.project, "previews", "isdir"), { recursive: true });
    forgeBackup(h, [
      { path: "previews/ok.png" },
      { path: "../x" },
      { path: "previews/../other.key" },
      { path: "C:/x", noFile: true },
      { path: ".git/hooks/pre-commit" },
      { path: ".GIT/config" },
      { path: "previews/Dup.png" },
      { path: "previews/dup.png" },
      { path: "secret.key" }, // tracked in the project though it matches *.key
      { path: "keep.key" }, // negated rule: not ignored
      { path: "plain.txt" }, // not ignored at all
      { path: "previews/isdir" }, // a folder in the project
    ]);
    const before = snapshot(h.project);
    const { id, review } = await startReview(h);
    assert.equal(review.state, "ready");
    const m = await markers(h, id);
    for (const p of [
      "../x",
      "previews/../other.key",
      "C:/x",
      ".git/hooks/pre-commit",
      ".GIT/config",
      "previews/Dup.png",
      "previews/dup.png",
      "secret.key",
      "keep.key",
      "plain.txt",
      "previews/isdir",
    ]) {
      assert.equal(m[p], "refused", p);
    }
    assert.equal(m["previews/ok.png"], "new");
    const refused = (await rows(h, id, "refused")).rows;
    assert.ok(refused.every((r: { reason: string | null }) => typeof r.reason === "string"));
    assert.deepEqual(snapshot(h.project), before);
  });
  it("refuses a target below a folder link or junction", async (t) => {
    const h = rharness();
    await setFolder(h);
    const outside = path.join(path.dirname(h.project), `outside-${uniq()}`);
    fs.mkdirSync(outside);
    try {
      fs.symlinkSync(outside, path.join(h.project, "previews", "lnk"), "junction");
    } catch {
      t.skip("links cannot be made here");
      return;
    }
    forgeBackup(h, [{ path: "previews/lnk/a.png" }, { path: "previews/fine.png" }]);
    const { id } = await startReview(h);
    const m = await markers(h, id);
    assert.equal(m["previews/lnk/a.png"], "refused");
    assert.equal(m["previews/fine.png"], "new");
    assert.deepEqual(fs.readdirSync(outside), []);
  });
  it("is unchanged by git state: entries with source tracked or untracked are never tickable", async () => {
    const h = rharness();
    await setFolder(h);
    forgeBackup(h, [
      { path: "CLAUDE.md", source: "tracked", content: "from backup\n" },
      { path: "docs/draft.md", source: "untracked", content: "draft from backup\n" },
    ]);
    const { id } = await startReview(h);
    assert.equal((await rows(h, id, "overwrite")).total, 0);
    assert.equal((await rows(h, id, "new")).total, 0);
  });
});

describe("#67 AC 7: a fresh clone first", () => {
  it("blocks with clone-first when the project folder is missing and does not create it", async () => {
    const h = rharness();
    await setFolder(h);
    forgeBackup(h, [{ path: "previews/a.png" }]);
    fs.rmSync(h.project, { recursive: true, force: true });
    const { review } = await startReview(h);
    assert.equal(review.state, "blocked");
    assert.equal(review.blocked.code, "clone-first");
    assert.equal(fs.existsSync(h.project), false);
  });
  it("blocks when the folder is not a git repository", async () => {
    const h = rharness({
      projectOpts: {
        makeProject: (f: string) => {
          fs.mkdirSync(f, { recursive: true });
        },
      },
    });
    await setFolder(h);
    forgeBackup(h, [{ path: "previews/a.png" }]);
    const { review } = await startReview(h);
    assert.equal(review.blocked.code, "clone-first");
    assert.deepEqual(fs.readdirSync(h.project), []);
  });
  it("blocks when the folder is only a subfolder of another repository", async () => {
    const h = rharness({
      projectOpts: {
        makeProject: (f: string) => {
          const outer = f;
          makeRepo(outer, FIXTURE);
          const inner = path.join(outer, "inner");
          fs.mkdirSync(inner);
          return inner;
        },
      },
    });
    await setFolder(h);
    forgeBackup(h, [{ path: "previews/a.png" }]);
    const { review } = await startReview(h);
    assert.equal(review.blocked.code, "clone-first");
  });
  it("blocks when the backup folder is not set", async () => {
    const h = rharness();
    const res = await post(h, "/api/restore/reviews", {
      project: "story",
      backupId: "2026-12-13_190405",
      folder: "manual",
    });
    assert.ok(res.status === 202 || res.status === 400 || res.status === 404);
    if (res.status === 202) {
      const r = await waitReview(h, (await json(res)).reviewId, ["blocked"]);
      assert.equal(r.blocked.code, "folder-not-set");
    }
  });
});

describe("#67 AC 8: a damaged backup", () => {
  it("marks missing, wrong-size and link files unreadable and still restores the others", async (t) => {
    const h = rharness();
    await setFolder(h);
    const dir = forgeBackup(h, [
      { path: "previews/good.png" },
      { path: "previews/missing.png", noFile: true },
      { path: "previews/short.png", size: 999 },
      { path: "previews/link.png", noFile: true },
    ]);
    const target = path.join(dir, "files", "previews", "link.png");
    const real = path.join(dir, "real.txt");
    fs.writeFileSync(real, "x");
    try {
      fs.symlinkSync(real, target, "file");
    } catch {
      t.diagnostic("file links cannot be made here");
    }
    const { id, review } = await startReview(h);
    assert.equal(review.state, "ready");
    const m = await markers(h, id);
    assert.equal(m["previews/good.png"], "new");
    assert.equal(m["previews/missing.png"], "unreadable");
    assert.equal(m["previews/short.png"], "unreadable");
    if (fs.existsSync(target)) assert.equal(m["previews/link.png"], "unreadable");
  });
  it("calls a backup with an invalid manifest damaged and blocks the review", async () => {
    const h = rharness();
    await setFolder(h);
    const dir = forgeBackup(h, [{ path: "previews/a.png" }]);
    fs.writeFileSync(path.join(dir, "headquarters-backup.json"), "{not json");
    const res = await post(h, "/api/restore/reviews", {
      project: "story",
      backupId: "2026-12-13_190405",
      folder: "manual",
    });
    if (res.status === 202) {
      const r = await waitReview(h, (await json(res)).reviewId, ["blocked"]);
      assert.equal(r.blocked.code, "damaged");
    } else {
      assert.ok(res.status === 400 || res.status === 404);
    }
  });
});

describe("#67 AC 11: no writing git command", () => {
  it("runs only rev-parse and check-ignore, and git status stays the same", async () => {
    const h = rharness();
    await setFolder(h);
    forgeBackup(h, [{ path: "previews/a.png" }, { path: "debug.log", content: "other\n" }]);
    const status = () => git(h.project, "status", "--porcelain=v1", "--untracked-files=all", "--ignored");
    const before = status();
    await startReview(h);
    assert.equal(status(), before);
    assert.ok(h.restoreGit.length > 0);
    for (const args of h.restoreGit) {
      const sub = args.find((a) => ["rev-parse", "check-ignore"].includes(a));
      assert.ok(sub, `unexpected git call: ${args.join(" ")}`);
    }
  });
});

describe("#67 AC 12: a large backup", () => {
  it("answers the summary at once and pages the rows (at most 500 per call)", { timeout: 600_000 }, async () => {
    const h = rharness();
    await setFolder(h);
    const entries = Array.from({ length: 5000 }, (_, i) => ({
      path: `previews/f${String(i).padStart(5, "0")}.png`,
      content: `c${i}`,
    }));
    forgeBackup(h, entries);
    const { id, review } = await startReview(h);
    assert.equal(review.state, "ready");
    assert.equal(review.summary.new, 5000);
    const first = await rows(h, id, "new", 0, 500);
    assert.equal(first.rows.length, 500);
    assert.equal(first.total, 5000);
    const big = await get(h, `/api/restore/reviews/${id}/files?group=new&offset=0&limit=100000`);
    if (big.status === 200) assert.ok((await json(big)).rows.length <= 500);
    else assert.equal(big.status, 400);
    const last = await rows(h, id, "new", 4800, 500);
    assert.equal(last.rows.length, 200);
    const seen = new Set([...first.rows, ...last.rows].map((r: { i: number }) => r.i));
    assert.equal(seen.size, 700);
  });
});
