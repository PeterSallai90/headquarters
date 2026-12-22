// #130 AC 10 (#146): the restore review's progress moves during the path checks. No clocks: a file system
// call or the git call is held back and the progress is read while the review waits for it.
// Run: node --test tests/server/restore-progress.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, it, mock } from "node:test";
import { createGhRunner, type GhRunner } from "../../src/server/github/gh.ts";
import {
  forgeBackup,
  get,
  type Json,
  json,
  post,
  type RHarness,
  rharness,
  setFolder,
  waitReview,
} from "../helpers/restore-app.ts";

afterEach(() => mock.restoreAll());

const COUNT = 40;
const name = (i: number) => `previews/f${String(i).padStart(2, "0")}.png`;

/** Holds the first call that matches until released. */
function gate() {
  let arrive: () => void = () => {};
  let release: () => void = () => {};
  const reached = new Promise<void>((r) => (arrive = r));
  const released = new Promise<void>((r) => (release = r));
  let held = false;
  const pass = async () => {
    if (held) return;
    held = true;
    arrive();
    await released;
  };
  return { reached, release, pass };
}

/** Holds the first `fn` call on the project's (not the backup's) copy of `rel`. */
function holdProjectCall(h: RHarness, fn: "realpath" | "open", rel: string) {
  const g = gate();
  const backups = [h.backupRoot, fs.realpathSync.native(h.backupRoot)];
  const suffix = path.join(...rel.split("/"));
  const real = fs.promises[fn] as (...a: unknown[]) => Promise<unknown>;
  mock.method(fs.promises, fn, async (...a: unknown[]) => {
    const file = String(a[0]);
    if (file.endsWith(suffix) && !backups.some((b) => file.startsWith(b))) await g.pass();
    return real(...a);
  });
  return g;
}

/** 40 ignored files that are the same in the backup and in the project, so each one is compared. */
async function identical(git?: GhRunner): Promise<RHarness> {
  const h = rharness(git ? { git } : {});
  await setFolder(h);
  fs.mkdirSync(path.join(h.project, "previews"), { recursive: true });
  const entries = Array.from({ length: COUNT }, (_, i) => ({ path: name(i), content: `c${i}` }));
  for (const e of entries) fs.writeFileSync(path.join(h.project, ...e.path.split("/")), e.content);
  forgeBackup(h, entries);
  return h;
}

async function begin(h: RHarness): Promise<string> {
  const res = await post(h, "/api/restore/reviews", {
    project: "story",
    backupId: "2026-12-13_190405",
    folder: "manual",
  });
  assert.equal(res.status, 202);
  return (await json(res)).reviewId;
}
const read = async (h: RHarness, id: string): Promise<Json> => json(await get(h, `/api/restore/reviews/${id}`));

/** The progress while the review waits at the gate. */
async function progressAt(h: RHarness, id: string, g: ReturnType<typeof gate>) {
  await g.reached;
  const r = await read(h, id);
  assert.equal(r.state, "reviewing");
  assert.equal(r.progress.total, COUNT);
  assert.ok(r.progress.done < COUNT, `done ${r.progress.done} before the last check has finished`);
  return r.progress.done as number;
}

describe("#130 AC10 the restore review's progress", () => {
  it("is above 0 while the file comparison has not started", async () => {
    const h = await identical();
    const compare = holdProjectCall(h, "open", name(0));
    const id = await begin(h);
    const done = await progressAt(h, id, compare);
    compare.release();
    await waitReview(h, id, ["ready"]);
    assert.ok(done > 0, "done is still 0 after all path checks");
  });

  it("advances in every pass before and after the git check-ignore call", async () => {
    const real = createGhRunner({ command: "git" });
    const ignoreCall = gate();
    const h = await identical(async (args, o) => {
      if (args.includes("check-ignore")) await ignoreCall.pass();
      return real(args, o);
    });
    // The first path of the project is first resolved after the pass over the backup's files.
    const firstProjectPass = holdProjectCall(h, "realpath", name(0));
    const id = await begin(h);
    const afterBackupPass = await progressAt(h, id, firstProjectPass);
    firstProjectPass.release();
    const atGit = await progressAt(h, id, ignoreCall);
    const compare = holdProjectCall(h, "open", name(0));
    ignoreCall.release();
    const atCompare = await progressAt(h, id, compare);
    compare.release();
    assert.equal((await waitReview(h, id, ["ready"])).summary.identical, COUNT);
    assert.ok(afterBackupPass > 0, `after the backup's files: ${afterBackupPass}`);
    assert.ok(atGit > afterBackupPass, `at git: ${atGit}, before: ${afterBackupPass}`);
    assert.ok(atCompare > atGit, `at the comparison: ${atCompare}, at git: ${atGit}`);
  });

  it("has not reached the total while the last file is still compared", async () => {
    const h = await identical();
    const compare = holdProjectCall(h, "open", name(COUNT - 1));
    const id = await begin(h);
    await progressAt(h, id, compare);
    compare.release();
    await waitReview(h, id, ["ready"]);
  });

  it("never goes down or passes the total, also with refused and unreadable entries", async () => {
    const h = rharness();
    await setFolder(h);
    const dir = forgeBackup(h, [
      { path: "previews/new.png" },
      { path: "previews/gone.png" },
      { path: "../outside.png" },
      { path: "src/not-ignored.ts" },
      { path: "CLAUDE.md", source: "tracked" },
    ]);
    fs.rmSync(path.join(dir, "files", "previews", "gone.png"));
    const id = await begin(h);
    const seen: number[] = [];
    let r = await read(h, id);
    while (r.state === "reviewing") {
      if (r.progress) {
        assert.equal(r.progress.total, 4);
        seen.push(r.progress.done);
      }
      // app.request answers in microtasks only: without this turn the review's file calls never finish.
      await new Promise((next) => setImmediate(next));
      r = await read(h, id);
    }
    assert.equal(r.state, "ready");
    assert.deepEqual(
      seen,
      [...seen].sort((a, b) => a - b),
    );
    assert.ok(
      seen.every((n) => n >= 0 && n <= 4),
      seen.join(","),
    );
    assert.equal(r.summary.new, 1);
    assert.equal(r.summary.unreadable, 1);
    assert.equal(r.summary.refused, 2);
  });

  it("ends correctly for a backup without ignored files", async () => {
    const h = rharness();
    await setFolder(h);
    forgeBackup(h, [{ path: "CLAUDE.md", source: "tracked" }]);
    const r = await waitReview(h, await begin(h), ["ready", "blocked"]);
    assert.equal(r.state, "ready");
    assert.equal(r.progress, null);
    assert.equal(r.summary["in-git"], 1);
  });
});
