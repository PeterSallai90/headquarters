// #63 review: the run lock is taken before any await, an unexpected error is logged per project, and the
// preview caps its lists but keeps the counts.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { createApp } from "../../src/server/app.ts";
import type { BackupLog } from "../../src/server/backup/backup-log.ts";
import { createBackupService } from "../../src/server/backup/service.ts";
import { createGhRunner } from "../../src/server/github/gh.ts";
import { createRegistry } from "../../src/server/registry.ts";
import { get, harness, json, makeRepo, P, post, setFolder, waitRun } from "../helpers/backup-app.ts";
import { noGh } from "../helpers/gh.ts";

describe("#63 run lock", () => {
  it("two POSTs at the same time: one starts (202), the other is refused (409)", async () => {
    const h = harness();
    await setFolder(h);
    const [a, b] = await Promise.all([
      post(h, "/api/backup/runs", { projects: ["story"] }),
      post(h, "/api/backup/runs", { projects: ["story"] }),
    ]);
    const statuses = [a.status, b.status].sort();
    assert.deepEqual(statuses, [202, 409]);
    const ok = a.status === 202 ? a : b;
    await waitRun(h, (await json(ok)).runId);
    assert.equal(h.service.isRunActive(), false);
    const again = await post(h, "/api/backup/runs", { projects: ["story"] });
    assert.equal(again.status, 202);
  });

  it("a refused start does not keep the lock", async () => {
    const h = harness();
    const none = await post(h, "/api/backup/runs", { projects: ["story"] });
    assert.equal(none.status, 400);
    assert.equal(h.service.isRunActive(), false);
  });
});

describe("#63 unexpected error in a run", () => {
  it("logs failed:write-failed for each project that did not finish", async () => {
    const h = harness({ projects: 2 });
    await setFolder(h);
    const work = path.dirname(path.dirname(h.settingsFile));
    const registry = createRegistry(path.join(work, "projects.json"));
    let calls = 0;
    const lines: string[] = [];
    const log: BackupLog = {
      async append(e) {
        calls++;
        if (calls === 1) throw new Error("boom"); // the first project's "done" line
        lines.push(e.result);
        return true;
      },
    };
    const service = createBackupService({
      registry,
      settings: h.settings,
      git: createGhRunner({ command: "git" }),
      log,
      now: () => new Date(h.clock.now),
      repoRoot: path.join(work, "headquarters-root"),
    });
    const app = createApp({
      port: () => P,
      ui: async (c) => c.html("x"),
      registry,
      gh: noGh,
      settings: h.settings,
      backup: service,
    });
    const h2 = { ...h, app, service };
    const { runId } = await json(await post(h2, "/api/backup/runs", { projects: ["story", "story-1"] }));
    const run = await waitRun(h2, runId);
    assert.equal(run.state, "done");
    assert.equal(run.projects[1].state, "failed");
    assert.deepEqual(lines, ["failed:write-failed"]);
    // No unfinished folder is left for the project that did not start.
    assert.equal(fs.existsSync(path.join(h.backupRoot, "story-1")), false);
  });
});

describe("#63 preview caps", () => {
  it("caps the excluded list at 200 and keeps the count", async () => {
    const ignored: Record<string, string> = {};
    for (let i = 0; i < 250; i++) ignored[`a${i}.log`] = "x";
    const h = harness({
      makeProject: (f) => makeRepo(f, { gitignore: "*.log\n", tracked: { "CLAUDE.md": "x" }, ignored }),
    });
    await setFolder(h);
    const p = await json(await get(h, "/api/backup/projects/story/preview"));
    assert.equal(p.ok, true);
    assert.equal(p.excluded.length, 200);
    assert.equal(p.excludedCount, 250);
    assert.equal(p.skippedCount, 0);
  });
});
