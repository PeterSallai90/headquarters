// #67: writing the ticked files back (ADR 0008, D15). Real git repositories in a temp folder; failures are
// injected through the RestoreFs option. Only `ignored` files are ever written.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  applyAndWait,
  errno,
  faultyFs,
  forgeBackup,
  git,
  indexOf,
  type Json,
  json,
  makeRepo,
  post,
  rharness,
  runBackup,
  SECRET,
  setFolder,
  sha,
  snapshot,
  startReview,
  tmpLeftovers,
  waitReview,
} from "../helpers/restore-app.ts";

const read = (...p: string[]) => fs.readFileSync(path.join(...p), "utf8");

async function ready(h: Awaited<ReturnType<typeof rharness>>, entries: Parameters<typeof forgeBackup>[1]) {
  await setFolder(h);
  forgeBackup(h, entries);
  return startReview(h);
}

describe("#67 AC 4: confirm and write", () => {
  it("writes exactly what the button said and records the result", async () => {
    const h = rharness();
    fs.writeFileSync(path.join(h.project, "debug.log"), "old\n");
    fs.writeFileSync(path.join(h.project, "previews", "p.png"), "different");
    fs.rmSync(path.join(h.project, "src", "generated"), { recursive: true });
    const { id, review } = await ready(h, [
      { path: "debug.log", content: "from backup\n" },
      { path: "previews/p.png", content: "png-bytes" },
      { path: "src/generated/deep/g.ts", content: "gen\n" },
      { path: "previews/skipme.png", content: "skip\n" },
    ]);
    assert.equal(review.summary.overwrite, 2);
    assert.equal(review.summary.new, 2);
    const log = await indexOf(h, id, "overwrite", "debug.log");
    const skip = await indexOf(h, id, "new", "previews/skipme.png");
    const done = await applyAndWait(h, id, { overwrite: [log], skipNew: [skip], expect: { new: 1, overwrite: 1 } });
    assert.equal(done.result.written, 1);
    assert.equal(done.result.overwritten, 1);
    assert.equal(done.result.failed, 0);
    assert.equal(read(h.project, "debug.log"), "from backup\n");
    assert.equal(read(h.project, "src", "generated", "deep", "g.ts"), "gen\n");
    assert.equal(read(h.project, "previews", "p.png"), "different", "an unticked overwrite stays");
    assert.equal(fs.existsSync(path.join(h.project, "previews", "skipme.png")), false);
    assert.deepEqual(tmpLeftovers(h.project), []);
  });
  it("refuses with 400 and writes nothing when expect differs from the review's counts", async () => {
    const h = rharness();
    const { id } = await ready(h, [{ path: "previews/n.png" }]);
    const before = snapshot(h.project);
    const res = await post(h, `/api/restore/reviews/${id}/apply`, {
      overwrite: [],
      skipNew: [],
      expect: { new: 2, overwrite: 0 },
    });
    assert.equal(res.status, 400);
    assert.deepEqual(snapshot(h.project), before);
  });
  it("refuses indices that are not new/overwrite entries, duplicates and extra keys", async () => {
    const h = rharness();
    const { id } = await ready(h, [{ path: "previews/n.png" }, { path: "CLAUDE.md", source: "tracked" }]);
    const before = snapshot(h.project);
    const send = (b: unknown) => post(h, `/api/restore/reviews/${id}/apply`, b);
    const expect = { new: 1, overwrite: 0 };
    assert.equal((await send({ overwrite: [1], skipNew: [], expect })).status, 400); // a tracked entry
    assert.equal((await send({ overwrite: [99], skipNew: [], expect })).status, 400);
    assert.equal((await send({ overwrite: [-1], skipNew: [], expect })).status, 400);
    assert.equal((await send({ overwrite: [0, 0], skipNew: [], expect })).status, 400);
    assert.equal((await send({ overwrite: [], skipNew: [], expect, extra: 1 })).status, 400);
    assert.deepEqual(snapshot(h.project), before);
  });
  it("is single use: a second apply gets 409 review-used, also when two arrive at once", async () => {
    const h = rharness();
    const { id } = await ready(h, [{ path: "previews/n.png" }]);
    const body = { overwrite: [], skipNew: [], expect: { new: 1, overwrite: 0 } };
    const [a, b] = await Promise.all([
      post(h, `/api/restore/reviews/${id}/apply`, body),
      post(h, `/api/restore/reviews/${id}/apply`, body),
    ]);
    assert.deepEqual([a.status, b.status].sort(), [202, 409]);
    await waitReview(h, id, ["done"]);
    assert.equal((await post(h, `/api/restore/reviews/${id}/apply`, body)).status, 409);
  });
  it("never writes tracked or untracked entries, even when their paths exist in the project", async () => {
    const h = rharness();
    fs.writeFileSync(path.join(h.project, "CLAUDE.md"), "my newer work\n");
    fs.writeFileSync(path.join(h.project, "docs", "draft.md"), "my draft work\n");
    const { id } = await ready(h, [
      { path: "CLAUDE.md", source: "tracked", content: "old\n" },
      { path: "docs/draft.md", source: "untracked", content: "draft\n" },
      { path: "previews/n.png" },
    ]);
    const done = await applyAndWait(h, id, { expect: { new: 1, overwrite: 0 } });
    assert.equal(done.result.written, 1);
    assert.equal(read(h.project, "CLAUDE.md"), "my newer work\n");
    assert.equal(read(h.project, "docs", "draft.md"), "my draft work\n");
  });
});

describe("#67 AC 5: failures of single files", () => {
  it("goes on after a locked and a disk-full file and lists path and reason", async () => {
    const h = rharness({
      fs: faultyFs({
        rename: (_from, to) => (to.endsWith("a.png") ? errno("EPERM") : null),
        write: (p) => (p.includes("b.png") ? errno("ENOSPC") : null),
      }),
    });
    const { id } = await ready(h, [{ path: "previews/a.png" }, { path: "previews/b.png" }, { path: "previews/c.png" }]);
    const done = await applyAndWait(h, id, { expect: { new: 3, overwrite: 0 } });
    assert.equal(done.result.written, 1);
    assert.equal(done.result.failed, 2);
    const reasons = Object.fromEntries(done.result.failures.map((f: Json) => [f.path, f.reason]));
    assert.equal(reasons["previews/a.png"], "no-permission");
    assert.equal(reasons["previews/b.png"], "disk-full");
    assert.equal(fs.existsSync(path.join(h.project, "previews", "c.png")), true);
    assert.deepEqual(tmpLeftovers(h.project), []);
  });
});

describe("#67 AC 9: atomic write", () => {
  it("keeps the old content and leaves no temp file when the write fails half-way", async () => {
    const h = rharness({ fs: faultyFs({ write: () => errno("ENOSPC") }) });
    fs.writeFileSync(path.join(h.project, "debug.log"), "old\n");
    const { id } = await ready(h, [{ path: "debug.log", content: "NEW!\n" }]);
    const i = await indexOf(h, id, "overwrite", "debug.log");
    const done = await applyAndWait(h, id, { overwrite: [i], expect: { new: 0, overwrite: 1 } });
    assert.equal(done.result.failed, 1);
    assert.equal(read(h.project, "debug.log"), "old\n");
    assert.deepEqual(tmpLeftovers(h.project), []);
  });
  it("only ever renames from a temp name beside the target", async () => {
    const seen: string[][] = [];
    const h = rharness({
      fs: faultyFs({
        rename: (from, to) => {
          seen.push([from, to]);
          return null;
        },
      }),
    });
    const { id } = await ready(h, [{ path: "previews/a.png", content: "abc" }]);
    await applyAndWait(h, id, { expect: { new: 1, overwrite: 0 } });
    assert.equal(seen.length, 1);
    assert.equal(path.dirname(seen[0]?.[0] as string), path.dirname(seen[0]?.[1] as string));
    assert.match(path.basename(seen[0]?.[0] as string), /\.hq-restore-[0-9a-f]{8}\.tmp$/);
    assert.equal(read(h.project, "previews", "a.png"), "abc");
  });
  it("retries a rename that fails with EPERM and then succeeds", async () => {
    let n = 0;
    const h = rharness({ fs: faultyFs({ rename: () => (n++ < 2 ? errno("EPERM") : null) }) });
    const { id } = await ready(h, [{ path: "previews/a.png", content: "abc" }]);
    const done = await applyAndWait(h, id, { expect: { new: 1, overwrite: 0 } });
    assert.equal(done.result.written, 1);
    assert.equal(done.result.failed, 0);
  });
  it("restores the manifest's modification time", async () => {
    const h = rharness();
    const { id } = await ready(h, [{ path: "previews/a.png", content: "abc" }]);
    await applyAndWait(h, id, { expect: { new: 1, overwrite: 0 } });
    const m = fs.statSync(path.join(h.project, "previews", "a.png")).mtime;
    assert.equal(m.toISOString(), "2026-12-01T10:00:00.000Z");
  });
});

describe("#67 time of check against time of use", () => {
  it("refuses a new file that appeared after the review (now-exists) and an overwrite that changed", async () => {
    const h = rharness();
    fs.writeFileSync(path.join(h.project, "debug.log"), "old\n");
    const { id } = await ready(h, [
      { path: "previews/n.png", content: "from backup" },
      { path: "debug.log", content: "from backup\n" },
    ]);
    const i = await indexOf(h, id, "overwrite", "debug.log");
    fs.writeFileSync(path.join(h.project, "previews", "n.png"), "created meanwhile");
    fs.writeFileSync(path.join(h.project, "debug.log"), "edited meanwhile, longer\n");
    const done = await applyAndWait(h, id, { overwrite: [i], expect: { new: 1, overwrite: 1 } });
    const reasons = Object.fromEntries(done.result.failures.map((f: Json) => [f.path, f.reason]));
    assert.equal(reasons["previews/n.png"], "now-exists");
    assert.equal(reasons["debug.log"], "changed-since-review");
    assert.equal(read(h.project, "previews", "n.png"), "created meanwhile");
    assert.equal(read(h.project, "debug.log"), "edited meanwhile, longer\n");
  });
  it("fails a file whose backup copy changed after the review (backup-file-changed), target untouched", async () => {
    const h = rharness();
    const { id } = await ready(h, [{ path: "previews/n.png", content: "abc" }]);
    fs.writeFileSync(path.join(h.backupRoot, "story", "2026-12-13_190405", "files", "previews", "n.png"), "xyz");
    const done = await applyAndWait(h, id, { expect: { new: 1, overwrite: 0 } });
    assert.equal(done.result.failures[0].reason, "backup-file-changed");
    assert.equal(fs.existsSync(path.join(h.project, "previews", "n.png")), false);
    assert.deepEqual(tmpLeftovers(h.project), []);
  });
  it("answers 409 review-changed when the manifest changed after the review", async () => {
    const h = rharness();
    const { id } = await ready(h, [{ path: "previews/n.png" }]);
    const m = path.join(h.backupRoot, "story", "2026-12-13_190405", "headquarters-backup.json");
    fs.writeFileSync(m, `${fs.readFileSync(m, "utf8")} `);
    const res = await post(h, `/api/restore/reviews/${id}/apply`, {
      overwrite: [],
      skipNew: [],
      expect: { new: 1, overwrite: 0 },
    });
    assert.equal(res.status, 409);
    assert.equal(fs.existsSync(path.join(h.project, "previews", "n.png")), false);
  });
  it("refuses a file that stopped being ignored (not-ignored)", async () => {
    const h = rharness();
    const { id } = await ready(h, [{ path: "previews/n.png" }, { path: "previews/m.png" }]);
    fs.writeFileSync(path.join(h.project, ".gitignore"), "node_modules/\n");
    const done = await applyAndWait(h, id, { expect: { new: 2, overwrite: 0 } });
    assert.equal(done.result.failed, 2);
    assert.ok(done.result.failures.every((f: Json) => f.reason === "not-ignored"));
    assert.equal(fs.existsSync(path.join(h.project, "previews", "n.png")), false);
  });
  it("refuses a parent folder that became a link after the review", async (t) => {
    const h = rharness();
    const { id } = await ready(h, [{ path: "previews/sub/n.png" }]);
    const outside = path.join(path.dirname(h.project), "outside-apply");
    fs.mkdirSync(outside, { recursive: true });
    try {
      fs.symlinkSync(outside, path.join(h.project, "previews", "sub"), "junction");
    } catch {
      t.skip("links cannot be made here");
      return;
    }
    const done = await applyAndWait(h, id, { expect: { new: 1, overwrite: 0 } });
    assert.equal(done.result.failures[0].reason, "link");
    assert.deepEqual(fs.readdirSync(outside), []);
  });
});

describe("#67 AC 10: the log", () => {
  it("writes a start and an end line that list every manifest entry, without contents or absolute paths", async () => {
    const h = rharness();
    fs.writeFileSync(path.join(h.project, "previews", "p.png"), "png-bytes");
    const { id } = await ready(h, [
      { path: "previews/p.png", content: "png-bytes" },
      { path: "previews/n.png", content: SECRET },
      { path: "previews/skip.png", content: "s" },
      { path: "CLAUDE.md", source: "tracked" },
      { path: "docs/draft.md", source: "untracked" },
      { path: "../evil" },
    ]);
    const skip = await indexOf(h, id, "new", "previews/skip.png");
    await applyAndWait(h, id, { skipNew: [skip], expect: { new: 1, overwrite: 0 } });
    const text = fs.readFileSync(h.restoreLogFile, "utf8");
    const lines = text
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    assert.equal(lines.length, 2);
    assert.equal(lines[0].phase, "start");
    assert.deepEqual(lines[0].planned, { new: 1, overwrite: 0 });
    assert.equal(lines[1].phase, "end");
    assert.equal(lines[1].restoreId, lines[0].restoreId);
    assert.equal(lines[1].project, "story");
    assert.equal(lines[1].backupId, "2026-12-13_190405");
    assert.equal(lines[1].files.length, 6);
    const by = Object.fromEntries(lines[1].files.map((f: Json) => [f.path, f]));
    assert.equal(by["previews/n.png"].result, "new");
    assert.equal(by["previews/skip.png"].result, "skipped");
    assert.equal(by["previews/skip.png"].reason, "not-ticked");
    assert.equal(by["previews/p.png"].reason, "identical");
    assert.equal(by["CLAUDE.md"].reason, "in-git");
    assert.equal(by["docs/draft.md"].reason, "not-in-git");
    assert.match(by["../evil"].reason, /^refused:/);
    assert.equal(text.includes(SECRET), false);
    assert.equal(text.includes(h.project), false);
    assert.equal(text.includes(h.backupRoot), false);
  });
  it("records failures in the end line", async () => {
    const h = rharness({ fs: faultyFs({ rename: () => errno("EPERM") }) });
    const { id } = await ready(h, [{ path: "previews/a.png" }]);
    await applyAndWait(h, id, { expect: { new: 1, overwrite: 0 } });
    const end = fs
      .readFileSync(h.restoreLogFile, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l))[1];
    assert.equal(end.counts.failed, 1);
    assert.equal(end.files[0].result, "failed");
    assert.equal(end.files[0].reason, "no-permission");
  });
  it("writes nothing when the start line cannot be written", async () => {
    const log = { append: async () => false };
    const h = rharness({ log });
    const { id } = await ready(h, [{ path: "previews/a.png" }]);
    const before = snapshot(h.project);
    const res = await post(h, `/api/restore/reviews/${id}/apply`, {
      overwrite: [],
      skipNew: [],
      expect: { new: 1, overwrite: 0 },
    });
    if (res.status === 202) {
      const r = await waitReview(h, id, ["done", "ready"]);
      assert.equal(r.result?.written ?? 0, 0);
    } else {
      assert.ok(res.status >= 400);
    }
    assert.deepEqual(snapshot(h.project), before);
  });
  it("tells the owner when only the end line could not be written", async () => {
    let n = 0;
    const h = rharness({ log: { append: async () => ++n === 1 } });
    const { id } = await ready(h, [{ path: "previews/a.png" }]);
    const done = await applyAndWait(h, id, { expect: { new: 1, overwrite: 0 } });
    assert.equal(done.result.written, 1);
    assert.equal(typeof done.result.logNotice, "string");
  });
});

describe("#67 AC 11/13: nothing else changes", () => {
  it("leaves git status unchanged apart from ignored files, runs no writing git command and needs no GitHub", async () => {
    const h = rharness();
    fs.rmSync(path.join(h.project, "previews"), { recursive: true });
    const { id } = await ready(h, [{ path: "previews/a.png" }, { path: "CLAUDE.md", source: "tracked", content: "x" }]);
    const status = () => git(h.project, "status", "--porcelain=v1", "--untracked-files=all");
    const before = status();
    const head = git(h.project, "branch", "--show-current");
    await applyAndWait(h, id, { expect: { new: 1, overwrite: 0 } });
    assert.equal(status(), before);
    assert.equal(git(h.project, "branch", "--show-current"), head);
    for (const args of h.restoreGit) {
      assert.ok(
        args.some((a) => ["rev-parse", "check-ignore"].includes(a)),
        `unexpected git call: ${args.join(" ")}`,
      );
    }
    assert.equal(fs.existsSync(path.join(h.project, "previews", "a.png")), true);
  });
  it("restores the backup of a real run end to end (round trip)", async () => {
    const h = rharness();
    await setFolder(h);
    await runBackup(h, ["story"]);
    const secret = path.join(h.project, ".claude", "state", "s.json");
    const original = sha(secret);
    fs.rmSync(path.join(h.project, ".claude", "state"), { recursive: true });
    fs.rmSync(path.join(h.project, "previews"), { recursive: true });
    const { id, review } = await startReview(h, "2026-12-13_190405");
    assert.equal(review.summary.new, 2);
    await applyAndWait(h, id, { expect: { new: 2, overwrite: 0 } });
    assert.equal(sha(secret), original);
    assert.equal(read(h.project, "previews", "p.png"), "png-bytes");
  });
});

describe("#122 AC 6: signing and channel files come back, Gradle caches do not", () => {
  it("restores signing.jks and a channel file byte-identical and ignores .gradle", async () => {
    const h = rharness({
      projectOpts: {
        makeProject: (f: string) =>
          makeRepo(f, {
            gitignore: "*.jks\n.gradle/\nchannel/\n",
            tracked: { "CLAUDE.md": "x\n" },
            ignored: {
              "phone-app/signing.jks": "key-bytes-\u00e9",
              "channel/store.jsonl": '{"a":1}\n',
              "phone-app/.gradle/c.bin": "cache",
            },
          }),
      },
    });
    await setFolder(h);
    await runBackup(h, ["story"]);
    const dated = path.join(h.backupRoot, "story", fs.readdirSync(path.join(h.backupRoot, "story"))[0]!);
    const manifest = JSON.parse(fs.readFileSync(path.join(dated, "headquarters-backup.json"), "utf8"));
    assert.ok(manifest.rules.excluded.includes(".gradle/"));
    assert.ok(manifest.rules.excluded.includes(".kotlin/"));
    const jks = path.join(h.project, "phone-app", "signing.jks");
    const chan = path.join(h.project, "channel", "store.jsonl");
    const before = [sha(jks), sha(chan)];
    fs.rmSync(jks);
    fs.rmSync(path.join(h.project, "channel"), { recursive: true });
    fs.rmSync(path.join(h.project, "phone-app", ".gradle"), { recursive: true });
    const { id, review } = await startReview(h, path.basename(dated));
    assert.equal(review.summary.new, 2);
    assert.ok(!JSON.stringify(review).includes(".gradle"));
    await applyAndWait(h, id, { expect: { new: 2, overwrite: 0 } });
    assert.deepEqual([sha(jks), sha(chan)], before);
    assert.equal(fs.existsSync(path.join(h.project, "phone-app", ".gradle")), false);
  });
});

describe("#67 lock with the backup", () => {
  it("refuses a backup run and a prune while a restore is writing, and a review while a backup runs", async () => {
    const h = rharness();
    const { id } = await ready(
      h,
      Array.from({ length: 300 }, (_, i) => ({ path: `previews/f${i}.png` })),
    );
    const res = await post(h, `/api/restore/reviews/${id}/apply`, {
      overwrite: [],
      skipNew: [],
      expect: { new: 300, overwrite: 0 },
    });
    assert.equal(res.status, 202);
    assert.equal(h.restore.isActive(), true);
    const run = await post(h, "/api/backup/runs", { projects: ["story"] });
    assert.equal(run.status, 409);
    assert.equal((await json(run)).code, "restore-active");
    const prune = await post(h, "/api/backup/projects/story/prune", { backupId: "2026-12-13_190405" });
    assert.equal(prune.status, 409);
    await waitReview(h, id, ["done"]);
    assert.equal(h.restore.isActive(), false);
  });
  it("refuses a review and an apply while a backup run is active", async () => {
    const h = rharness();
    const { id } = await ready(h, [{ path: "previews/a.png" }]);
    const started = await post(h, "/api/backup/runs", { projects: ["story"] });
    assert.equal(started.status, 202);
    const review = await post(h, "/api/restore/reviews", {
      project: "story",
      backupId: "2026-12-13_190405",
      folder: "manual",
    });
    const apply = await post(h, `/api/restore/reviews/${id}/apply`, {
      overwrite: [],
      skipNew: [],
      expect: { new: 1, overwrite: 0 },
    });
    assert.equal(review.status, 409);
    assert.equal(apply.status, 409);
    assert.equal(fs.existsSync(path.join(h.project, "previews", "a.png")), false);
  });
});
