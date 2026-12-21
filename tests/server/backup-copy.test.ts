// #63: the two cases the first test round could not reach (no seam in the plan): the backup folder fails in the
// middle of a copy, and a file changes while it is copied. copy.ts and the service take the file system calls
// as an option, so both are made to happen here.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { createApp } from "../../src/server/app.ts";
import { createBackupLog } from "../../src/server/backup/backup-log.ts";
import { type CopyFs, type CopyHandle, copyBackup, realCopyFs } from "../../src/server/backup/copy.ts";
import { scanProject } from "../../src/server/backup/scan.ts";
import { createBackupService } from "../../src/server/backup/service.ts";
import { createGhRunner } from "../../src/server/github/gh.ts";
import { createRegistry } from "../../src/server/registry.ts";
import {
  base,
  FIXTURE,
  get,
  type Harness,
  harness,
  type Json,
  json,
  makeRepo,
  P,
  post,
  readManifest,
  STAMP,
  setFolder,
  sha,
  snapshot,
  uniq,
  waitRun,
} from "../helpers/backup-app.ts";
import { noGh } from "../helpers/gh.ts";

const git = createGhRunner({ command: "git" });
const fail = (code: string) => Object.assign(new Error(code), { code });

/** Wraps the real calls; `onOpen` may return a wrapped handle for a path. */
function seam(over: Partial<CopyFs> = {}): CopyFs {
  return { ...realCopyFs, ...over };
}
function wrapWrites(h: CopyHandle, onWrite: () => void): CopyHandle {
  return {
    read: (...a) => h.read(...a),
    write: (...a) => {
      onWrite();
      return h.write(...a);
    },
    sync: () => h.sync(),
    close: () => h.close(),
  };
}

async function setup() {
  const folder = path.join(base, `copy-${uniq()}`, "proj");
  makeRepo(folder, FIXTURE);
  const scan = await scanProject({ folder }, { git });
  assert.ok(scan.ok);
  const backupRoot = fs.realpathSync.native(fs.mkdtempSync(path.join(base, "bk-")));
  const input = (backupId: string, progress = () => {}) => ({
    realRoot: scan.realRoot,
    files: scan.files,
    backupRoot,
    projectId: "story",
    backupId,
    manifest: {
      format: "headquarters-backup" as const,
      version: 1 as const,
      kind: "manual" as const,
      project: "story",
      backupId,
      createdAt: new Date().toISOString(),
      rules: { excluded: [], alwaysIncluded: [] },
      excluded: [],
    },
    skipped: [],
    progress,
  });
  return { folder, scan, backupRoot, input };
}

describe("#63 AC 9: the backup folder fails in the middle of a copy", () => {
  it("disk full on a later write removes the dated folder and leaves an earlier backup untouched", async () => {
    const s = await setup();
    const first = await copyBackup(s.input("2026-12-01_100000"));
    assert.ok(first.ok);
    const before = snapshot(path.join(s.backupRoot, "story", "2026-12-01_100000"));
    let writes = 0;
    const io = seam({
      open: async (p, flags) => {
        const h = await realCopyFs.open(p, flags);
        return flags === "wx"
          ? wrapWrites(h, () => {
              if (++writes === 4) throw fail("ENOSPC");
            })
          : h;
      },
    });
    const out = await copyBackup(s.input("2026-12-02_100000"), io);
    assert.deepEqual(out, { ok: false, code: "disk-full", cleaned: true });
    assert.equal(fs.existsSync(path.join(s.backupRoot, "story", "2026-12-02_100000")), false);
    assert.deepEqual(snapshot(path.join(s.backupRoot, "story", "2026-12-01_100000")), before);
  });

  it("a lost drive gives backup-folder-unreachable, other write errors write-failed", async () => {
    const s = await setup();
    for (const [errno, code] of [
      ["EIO", "backup-folder-unreachable"],
      ["EPERM", "write-failed"],
    ] as const) {
      const out = await copyBackup(
        s.input(`2026-12-03_10000${errno === "EIO" ? 1 : 2}`),
        seam({
          open: async (p, flags) => {
            if (flags === "wx") throw fail(errno);
            return realCopyFs.open(p, flags);
          },
        }),
      );
      assert.equal(out.ok, false);
      assert.equal(out.ok === false && out.code, code);
    }
  });

  it("says so when the unfinished folder could not be removed", async () => {
    const s = await setup();
    const out = await copyBackup(
      s.input("2026-12-04_100000"),
      seam({
        open: async (p, flags) => {
          if (flags === "wx" && p.includes("files")) throw fail("ENOSPC");
          return realCopyFs.open(p, flags);
        },
        rm: async () => {
          throw fail("EBUSY");
        },
      }),
    );
    assert.deepEqual(out, { ok: false, code: "disk-full", cleaned: false });
  });

  it("never writes into or removes a dated folder that already exists", async () => {
    const s = await setup();
    const existing = path.join(s.backupRoot, "story", "2026-12-05_100000");
    fs.mkdirSync(path.join(existing, "files"), { recursive: true });
    fs.writeFileSync(path.join(existing, "files", "mine.txt"), "keep");
    const out = await copyBackup(s.input("2026-12-05_100000"));
    assert.equal(out.ok === false && out.code, "exists");
    assert.equal(fs.readFileSync(path.join(existing, "files", "mine.txt"), "utf8"), "keep");
  });
});

describe("#63 AC 14: a file changes while it is copied", () => {
  /** The first `times` copy attempts of CLAUDE.md see the file change on disk, as an editor saving would. */
  function changing(file: string, times: number): CopyFs {
    let changes = 0;
    return seam({
      open: async (p, flags) => {
        const h = await realCopyFs.open(p, flags);
        if (flags !== "r" || path.basename(p) !== "CLAUDE.md" || p !== file) return h;
        let touched = false; // one edit per copy attempt
        return {
          read: async (...a) => {
            const r = await h.read(...a);
            if (!touched && changes < times) {
              touched = true;
              changes++;
              fs.appendFileSync(file, `edit ${changes}\n`);
            }
            return r;
          },
          write: (...a) => h.write(...a),
          sync: () => h.sync(),
          close: () => h.close(),
        };
      },
    });
  }

  it("copies it again and records the final bytes", async () => {
    const s = await setup();
    const file = path.join(s.scan.realRoot, "CLAUDE.md");
    const out = await copyBackup(s.input("2026-12-06_100000"), changing(file, 1));
    assert.ok(out.ok);
    const entry = out.manifest.files.find((f) => f.path === "CLAUDE.md");
    const copy = path.join(out.folder, "files", "CLAUDE.md");
    assert.equal(fs.readFileSync(copy, "utf8"), fs.readFileSync(file, "utf8"));
    assert.equal(entry?.sha256, sha(copy));
    assert.equal(entry?.size, fs.statSync(copy).size);
    assert.ok(!out.manifest.skipped.some((x) => x.path === "CLAUDE.md"));
  });

  it("lists it as skipped changed when it changes again, with no partial file and no manifest entry", async () => {
    const s = await setup();
    const file = path.join(s.scan.realRoot, "CLAUDE.md");
    const out = await copyBackup(s.input("2026-12-07_100000"), changing(file, 2));
    assert.ok(out.ok);
    assert.ok(out.manifest.skipped.some((x) => x.path === "CLAUDE.md" && x.reason === "changed"));
    assert.ok(!out.manifest.files.some((f) => f.path === "CLAUDE.md"));
    assert.equal(fs.existsSync(path.join(out.folder, "files", "CLAUDE.md")), false);
    assert.equal(out.manifest.totals.files, out.manifest.files.length);
    // The rest of the project is still backed up.
    assert.ok(out.manifest.files.some((f) => f.path === "package.json"));
  });
});

describe("#63 AC 9 through the API", () => {
  function withSeam(h: Harness, io: CopyFs): Harness {
    const work = path.dirname(path.dirname(h.settingsFile));
    const registry = createRegistry(path.join(work, "projects.json"));
    const service = createBackupService({
      registry,
      settings: h.settings,
      git,
      log: createBackupLog(h.logFile),
      now: () => new Date(h.clock.now),
      repoRoot: path.join(work, "headquarters-root"),
      fs: io,
    });
    const app = createApp({
      port: () => P,
      ui: async (c) => c.html("x"),
      registry,
      gh: noGh,
      settings: h.settings,
      backup: service,
    });
    return { ...h, app, service };
  }

  it("a full backup folder ends the project with a plain message, removes the copy and keeps the old backup", async () => {
    const h0 = harness();
    await setFolder(h0);
    const okRun = await json(await post(h0, "/api/backup/runs", { projects: ["story"] }));
    await waitRun(h0, okRun.runId);
    const old = path.join(h0.backupRoot, "story", STAMP);
    const before = snapshot(old);
    h0.clock.now = new Date(2026, 11, 14, 8, 0, 0);
    let writes = 0;
    const h = withSeam(h0, {
      ...realCopyFs,
      open: async (p, flags) => {
        const handle = await realCopyFs.open(p, flags);
        return flags === "wx"
          ? wrapWrites(handle, () => {
              if (++writes === 3) throw fail("ENOSPC");
            })
          : handle;
      },
    });
    const { runId } = await json(await post(h, "/api/backup/runs", { projects: ["story"] }));
    const run: Json = await waitRun(h, runId);
    const p = run.projects[0];
    assert.equal(p.state, "failed");
    assert.equal(p.error.code, "disk-full");
    assert.match(p.error.message, /full/i);
    assert.match(p.error.message, /removed/i);
    assert.equal(fs.existsSync(path.join(h.backupRoot, "story", "2026-12-14_080000")), false);
    assert.deepEqual(snapshot(old), before);
    assert.match(fs.readFileSync(h.logFile, "utf8"), /"result":"failed:disk-full"/);
    // The last backup is still the first one.
    const status = await json(await get(h, "/api/backup"));
    assert.equal(status.projects[0].backups, 1);
    assert.equal(readManifest(old).backupId, STAMP);
  });
});

describe("Android project files (#122)", () => {
  it("scan keeps signing files and skips Gradle caches", async () => {
    const folder = path.join(base, `and-${uniq()}`, "proj");
    makeRepo(folder, {
      gitignore: ".gradle/\n.kotlin/\nbuild/\nlocal.properties\n*.jks\nkeystore.properties\n",
      tracked: { "phone-app/gradle.properties": "a=1\n" },
      ignored: {
        "phone-app/local.properties": "sdk\n",
        "phone-app/signing.jks": "key\n",
        "phone-app/keystore.properties": "pw\n",
        ".gradle/c.bin": "x",
        "phone-app/.gradle/c.bin": "x",
        "phone-app/.kotlin/s.log2": "x",
        "phone-app/app/build/o.apk": "x",
      },
    });
    const scan = await scanProject({ folder }, { git });
    assert.ok(scan.ok);
    const rels = scan.files.map((f) => f.rel);
    for (const r of ["phone-app/local.properties", "phone-app/signing.jks", "phone-app/keystore.properties"]) {
      assert.ok(rels.includes(r), r);
    }
    assert.ok(!rels.some((r) => /(^|\/)(\.gradle|\.kotlin|build)\//.test(r)), rels.join(","));
  });
  it("lists the cache folders as folders and never enters them", async () => {
    const folder = path.join(base, `and-${uniq()}`, "proj");
    const deep = Array.from({ length: 70 }, (_, i) => `d${i}`).join("/");
    makeRepo(folder, {
      gitignore: ".gradle/\n.kotlin/\n",
      tracked: { "phone-app/gradle.properties": "a=1\n" },
      ignored: {
        ".gradle/c.bin": "x",
        [`.gradle/${deep}/f.bin`]: "x",
        "phone-app/.gradle/c.bin": "x",
        "phone-app/.kotlin/s.log2": "x",
      },
    });
    const scan = await scanProject({ folder }, { git });
    assert.ok(scan.ok);
    const ex = new Map(scan.excluded.map((e) => [e.path, e.rule]));
    assert.equal(ex.get(".gradle/"), ".gradle/");
    assert.equal(ex.get("phone-app/.gradle/"), ".gradle/");
    assert.equal(ex.get("phone-app/.kotlin/"), ".kotlin/");
    assert.ok(![...ex.keys()].some((k) => /(\.gradle|\.kotlin)\/./.test(k)), [...ex.keys()].join(","));
    assert.ok(!scan.files.some((f) => /\.gradle|\.kotlin/.test(f.rel)));
  });
});
