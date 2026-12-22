// #68 AC 6-10 and 12: an automatic run, its pruning, failures and status. Real git fixtures in a temp folder,
// injected clock, a gated or failing CopyFs. Run: node --test tests/server/auto-run.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { realCopyFs } from "../../src/server/backup/copy.ts";
import {
  aharness,
  autoIds,
  backupStatus,
  createGate,
  DAY,
  enableAuto,
  FIXTURE,
  failingFs,
  forgeAuto,
  forgeAutoAgo,
  forgeBackup,
  get,
  HOUR,
  type Json,
  json,
  logLines,
  makeRepo,
  post,
  readManifest,
  runBackup,
  SECRET,
  STAMP,
  setFolder,
  settle,
  sleep,
  snapshot,
  startAutoAndSettle,
  tickAndSettle,
  until,
  waitRun,
} from "../helpers/auto-app.ts";
import { waitForProgress } from "../helpers/progress.ts";

const manifestOf = (h: ReturnType<typeof aharness>, id: string, project = "story") =>
  readManifest(path.join(h.autoRoot, project, id));
const paths = (m: Json) => (m.files as { path: string; source: string }[]).map((f) => `${f.source}:${f.path}`).sort();

describe("#68 AC6 an automatic backup holds the same files as a manual one", () => {
  it("same file list, layout and rules; kind auto; into the automatic folder", async () => {
    const h = aharness();
    await setFolder(h);
    await enableAuto(h);
    await runBackup(h, ["story"]);
    const manual = readManifest(
      path.join(h.backupRoot, "story", fs.readdirSync(path.join(h.backupRoot, "story"))[0] as string),
    );
    assert.equal(manual.kind, "manual");
    h.clock.now = new Date(h.clock.now.getTime() + HOUR);
    await startAutoAndSettle(h);
    const ids = autoIds(h);
    assert.equal(ids.length, 1);
    const m = manifestOf(h, ids[0] as string);
    assert.equal(m.kind, "auto");
    assert.equal(m.format, "headquarters-backup");
    assert.equal(m.version, 1);
    assert.equal(m.project, "story");
    assert.deepEqual(paths(m), paths(manual));
    assert.deepEqual(m.rules, manual.rules);
    assert.deepEqual(m.excluded, manual.excluded);
    const files = path.join(h.autoRoot, "story", ids[0] as string, "files");
    assert.equal(fs.readFileSync(path.join(files, ".claude", "state", "s.json"), "utf8").includes(SECRET), true);
    assert.equal(fs.existsSync(path.join(files, "previews", "p.png")), true);
    assert.equal(fs.existsSync(path.join(files, "node_modules")), false);
    // nothing went to the manual folder
    assert.equal(fs.readdirSync(path.join(h.backupRoot, "story")).length, 1);
  });

  it("the dated folder name is the local time of the clock", async () => {
    const h = aharness();
    await enableAuto(h);
    await startAutoAndSettle(h);
    assert.deepEqual(autoIds(h), [STAMP]);
  });

  it("the log has kind auto lines and never a file name or path; manual lines say kind manual", async () => {
    const h = aharness();
    await setFolder(h);
    await enableAuto(h);
    await runBackup(h, ["story"]);
    h.clock.now = new Date(h.clock.now.getTime() + HOUR);
    await startAutoAndSettle(h);
    const lines = logLines(h);
    assert.deepEqual(
      lines.map((l) => [l.kind, l.action, l.result]),
      [
        ["manual", "backup", "done"],
        ["auto", "backup", "done"],
      ],
    );
    const text = JSON.stringify(lines);
    for (const bad of [h.autoRoot, h.backupRoot, h.project, "p.png", "s.json", SECRET]) {
      assert.equal(text.includes(bad), false, bad);
    }
  });

  it("restore lists it with folder auto and a review with folder auto opens it; the folder names must match", async () => {
    const h = aharness();
    await setFolder(h);
    await enableAuto(h);
    await startAutoAndSettle(h);
    const id = autoIds(h)[0] as string;
    const st = await json(await get(h, "/api/restore"));
    assert.equal(st.autoFolder.set, true);
    const listed = st.projects[0].backups.find((b: Json) => b.backupId === id);
    assert.equal(listed.folder, "auto");
    assert.equal(listed.kind, "auto");
    const res = await post(h, "/api/restore/reviews", { project: "story", backupId: id, folder: "auto" });
    assert.equal(res.status, 202);
    const { reviewId } = await json(res);
    const until2 = Date.now() + 30_000;
    let review: Json;
    for (;;) {
      review = await json(await get(h, `/api/restore/reviews/${reviewId}`));
      if (review.state === "ready" || review.state === "blocked") break;
      assert.ok(Date.now() < until2, "review stuck");
      await sleep(25);
    }
    assert.equal(review.folder, "auto");
    // the same id asked in the manual folder is not found
    const wrong = await post(h, "/api/restore/reviews", { project: "story", backupId: id, folder: "manual" });
    assert.ok(wrong.status >= 400, "manual folder has no such backup");
    // the request needs exactly three keys, and folder is manual or auto
    assert.equal((await post(h, "/api/restore/reviews", { project: "story", backupId: id })).status, 400);
    assert.equal(
      (await post(h, "/api/restore/reviews", { project: "story", backupId: id, folder: "other" })).status,
      400,
    );
  });

  it("restore lists manual and automatic backups together, each with its folder", async () => {
    const h = aharness();
    await setFolder(h);
    await enableAuto(h);
    forgeBackup(h, [{ path: "previews/m.png" }], { stamp: "2026-12-01_100000", createdAt: "2026-12-01T09:00:00.000Z" });
    forgeAuto(h, { stamp: "2026-12-02_100000", createdAt: "2026-12-02T09:00:00.000Z" });
    const st = await json(await get(h, "/api/restore"));
    const list = st.projects[0].backups.map((b: Json) => [b.backupId, b.folder]);
    assert.deepEqual(list.sort(), [
      ["2026-12-01_100000", "manual"],
      ["2026-12-02_100000", "auto"],
    ]);
  });
});

describe("#68 AC7 keeping the configured number of versions", () => {
  it("keep 3 with 3 automatic backups: the new one is made and the oldest is deleted, no question", async () => {
    const h = aharness({ large: 1 }); // a large-backup question would hang the run
    await enableAuto(h, { keep: 3 });
    const a = forgeAutoAgo(h, 1 * DAY);
    const b = forgeAutoAgo(h, 2 * DAY);
    const c = forgeAutoAgo(h, 3 * DAY);
    await startAutoAndSettle(h);
    const ids = autoIds(h);
    assert.equal(ids.length, 3);
    assert.ok(ids.includes(STAMP));
    assert.ok(ids.includes(a.stamp));
    assert.ok(ids.includes(b.stamp));
    assert.equal(fs.existsSync(c.dir), false);
    const lines = logLines(h);
    assert.deepEqual(
      lines.map((l) => [l.kind, l.action, l.result, l.backupId]),
      [
        ["auto", "backup", "done", STAMP],
        ["auto", "prune", "removed", c.stamp],
      ],
    );
  });

  it("below the number nothing is deleted", async () => {
    const h = aharness();
    await enableAuto(h, { keep: 3 });
    forgeAutoAgo(h, DAY);
    await startAutoAndSettle(h);
    assert.equal(autoIds(h).length, 2);
    assert.equal(logLines(h).filter((l) => l.action === "prune").length, 0);
  });

  it("lowering the number from 5 to 2 with 5 present leaves 2 after the next run", async () => {
    const h = aharness();
    await enableAuto(h, { keep: 5 });
    const seeds = [1, 2, 3, 4, 5].map((n) => forgeAutoAgo(h, n * DAY));
    await enableAuto(h, { keep: 2 });
    await startAutoAndSettle(h);
    const ids = autoIds(h);
    assert.deepEqual(ids, [seeds[0]?.stamp, STAMP].sort());
    assert.equal(logLines(h).filter((l) => l.action === "prune").length, 4);
  });

  it("keep 1 leaves only the new backup", async () => {
    const h = aharness();
    await enableAuto(h, { keep: 1 });
    forgeAutoAgo(h, DAY);
    await startAutoAndSettle(h);
    assert.deepEqual(autoIds(h), [STAMP]);
  });

  it("pruning is per project: another project's backups are untouched", async () => {
    const h = aharness({ projects: 2 });
    await enableAuto(h, { keep: 1 });
    const mine = forgeAutoAgo(h, DAY, "story");
    const theirs = forgeAutoAgo(h, DAY, "story-1");
    await startAutoAndSettle(h, ["story"]);
    assert.equal(fs.existsSync(mine.dir), false);
    assert.equal(fs.existsSync(theirs.dir), true);
  });

  it("an automatic run makes no question state and never asks about the large backup", async () => {
    const h = aharness({ large: 1 });
    await enableAuto(h);
    const r = await h.service.startAuto(["story"]);
    assert.equal(r.ok, true);
    await settle(h);
    assert.equal(autoIds(h).length, 1);
  });
});

describe("#68 AC8 the automatic deletion touches only what it made", () => {
  it("manual, no-manifest, damaged, foreign, linked, non-id and loose entries all survive; a valid old one goes", async () => {
    const h = aharness();
    await enableAuto(h, { keep: 1 });
    const projectDir = path.join(h.autoRoot, "story");
    const valid = forgeAutoAgo(h, 20 * DAY);
    // a manual backup in the automatic folder
    const manual = forgeAuto(h, { stamp: "2026-11-01_100000", createdAt: "2026-11-01T09:00:00.000Z", kind: "manual" });
    // a dated folder without manifest, one with a damaged manifest
    const noManifest = path.join(projectDir, "2026-11-02_100000");
    fs.mkdirSync(path.join(noManifest, "files"), { recursive: true });
    fs.writeFileSync(path.join(noManifest, "files", "x.txt"), "x");
    const damaged = path.join(projectDir, "2026-11-03_100000");
    fs.mkdirSync(path.join(damaged, "files"), { recursive: true });
    fs.writeFileSync(path.join(damaged, "headquarters-backup.json"), "{");
    // another project's manifest under this project's folder
    const other = forgeAuto(h, {
      stamp: "2026-11-04_100000",
      createdAt: "2026-11-04T09:00:00.000Z",
      project: "story-1",
    });
    const foreign = path.join(projectDir, "2026-11-04_100000");
    fs.renameSync(other, foreign);
    // a link (junction on Windows) to a valid automatic backup that lives elsewhere
    const elsewhere = path.join(h.work, "elsewhere");
    const target = forgeAuto({ ...h, autoRoot: elsewhere } as never, {
      stamp: "2026-11-05_100000",
      createdAt: "2026-11-05T09:00:00.000Z",
    });
    const targetReal = path.join(elsewhere, "story", "2026-11-05_100000");
    assert.equal(target, targetReal);
    const link = path.join(projectDir, "2026-11-05_100000");
    fs.symlinkSync(targetReal, link, "junction");
    // a non-id folder and a loose file
    fs.mkdirSync(path.join(projectDir, "notes"));
    fs.writeFileSync(path.join(projectDir, "readme.txt"), "keep me");
    const before = snapshot(targetReal);

    await startAutoAndSettle(h);

    for (const keep of [
      manual,
      noManifest,
      damaged,
      foreign,
      link,
      path.join(projectDir, "notes"),
      path.join(projectDir, "readme.txt"),
    ]) {
      assert.equal(fs.existsSync(keep), true, keep);
    }
    assert.deepEqual(snapshot(targetReal), before, "the link target is untouched");
    assert.equal(fs.existsSync(valid.dir), false, "the valid old automatic backup is deleted");
    assert.equal(fs.existsSync(path.join(projectDir, STAMP)), true);
    const pruned = logLines(h).filter((l) => l.action === "prune");
    assert.deepEqual(
      pruned.map((l) => l.backupId),
      [valid.stamp],
    );
  });

  it("the just-made backup survives even when the clock was set back (it sorts oldest)", async () => {
    const h = aharness();
    await enableAuto(h, { keep: 2 });
    const a = forgeAuto(h, { stamp: "2026-12-20_100000", createdAt: "2026-12-20T09:00:00.000Z" });
    const b = forgeAuto(h, { stamp: "2026-12-21_100000", createdAt: "2026-12-21T09:00:00.000Z" });
    await startAutoAndSettle(h); // the clock is 2026-12-13: older than both
    assert.equal(fs.existsSync(path.join(h.autoRoot, "story", STAMP)), true, "just made");
    assert.equal(fs.existsSync(a), false, "the oldest of the others goes");
    assert.equal(fs.existsSync(b), true);
  });

  it("the manual remove route still refuses an automatic backup", async () => {
    const h = aharness();
    await setFolder(h);
    const first = "2026-11-01_100000";
    for (let i = 1; i <= 6; i++) {
      forgeBackup(h, [{ path: "previews/a.png" }], {
        stamp: `2026-11-0${i}_100000`,
        createdAt: `2026-11-0${i}T09:00:00.000Z`,
        kind: "auto",
      });
    }
    const res = await post(h, "/api/backup/projects/story/prune", { backupId: first });
    assert.equal(res.status, 409);
    assert.equal(fs.existsSync(path.join(h.backupRoot, "story", first)), true);
  });

  it("a project with nothing to back up deletes nothing", async () => {
    const h = aharness({ makeProject: (f) => makeRepo(f, {}) });
    await enableAuto(h, { keep: 1 });
    const seeds = [1, 2].map((n) => forgeAutoAgo(h, n * DAY));
    await startAutoAndSettle(h);
    for (const s of seeds) assert.equal(fs.existsSync(s.dir), true);
    assert.deepEqual(
      logLines(h).map((l) => [l.kind, l.result]),
      [["auto", "nothing"]],
    );
  });
});

describe("#68 AC9 a failure: no pop-up, one sentence, a log line, nothing deleted", () => {
  const sentences = async (h: ReturnType<typeof aharness>) => {
    const s = await backupStatus(h);
    return s.projects[0].autoFailure as string | null;
  };
  const noPath = (h: ReturnType<typeof aharness>, text: string | null) => {
    for (const p of [h.autoRoot, h.backupRoot, h.project, h.work]) assert.equal((text ?? "").includes(p), false);
  };

  it("a missing automatic folder: failure sentence without a path, failed log line, status shows it", async () => {
    const h = aharness({ autoRootExists: false });
    await enableAuto(h);
    await tickAndSettle(h);
    const text = await sentences(h);
    assert.ok(text && text.length > 0 && !text.startsWith("Last automatic backup failed"));
    noPath(h, text);
    const line = logLines(h).find((l) => l.kind === "auto");
    assert.ok(String(line?.result).startsWith("failed:"), JSON.stringify(line));
  });

  it("a full disk (ENOSPC): no deletion, no unfinished folder, 'The backup folder is full.', failed:disk-full", async () => {
    // a service with a failing CopyFs
    const f = aharness({ fs: failingFs("", "ENOSPC") }); // every file write fails
    await enableAuto(f, { keep: 3 });
    const seeds = [1, 2, 3].map((n) => forgeAutoAgo(f, n * DAY));
    await startAutoAndSettle(f);
    assert.deepEqual(autoIds(f), seeds.map((s) => s.stamp).sort());
    const text = await sentences(f);
    assert.ok(text?.includes("The backup folder is full."), String(text));
    noPath(f, text);
    assert.deepEqual(
      logLines(f).map((l) => [l.kind, l.action, l.result]),
      [["auto", "backup", "failed:disk-full"]],
    );
  });

  it("a missing project folder: failed:folder-not-found, older versions stay", async () => {
    const h = aharness();
    await enableAuto(h, { keep: 2 });
    const seeds = [1, 2].map((n) => forgeAutoAgo(h, n * DAY));
    fs.rmSync(h.project, { recursive: true, force: true });
    await startAutoAndSettle(h);
    assert.deepEqual(autoIds(h), seeds.map((s) => s.stamp).sort());
    assert.deepEqual(
      logLines(h).map((l) => [l.kind, l.result]),
      [["auto", "failed:folder-not-found"]],
    );
    const text = await sentences(h);
    assert.equal(text, "The project folder was not found.");
  });

  it("the next successful automatic backup of the project clears the failure", async () => {
    const h = aharness({ autoRootExists: false });
    await enableAuto(h, { frequency: "hourly" });
    await tickAndSettle(h);
    assert.ok(await sentences(h));
    fs.mkdirSync(h.autoRoot);
    h.clock.now = new Date(h.clock.now.getTime() + 61 * 60_000);
    await tickAndSettle(h);
    assert.equal(autoIds(h).length, 1);
    assert.equal(await sentences(h), null);
  });

  it("a failure of one project does not stop another project in the same run", async () => {
    const h = aharness({ projects: 2 });
    await enableAuto(h);
    fs.rmSync(h.project, { recursive: true, force: true });
    await startAutoAndSettle(h, ["story", "story-1"]);
    assert.equal(autoIds(h, "story-1").length, 1);
    const s = await backupStatus(h);
    assert.ok(s.projects[0].autoFailure);
    assert.equal(s.projects[1].autoFailure, null);
  });
});

describe("#68 AC10 status: the last automatic backup", () => {
  it("null and 0 when there is none; manual backups are not counted", async () => {
    const h = aharness();
    await setFolder(h);
    await enableAuto(h);
    forgeBackup(h, [{ path: "previews/m.png" }], { kind: "manual" });
    const s = await backupStatus(h);
    assert.equal(s.projects[0].lastAutoBackup, null);
    assert.equal(s.projects[0].autoBackups, 0);
    assert.equal(s.projects[0].autoFailure, null);
    assert.equal(s.activeKind, null);
    assert.equal(s.auto.enabled, true);
    assert.equal(s.auto.problem, null);
  });

  it("the newest automatic backup's time, the count, and the manual 'lastBackup' stays manual", async () => {
    const h = aharness();
    await setFolder(h);
    await enableAuto(h);
    forgeAuto(h, { stamp: "2026-12-01_100000", createdAt: "2026-12-01T09:00:00.000Z" });
    forgeAuto(h, { stamp: "2026-12-05_100000", createdAt: "2026-12-05T09:00:00.000Z" });
    forgeBackup(h, [{ path: "previews/m.png" }], { stamp: "2026-12-09_100000", createdAt: "2026-12-09T09:00:00.000Z" });
    const s = await backupStatus(h);
    assert.equal(s.projects[0].lastAutoBackup, "2026-12-05T09:00:00.000Z");
    assert.equal(s.projects[0].autoBackups, 2);
    assert.equal(s.projects[0].lastBackup, "2026-12-09T09:00:00.000Z");
    assert.equal(s.projects[0].backups, 1);
  });

  it("with automatic backup off the status says so and a bad automatic folder is a problem sentence", async () => {
    const h = aharness({ autoRootExists: false });
    await enableAuto(h, { enabled: false });
    let s = await backupStatus(h);
    assert.equal(s.auto.enabled, false);
    await enableAuto(h);
    s = await backupStatus(h);
    assert.equal(s.auto.enabled, true);
    assert.equal(typeof s.auto.problem, "string");
    assert.equal(s.auto.problem.includes(h.autoRoot), false);
  });
});

describe("#68 AC11 one lock for manual runs, automatic runs and restores", () => {
  it("a manual start during an automatic run answers 409 auto-active and writes a log line", async () => {
    const gate = createGate();
    const h = aharness({ fs: gate.fs });
    await setFolder(h);
    await enableAuto(h);
    gate.hold(h.autoRoot);
    await h.service.startAuto(["story"]);
    await gate.reached;
    assert.equal((await backupStatus(h)).activeKind, "auto");
    const res = await post(h, "/api/backup/runs", { projects: ["story"] });
    assert.equal(res.status, 409);
    assert.equal((await json(res)).code, "auto-active");
    assert.ok(logLines(h).some((l) => l.result === "refused:auto-active" && l.kind === "manual"));
    gate.release();
    await settle(h);
    assert.equal(autoIds(h).length, 1);
    assert.equal((await backupStatus(h)).activeKind, null);
  });

  it("both settings saves and the restore start answer 409 during an automatic run", async () => {
    const gate = createGate();
    const h = aharness({ fs: gate.fs });
    await setFolder(h);
    await enableAuto(h);
    const old = forgeAutoAgo(h, 30 * DAY);
    gate.hold(h.autoRoot);
    await h.service.startAuto(["story"]);
    await gate.reached;
    const sib = path.join(h.work, "sibling");
    fs.mkdirSync(sib);
    const a = await post(h, "/api/settings/auto-backup", { enabled: true, frequency: "hourly", folder: sib, keep: 3 });
    assert.equal(a.status, 409);
    const m = await post(h, "/api/settings/backup-folder", { folder: sib });
    assert.equal(m.status, 409);
    const r = await post(h, "/api/restore/reviews", { project: "story", backupId: old.stamp, folder: "auto" });
    assert.equal(r.status, 409);
    gate.release();
    await settle(h);
  });

  it("an automatic run due during a manual run is deferred with exactly one line and runs at the first tick after", async () => {
    const gate = createGate();
    const h = aharness({ fs: gate.fs });
    await setFolder(h);
    await enableAuto(h);
    gate.hold(h.backupRoot);
    const res = await post(h, "/api/backup/runs", { projects: ["story"] });
    assert.equal(res.status, 202);
    const { runId } = await json(res);
    await gate.reached;
    await h.scheduler.tick();
    h.clock.now = new Date(h.clock.now.getTime() + 60_000);
    await h.scheduler.tick();
    assert.equal(autoIds(h).length, 0);
    assert.equal(logLines(h).filter((l) => l.result === "deferred").length, 1);
    assert.equal(logLines(h).find((l) => l.result === "deferred")?.kind, "auto");
    gate.release();
    await waitRun(h, runId);
    h.clock.now = new Date(h.clock.now.getTime() + 60_000);
    await tickAndSettle(h);
    assert.equal(autoIds(h).length, 1);
    assert.equal(logLines(h).filter((l) => l.result === "deferred").length, 1);
  });

  it("a manual run that waits for the large-backup answer defers the automatic run and is not replaced by it", async () => {
    const h = aharness({ large: 1 });
    await setFolder(h);
    await enableAuto(h);
    const res = await post(h, "/api/backup/runs", { projects: ["story"] });
    assert.equal(res.status, 202);
    const { runId } = await json(res);
    await waitRun(h, runId, ["confirm"]);
    await h.scheduler.tick();
    await sleep(100);
    assert.equal(autoIds(h).length, 0);
    assert.equal(logLines(h).filter((l) => l.result === "deferred").length, 1);
    const still = await json(await get(h, `/api/backup/runs/${runId}`));
    assert.equal(still.state, "confirm");
    const c = await post(h, `/api/backup/runs/${runId}/confirm`, { proceed: false });
    assert.equal(c.status, 200);
    await waitRun(h, runId);
    h.clock.now = new Date(h.clock.now.getTime() + 60_000);
    await tickAndSettle(h);
    assert.equal(autoIds(h).length, 1);
  });

  it("an automatic run due during a restore is deferred once and runs when the restore has ended", async () => {
    const h = aharness();
    await enableAuto(h);
    h.restoreActive.on = true;
    await h.scheduler.tick();
    h.clock.now = new Date(h.clock.now.getTime() + 60_000);
    await h.scheduler.tick();
    await settle(h);
    assert.equal(autoIds(h).length, 0);
    assert.equal(logLines(h).filter((l) => l.result === "deferred").length, 1);
    h.restoreActive.on = false;
    h.clock.now = new Date(h.clock.now.getTime() + 60_000);
    await tickAndSettle(h);
    assert.equal(autoIds(h).length, 1);
  });

  it("a long automatic run that is still going when the next check comes writes no deferred line", async () => {
    const gate = createGate();
    const h = aharness({ fs: gate.fs });
    await setFolder(h);
    await enableAuto(h);
    gate.hold(h.autoRoot);
    await h.service.startAuto(["story"]);
    await gate.reached;
    await h.scheduler.tick();
    h.clock.now = new Date(h.clock.now.getTime() + 60_000);
    await h.scheduler.tick();
    assert.equal(logLines(h).filter((l) => l.result === "deferred").length, 0);
    gate.release();
    await settle(h);
  });

  it("two automatic starts at once: one runs, the other is refused", async () => {
    const h = aharness();
    await enableAuto(h);
    const [a, b] = await Promise.all([h.service.startAuto(["story"]), h.service.startAuto(["story"])]);
    assert.equal([a, b].filter((r: Json) => r.ok).length, 1);
    await settle(h);
    assert.equal(autoIds(h).length, 1);
  });
});

describe("#68 AC12 nothing is written to the project, and the UI stays free", () => {
  it("the project tree is identical before and after an automatic run", async () => {
    const h = aharness();
    await enableAuto(h);
    const before = snapshot(h.project);
    await startAutoAndSettle(h);
    assert.deepEqual(snapshot(h.project), before);
    assert.equal(autoIds(h).length, 1);
  });

  // The event loop limit is measured by npm run test:perf; auto-run-responsive.test.ts covers blocking.
  it("5,000 small files: the run finishes and /api/projects answers meanwhile", { timeout: 600_000 }, async (t) => {
    const ignored: Record<string, string> = {};
    for (let i = 0; i < 5000; i++) ignored[`previews/f${i}.png`] = `data ${i}`;
    let written = 0;
    const h = aharness({
      fs: {
        ...realCopyFs,
        open: (p, flags) => {
          if (flags === "wx") written++;
          return realCopyFs.open(p, flags);
        },
      },
      makeProject: (f) => makeRepo(f, { gitignore: FIXTURE.gitignore, tracked: { "CLAUDE.md": "x" }, ignored }),
    });
    await enableAuto(h);
    // Progress of the scan, before the first file is written: its checks of the preview files. The polls of
    // /api/projects never touch these files, so they do not count.
    let scanned = 0;
    const lstat = fs.promises.lstat;
    t.mock.method(fs.promises, "lstat", (...a: Parameters<typeof lstat>) => {
      if (String(a[0]).includes("previews")) scanned++;
      return lstat(...a);
    });
    const started = await h.service.startAuto(["story"]);
    assert.equal((started as Json).ok, true);
    let answered = 0;
    await waitForProgress(
      async () => {
        if (!h.service.isRunActive()) return true;
        const res = await get(h, "/api/projects");
        assert.equal(res.status, 200);
        answered++;
        return false;
      },
      () => `${written} files written, ${scanned} files checked`,
      120_000,
      "the automatic run",
    );
    assert.ok(answered > 0, "the page answered while the run was going");
    const m = manifestOf(h, autoIds(h)[0] as string);
    assert.equal(m.totals.files, 5002); // 5,000 ignored previews, CLAUDE.md and the always-included .gitignore
  });
});

void until;
void HOUR;
