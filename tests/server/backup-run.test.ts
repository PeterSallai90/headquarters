// #63: the backup run through the HTTP API, with real git repositories in a temp folder.
// Names to match: src/server/backup/service.ts createBackupService({ registry, settings, git, log, now, repoRoot,
// largeBackupBytes? }); src/server/backup/backup-log.ts createBackupLog(file); createApp option `backup`.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  ABSENT,
  backupDir,
  EXPECTED_SOURCES,
  FIXTURE,
  get,
  harness,
  type Json,
  json,
  makeRepo,
  post,
  readManifest,
  runBackup,
  SECRET,
  STAMP,
  setFolder,
  sha,
  snapshot,
  waitRun,
} from "../helpers/backup-app.ts";

const walkFiles = (root: string): string[] => {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const abs = path.join(d, e.name);
      if (e.isDirectory()) walk(abs);
      else out.push(path.relative(root, abs).split(path.sep).join("/"));
    }
  };
  if (fs.existsSync(root)) walk(root);
  return out.sort();
};

async function done(h: ReturnType<typeof harness>, ids = ["story"]) {
  await setFolder(h);
  const run = await runBackup(h, ids);
  return run;
}

describe("#63 AC 1: no backup folder", () => {
  it("refuses a run with no-folder, and the status says the folder is not set", async () => {
    const h = harness();
    const res = await post(h, "/api/backup/runs", { projects: ["story"] });
    assert.equal(res.status, 400);
    assert.equal((await json(res)).code, "no-folder");
    const status = await json(await get(h, "/api/backup"));
    assert.equal(status.folder.set, false);
  });
  it("refuses a run when the saved folder no longer passes the check", async () => {
    const h = harness();
    await setFolder(h);
    fs.rmSync(h.backupRoot, { recursive: true });
    const res = await post(h, "/api/backup/runs", { projects: ["story"] });
    assert.equal(res.status, 400);
    assert.equal((await json(res)).ok, false);
  });
});

describe("#63 AC 2/5: status", () => {
  it("shows never, then the newest complete backup; folders without a manifest are ignored", async () => {
    const h = harness();
    await setFolder(h);
    let s = await json(await get(h, "/api/backup"));
    assert.equal(s.projects[0].lastBackup, null);
    assert.equal(s.projects[0].backups, 0);
    await runBackup(h, ["story"]);
    fs.mkdirSync(path.join(h.backupRoot, "story", "2099-01-01_000000", "files"), { recursive: true });
    s = await json(await get(h, "/api/backup"));
    assert.equal(s.folder.set, true);
    assert.equal(s.projects[0].backups, 1);
    assert.equal(typeof s.projects[0].lastBackup, "string");
    assert.ok(!s.projects[0].lastBackup.startsWith("2099"));
  });
});

describe("#63 AC 3/4/15: what is copied", () => {
  it("copies ignored and always-included files with source marks, once each, exclusion wins", async () => {
    const h = harness();
    const run = await done(h);
    assert.equal(run.state, "done");
    const dir = backupDir(h, "story", STAMP);
    const files = walkFiles(path.join(dir, "files"));
    assert.deepEqual(files, Object.keys(EXPECTED_SOURCES).sort());
    for (const a of ABSENT) assert.ok(!files.includes(a), a);
    const m = readManifest(dir);
    assert.equal(m.format, "headquarters-backup");
    assert.equal(m.version, 1);
    assert.equal(m.kind, "manual");
    assert.equal(m.project, "story");
    assert.equal(m.backupId, STAMP);
    assert.ok(!Number.isNaN(Date.parse(m.createdAt)));
    assert.ok(Array.isArray(m.rules.excluded) && m.rules.excluded.length > 0);
    assert.ok(m.rules.alwaysIncluded.includes("**/CLAUDE.md"));
    const paths = m.files.map((f: Json) => f.path);
    assert.equal(new Set(paths).size, paths.length);
    assert.deepEqual([...paths].sort(), Object.keys(EXPECTED_SOURCES).sort());
    for (const f of m.files) {
      assert.equal(f.source, EXPECTED_SOURCES[f.path], f.path);
      const copy = path.join(dir, "files", ...f.path.split("/"));
      assert.equal(f.sha256, sha(copy));
      assert.equal(f.size, fs.statSync(copy).size);
      assert.equal(f.sha256, sha(path.join(h.projects[0]?.folder ?? "", ...f.path.split("/"))));
      assert.ok(!Number.isNaN(Date.parse(f.mtime)));
    }
    const bytes = m.files.reduce((n: number, f: Json) => n + f.size, 0);
    assert.equal(m.totals.files, m.files.length);
    assert.equal(m.totals.bytes, bytes);
    assert.equal(m.totals.bySource.ignored.files, 2);
    assert.equal(m.totals.bySource.tracked.files, 7);
    assert.equal(m.totals.bySource.untracked.files, 2);
    assert.ok(m.excluded.some((e: Json) => e.path.startsWith("node_modules")));
  });

  it("backs up a tracked file with uncommitted edits as it is on disk, source tracked", async () => {
    const h = harness();
    fs.writeFileSync(path.join(h.projects[0]?.folder ?? "", "CLAUDE.md"), "# edited after git add\n");
    await done(h);
    const dir = backupDir(h, "story", STAMP);
    assert.equal(fs.readFileSync(path.join(dir, "files", "CLAUDE.md"), "utf8"), "# edited after git add\n");
    const entry = readManifest(dir).files.find((f: Json) => f.path === "CLAUDE.md");
    assert.equal(entry.source, "tracked");
  });

  it("summary groups match the manifest totals and name the folder", async () => {
    const h = harness();
    const run = await done(h);
    const r = run.projects[0].result;
    const m = readManifest(backupDir(h, "story", STAMP));
    assert.equal(r.backupId, STAMP);
    assert.equal(r.files, m.totals.files);
    assert.equal(r.bytes, m.totals.bytes);
    assert.equal(r.groups.ignored.files, 2);
    assert.equal(r.groups.alwaysIncluded.files, 9);
    assert.equal(r.groups.ignored.bytes + r.groups.alwaysIncluded.bytes, m.totals.bytes);
    assert.equal(typeof r.folder, "string");
    assert.equal(run.projects[0].state, "done");
  });
});

describe("#63 AC 5: preview", () => {
  it("shows three groups with counts, sizes and reasons, and no project path", async () => {
    const h = harness();
    await setFolder(h);
    const res = await get(h, "/api/backup/projects/story/preview");
    assert.equal(res.status, 200);
    const text = await res.text();
    assert.ok(!text.includes(h.projects[0]?.folder ?? "?"));
    const p = JSON.parse(text);
    assert.equal(p.ok, true);
    assert.equal(p.ignored.files, 2);
    assert.ok(p.ignored.bytes > 0);
    assert.equal(p.alwaysIncluded.files, 9);
    const cat = (c: string) => p.alwaysIncluded.categories.find((x: Json) => x.category === c);
    assert.equal(cat("ai-team").files, 4);
    assert.equal(cat("ai-team").tracked, 3);
    assert.equal(cat("ai-team").untracked, 1);
    assert.equal(cat("docs").files, 2);
    assert.equal(cat("settings").files, 3);
    assert.ok(p.alwaysIncluded.paths.includes("docs/draft.md"));
    assert.ok(p.excluded.some((e: Json) => e.path.startsWith("node_modules") && e.reason.length > 3));
    assert.equal(p.totals.files, 11);
    assert.equal(fs.existsSync(path.join(h.backupRoot, "story")), false);
  });
  it("answers a plain error for a project that is not a git repository", async () => {
    const h = harness({
      makeProject: (f) => {
        fs.mkdirSync(f, { recursive: true });
      },
    });
    await setFolder(h);
    const p = await json(await get(h, "/api/backup/projects/story/preview"));
    assert.equal(p.ok, false);
    assert.equal(p.code, "not-a-repo");
  });
});

describe("#63 AC 7: nothing to back up", () => {
  it("creates no folder and leaves the last backup unchanged", async () => {
    const h = harness({
      makeProject: (f) => makeRepo(f, { tracked: { "src/app.ts": "x" }, untracked: { "README.md": "r" } }),
    });
    const run = await done(h);
    assert.equal(run.projects[0].state, "nothing");
    assert.equal(fs.existsSync(path.join(h.backupRoot, "story")), false);
    const s = await json(await get(h, "/api/backup"));
    assert.equal(s.projects[0].lastBackup, null);
    assert.match(fs.readFileSync(h.logFile, "utf8"), /"result":"nothing"/);
  });
});

describe("#63 AC 8: broken projects", () => {
  it("missing folder, plain folder and a subfolder of a repo fail per project; the others still run", async () => {
    const h = harness({
      projects: 4,
      makeProject: (f, i) => {
        if (i === 0) makeRepo(f, FIXTURE);
        if (i === 2) fs.mkdirSync(f, { recursive: true });
        if (i === 3) {
          makeRepo(`${f}-outer`, FIXTURE);
          const sub = path.join(`${f}-outer`, "sub");
          fs.mkdirSync(sub, { recursive: true });
          return sub;
        }
        return undefined; // i === 1: the folder is never created
      },
    });
    await setFolder(h);
    const run = await runBackup(h, ["story", "story-1", "story-2", "story-3"]);
    const by = Object.fromEntries(run.projects.map((p: Json) => [p.id, p]));
    assert.equal(by.story.state, "done");
    assert.equal(by["story-1"].state, "failed");
    assert.equal(by["story-1"].error.code, "folder-not-found");
    assert.equal(by["story-2"].error.code, "not-a-repo");
    assert.equal(by["story-3"].error.code, "not-a-repo");
    for (const id of ["story-1", "story-2", "story-3"]) {
      assert.equal(fs.existsSync(path.join(h.backupRoot, id)), false);
    }
    assert.ok(!JSON.stringify(run).includes(path.dirname(h.projects[0]?.folder ?? "?")));
  });
  it("names git when git is not installed", async () => {
    const h = harness({ git: async () => ({ kind: "missing" }) });
    await setFolder(h);
    const run = await runBackup(h, ["story"]);
    assert.equal(run.projects[0].error.code, "git-missing");
    assert.match(run.projects[0].error.message, /git/i);
    assert.equal(fs.existsSync(path.join(h.backupRoot, "story")), false);
  });
});

describe("#63 AC 6: large backup confirmation", () => {
  it("asks above the limit; no goes back without creating a folder and logs cancelled", async () => {
    const h = harness({ large: 20 });
    await setFolder(h);
    const res = await post(h, "/api/backup/runs", { projects: ["story"] });
    const { runId } = await json(res);
    const waiting = await waitRun(h, runId, ["confirm"]);
    assert.ok(waiting.large.files > 0 && waiting.large.bytes > 20);
    assert.equal(fs.existsSync(path.join(h.backupRoot, "story")), false);
    const c = await post(h, `/api/backup/runs/${runId}/confirm`, { proceed: false });
    assert.equal(c.status, 200);
    const end = await waitRun(h, runId);
    assert.equal(end.state, "cancelled");
    assert.equal(fs.existsSync(path.join(h.backupRoot, "story")), false);
    assert.match(fs.readFileSync(h.logFile, "utf8"), /"result":"cancelled"/);
  });
  it("yes finishes the backup", async () => {
    const h = harness({ large: 20 });
    await setFolder(h);
    const run = await runBackup(h, ["story"], true);
    assert.equal(run.state, "done");
    assert.ok(fs.existsSync(path.join(backupDir(h, "story", STAMP), "headquarters-backup.json")));
  });
  it("below the limit it starts without asking; confirm on such a run is refused", async () => {
    const h = harness();
    await setFolder(h);
    const { runId } = await json(await post(h, "/api/backup/runs", { projects: ["story"] }));
    const end = await waitRun(h, runId);
    assert.equal(end.large, null);
    const c = await post(h, `/api/backup/runs/${runId}/confirm`, { proceed: true });
    assert.equal(c.status, 409);
  });
});

describe("#63 AC 10: unreadable files and links", () => {
  it("does not follow a symbolic link inside an ignored folder and lists it as skipped", async (t) => {
    const h = harness();
    const outside = path.join(path.dirname(h.projects[0]?.folder ?? ""), "outside-secret.txt");
    fs.writeFileSync(outside, "OUTSIDE-CONTENT");
    try {
      fs.symlinkSync(outside, path.join(h.projects[0]?.folder ?? "", "previews", "link.txt"), "file");
    } catch {
      t.skip("symbolic links are not allowed here");
      return;
    }
    const run = await done(h);
    const r = run.projects[0].result;
    assert.ok(r.skipped.some((s: Json) => s.path === "previews/link.txt" && s.reason === "link"));
    const files = walkFiles(path.join(backupDir(h, "story", STAMP), "files"));
    assert.ok(!files.includes("previews/link.txt"));
    assert.ok(r.skippedCount >= 1);
  });
  it("skips a file that cannot be read and still backs up the rest", async (t) => {
    if (process.platform === "win32" || process.getuid?.() === 0) {
      t.skip("needs chmod semantics of a normal Linux user");
      return;
    }
    const h = harness();
    const locked = path.join(h.projects[0]?.folder ?? "", "previews", "locked.png");
    fs.writeFileSync(locked, "x");
    fs.chmodSync(locked, 0);
    const run = await done(h);
    fs.chmodSync(locked, 0o600);
    const r = run.projects[0].result;
    assert.ok(r.skipped.some((s: Json) => s.path === "previews/locked.png"));
    assert.equal(r.skippedCount, 1);
    assert.equal(run.projects[0].state, "done");
    assert.ok(walkFiles(path.join(backupDir(h, "story", STAMP), "files")).includes("CLAUDE.md"));
  });
});

describe("#63 AC 11: keep the last 5", () => {
  async function six() {
    const h = harness();
    await setFolder(h);
    const stamps: string[] = [];
    let last: Json = null;
    for (let i = 0; i < 6; i++) {
      h.clock.now = new Date(2026, 11, 13 + i, 19, 4, 5);
      stamps.push(`2026-12-${String(13 + i).padStart(2, "0")}_190405`);
      last = await runBackup(h, ["story"]);
    }
    return { h, stamps, last };
  }
  const prune = (h: Awaited<ReturnType<typeof six>>["h"], backupId: unknown) =>
    post(h, "/api/backup/projects/story/prune", { backupId });

  it("names the oldest at the 6th backup; yes removes exactly it", async () => {
    const { h, stamps, last } = await six();
    assert.equal(last.projects[0].prune.backupId, stamps[0]);
    const res = await prune(h, stamps[0]);
    assert.equal(res.status, 200);
    assert.equal(fs.existsSync(path.join(h.backupRoot, "story", stamps[0] ?? "")), false);
    for (const s of stamps.slice(1)) assert.ok(fs.existsSync(path.join(h.backupRoot, "story", s)));
  });
  it("no answer keeps everything, and the question comes again next time", async () => {
    const { h, stamps } = await six();
    h.clock.now = new Date(2026, 11, 25, 19, 4, 5);
    const next = await runBackup(h, ["story"]);
    assert.equal(next.projects[0].prune.backupId, stamps[0]);
    assert.ok(fs.existsSync(path.join(h.backupRoot, "story", stamps[0] ?? "")));
  });
  it("refuses a non-oldest backup, malformed ids and a missing backup", async () => {
    const { h, stamps } = await six();
    assert.equal((await prune(h, stamps[3])).status, 409);
    for (const bad of ["..", `${stamps[1]}/../x`, "x", 5, null, "2026-01-01_000000"]) {
      const res = await prune(h, bad);
      assert.ok([400, 404].includes(res.status), String(bad));
    }
    for (const s of stamps) assert.ok(fs.existsSync(path.join(h.backupRoot, "story", s)));
  });
  it("refuses with only 5 backups", async () => {
    const h = harness();
    await setFolder(h);
    const stamps: string[] = [];
    for (let i = 0; i < 5; i++) {
      h.clock.now = new Date(2026, 11, 13 + i, 19, 4, 5);
      stamps.push(`2026-12-${13 + i}_190405`);
      await runBackup(h, ["story"]);
    }
    const res = await post(h, "/api/backup/projects/story/prune", { backupId: stamps[0] });
    assert.equal(res.status, 409);
    assert.equal((await json(res)).code, "not-over-limit");
  });
  it("never removes a dated folder without a manifest, even when it is the oldest", async () => {
    const { h } = await six();
    const orphan = path.join(h.backupRoot, "story", "2020-01-01_000000");
    fs.mkdirSync(path.join(orphan, "files"), { recursive: true });
    fs.writeFileSync(path.join(orphan, "files", "keep.txt"), "x");
    const res = await prune(h, "2020-01-01_000000");
    assert.ok([404, 409, 400].includes(res.status));
    assert.ok(fs.existsSync(path.join(orphan, "files", "keep.txt")));
  });
  it("never removes a backup whose manifest says another project or kind auto", async () => {
    const { h, stamps } = await six();
    const m = path.join(h.backupRoot, "story", stamps[0] ?? "", "headquarters-backup.json");
    const original = fs.readFileSync(m, "utf8");
    for (const edit of [{ project: "other" }, { kind: "auto" }]) {
      fs.writeFileSync(m, JSON.stringify({ ...JSON.parse(original), ...edit }));
      const res = await prune(h, stamps[0]);
      assert.notEqual(res.status, 200);
      assert.ok(fs.existsSync(path.dirname(m)));
    }
  });
});

describe("#63 AC 12: read only", () => {
  it("changes nothing in the project, runs only read-only git commands, makes no gh call", async () => {
    const h = harness();
    const folder = h.projects[0]?.folder ?? "";
    const before = snapshot(folder);
    await done(h);
    await get(h, "/api/backup/projects/story/preview");
    assert.deepEqual(snapshot(folder), before);
    assert.ok(h.gitCalls.length >= 3);
    for (const c of h.gitCalls) {
      assert.ok(c.includes("--no-optional-locks"), c.join(" "));
      assert.ok(c.includes("core.fsmonitor=false"), c.join(" "));
      assert.ok(
        c.includes("rev-parse") || c.includes("status") || (c.includes("ls-files") && c.includes("--cached")),
        c.join(" "),
      );
      for (const w of ["add", "commit", "checkout", "reset", "clean", "gc", "fetch", "push"]) {
        assert.ok(!c.includes(w), `${w} in ${c.join(" ")}`);
      }
    }
  });
});

describe("#63 AC 13: log", () => {
  it("appends one line per project, without names, paths or contents", async () => {
    const h = harness();
    await done(h);
    const text = fs.readFileSync(h.logFile, "utf8");
    const lines = text
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    assert.equal(lines.length, 1);
    assert.equal(lines[0].project, "story");
    assert.equal(lines[0].result, "done");
    assert.equal(lines[0].files, 11);
    assert.equal(typeof lines[0].bytes, "number");
    for (const bad of [SECRET, "CLAUDE.md", "previews", h.backupRoot, h.projects[0]?.folder ?? "?"]) {
      assert.ok(!text.includes(bad), bad);
    }
  });
  it("logs a failed project", async () => {
    const h = harness({
      makeProject: (f) => {
        fs.mkdirSync(f, { recursive: true });
      },
    });
    await done(h);
    assert.match(fs.readFileSync(h.logFile, "utf8"), /"result":"failed:not-a-repo"/);
  });
});

describe("#63 AC 14: many files", () => {
  it("answers 202 at once, keeps the server responsive and ends with all 5,000 files", {
    timeout: 600_000,
  }, async () => {
    const h = harness({
      makeProject: (f) => {
        const ignored: Record<string, string> = {};
        for (let i = 0; i < 5000; i++) ignored[`previews/many/f${i}.txt`] = `n${i}`;
        makeRepo(f, { gitignore: "previews/\n", ignored });
      },
    });
    await setFolder(h);
    const res = await post(h, "/api/backup/runs", { projects: ["story"] });
    assert.equal(res.status, 202);
    const { runId } = await json(res);
    const status = await get(h, "/api/backup");
    assert.equal(status.status, 200);
    const end = await waitRun(h, runId);
    const p = end.projects[0];
    assert.equal(p.state, "done");
    assert.equal(p.filesTotal, 5001);
    assert.equal(p.filesDone, 5001);
    assert.equal(p.result.files, 5001);
  });
});

describe("#63 routes: security", () => {
  it("write routes need Origin and JSON, exact keys; other methods give 404", async () => {
    const h = harness();
    await setFolder(h);
    const noOrigin = await h.app.request("/api/backup/runs", {
      method: "POST",
      headers: { ...{ Host: "127.0.0.1:5194" }, "Content-Type": "application/json" },
      body: JSON.stringify({ projects: ["story"] }),
    });
    assert.equal(noOrigin.status, 403);
    const form = await post(h, "/api/backup/runs", "projects=story", {
      "Content-Type": "application/x-www-form-urlencoded",
    });
    assert.equal(form.status, 415);
    assert.equal((await post(h, "/api/backup/runs", { projects: ["story"], extra: 1 })).status, 400);
    assert.equal((await post(h, "/api/backup/runs", { projects: [] })).status, 400);
    assert.equal((await post(h, "/api/backup/runs", { projects: ["story", "story"] })).status, 400);
    assert.equal((await post(h, "/api/backup/runs", { projects: ["nope"] })).status, 400);
    assert.equal(
      (await h.app.request("/api/backup", { method: "DELETE", headers: { Host: "127.0.0.1:5194" } })).status,
      404,
    );
    assert.equal((await get(h, "/api/backup/runs/unknown")).status, 404);
    assert.equal(fs.existsSync(path.join(h.backupRoot, "story")), false);
  });
  it("a new run replaces a run that waits for a confirmation", async () => {
    const h = harness({ large: 20 });
    await setFolder(h);
    const first = await json(await post(h, "/api/backup/runs", { projects: ["story"] }));
    await waitRun(h, first.runId, ["confirm"]);
    const second = await post(h, "/api/backup/runs", { projects: ["story"] });
    assert.equal(second.status, 202);
    assert.equal((await waitRun(h, first.runId)).state, "cancelled");
  });
});
