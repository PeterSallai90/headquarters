// #99 AC3-AC5, AC7, AC10-AC12: the version service with a fake gh, real temp folders and real read-only git.
// Run: node --test tests/server/version-service.test.ts
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createRegistry } from "../../src/server/registry.ts";
import { createVersionService } from "../../src/server/version/service.ts";
import { blob, failureOutcomes, godotFile, okOutcome, pkgFile, recordingGh, versionJson } from "../helpers/versions.ts";

const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "hq-version-")));
const REPO = "example-owner/example-repo";
let counter = 0;
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=tester", "-c", "user.email=tester", ...args], { cwd, stdio: "pipe" });

interface Fixture {
  folder: string;
  svc: ReturnType<typeof createVersionService>;
  clock: { t: number };
}
/** A registry with project "story" whose folder is a git repository on branch `branch` (folder = false: missing). */
async function fixture(
  gh: ReturnType<typeof recordingGh>,
  opts: { files?: Record<string, string>; branch?: string; folder?: boolean; commit?: boolean } = {},
): Promise<Fixture> {
  const n = ++counter;
  const folder = path.join(base, `project-${n}`);
  if (opts.folder !== false) {
    fs.mkdirSync(folder, { recursive: true });
    git(folder, "init", "-q", "-b", opts.branch ?? "develop");
    for (const [rel, text] of Object.entries(opts.files ?? {})) {
      fs.mkdirSync(path.dirname(path.join(folder, rel)), { recursive: true });
      fs.writeFileSync(path.join(folder, rel), text);
    }
    if (opts.commit) {
      git(folder, "add", "-A");
      git(folder, "commit", "-q", "--allow-empty", "-m", "first");
    }
  }
  const file = path.join(base, `reg-${n}.json`);
  fs.writeFileSync(
    file,
    JSON.stringify([
      {
        id: "story",
        name: "Story",
        folder,
        repo: REPO,
        defaultBranch: "develop",
        run: { url: "https://x.example/" },
        translations: "none",
      },
    ]),
  );
  const registry = createRegistry(file);
  await registry.reload();
  const clock = { t: 1_000_000 };
  return { folder, svc: createVersionService({ registry, gh: gh.run, now: () => clock.t }), clock };
}
const remote = (tags: string[], pkg?: string) => okOutcome(versionJson(tags, pkg ? { pkg: blob(pkgFile(pkg)) } : {}));

test("AC1/AC3 all three values: released tag, develop version, local version with branch", async () => {
  const f = await fixture(recordingGh(remote(["v0.2.0"], "0.3.0")), { files: { "package.json": pkgFile("0.1.0") } });
  const a = await f.svc.read("story");
  assert.deepEqual(a, {
    released: { state: "tag", tag: "v0.2.0" },
    development: { state: "version", version: "0.3.0" },
    local: { state: "version", version: "0.1.0", branch: "develop" },
  });
});

test("AC3 a Godot project reads game/project.godot before a tooling package.json", async () => {
  const f = await fixture(recordingGh(remote([])), {
    files: { "game/project.godot": godotFile("0.7.0"), "package.json": pkgFile("9.9.9") },
  });
  const a = await f.svc.read("story");
  assert.equal(a?.local.state === "version" && a.local.version, "0.7.0");
});

test("AC4 a feature branch and a detached HEAD are reported (branch name, null)", async () => {
  const feat = await fixture(recordingGh(remote([])), {
    files: { "package.json": pkgFile("0.1.0") },
    branch: "12-feature",
  });
  const a = await feat.svc.read("story");
  assert.equal(a?.local.state === "version" && a.local.branch, "12-feature");
  const det = await fixture(recordingGh(remote([])), { files: { "package.json": pkgFile("0.1.0") }, commit: true });
  git(det.folder, "checkout", "-q", "--detach");
  const b = await det.svc.read("story");
  assert.equal(b?.local.state === "version" && b.local.branch, null);
});

test("AC5/AC11/AC12 missing folder, missing file, malformed value, unknown shape: unknown with a problem, no path in the answer", async () => {
  const cases: Fixture[] = [
    await fixture(recordingGh(remote([])), { folder: false }),
    await fixture(recordingGh(remote([])), {}),
    await fixture(recordingGh(remote([])), { files: { "package.json": pkgFile("abc") } }),
    await fixture(recordingGh(remote([])), { files: { "package.json": "{}" } }),
    await fixture(recordingGh(remote([])), { files: { "Cargo.toml": 'version = "1.0.0"' } }),
  ];
  for (const f of cases) {
    const a = await f.svc.read("story");
    assert.ok(a);
    assert.equal(a.local.state, "unknown");
    if (a.local.state === "unknown") assert.ok(a.local.problem.length > 0);
    assert.equal(a.released.state, "none");
    const text = JSON.stringify(a);
    assert.ok(!text.includes(base) && !text.includes(f.folder), "no local path in the answer");
  }
});

test("AC5 not a git repository: the version is still read, the branch is null or the answer is unknown, never a crash", async () => {
  const f = await fixture(recordingGh(remote([])), { files: { "package.json": pkgFile("0.1.0") } });
  fs.rmSync(path.join(f.folder, ".git"), { recursive: true, force: true });
  const a = await f.svc.read("story");
  assert.ok(a);
  assert.ok(a.local.state === "unknown" || a.local.branch === null);
});

test("AC7 GitHub failures: released unknown, development absent, local still filled", async () => {
  for (const [name, outcome] of Object.entries(failureOutcomes)) {
    const f = await fixture(recordingGh(outcome), { files: { "package.json": pkgFile("0.1.0") } });
    const a = await f.svc.read("story");
    assert.ok(a, name);
    assert.deepEqual(a.released, { state: "unknown" }, name);
    assert.equal(a.development.state, "absent", name);
    assert.equal(a.local.state === "version" && a.local.version, "0.1.0", name);
  }
});

test("AC8 a malformed develop file gives an absent development version with a problem; released still shows", async () => {
  const f = await fixture(recordingGh(remote(["v0.2.0"], "abc")), { files: { "package.json": pkgFile("0.2.0") } });
  const a = await f.svc.read("story");
  assert.deepEqual(a?.released, { state: "tag", tag: "v0.2.0" });
  assert.equal(a?.development.state, "absent");
  assert.ok(a?.development.state === "absent" && a.development.problem);
});

test("AC10 two reads within 5 minutes make one gh call; after 5 minutes one more", async () => {
  const g = recordingGh(remote(["v0.2.0"]));
  const f = await fixture(g, { files: { "package.json": pkgFile("0.1.0") } });
  await f.svc.read("story");
  f.clock.t += 4 * 60_000 + 59_000;
  await f.svc.read("story");
  assert.equal(g.calls.length, 1);
  f.clock.t += 2_000;
  await f.svc.read("story");
  assert.equal(g.calls.length, 2);
});

test("AC10 a failure is cached for 30 seconds only, then retried and can recover", async () => {
  const g = recordingGh((n) => (n === 0 ? failureOutcomes.timeout : remote(["v0.2.0"])) as never);
  const f = await fixture(g, { files: { "package.json": pkgFile("0.1.0") } });
  assert.deepEqual((await f.svc.read("story"))?.released, { state: "unknown" });
  f.clock.t += 29_000;
  assert.deepEqual((await f.svc.read("story"))?.released, { state: "unknown" });
  assert.equal(g.calls.length, 1);
  f.clock.t += 2_000;
  assert.deepEqual((await f.svc.read("story"))?.released, { state: "tag", tag: "v0.2.0" });
  assert.equal(g.calls.length, 2);
});

test("AC10 concurrent reads share one gh call", async () => {
  const g = recordingGh(remote(["v0.2.0"]));
  const f = await fixture(g, { files: { "package.json": pkgFile("0.1.0") } });
  await Promise.all([f.svc.read("story"), f.svc.read("story"), f.svc.read("story")]);
  assert.equal(g.calls.length, 1);
});

test("AC10 the local version is not cached longer than 3 seconds: a pulled change shows after the reload", async () => {
  const g = recordingGh(remote(["v0.2.0"]));
  const f = await fixture(g, { files: { "package.json": pkgFile("0.1.0") } });
  const first = await f.svc.read("story");
  assert.equal(first?.local.state === "version" && first.local.version, "0.1.0");
  fs.writeFileSync(path.join(f.folder, "package.json"), pkgFile("0.2.0"));
  f.clock.t += 3_001;
  const second = await f.svc.read("story");
  assert.equal(second?.local.state === "version" && second.local.version, "0.2.0");
  assert.equal(g.calls.length, 1, "the GitHub result stays cached");
});

test("AC10 read-only: every gh call is a query without stdin; the project folder is unchanged", async () => {
  const g = recordingGh(remote(["v0.2.0"], "0.3.0"));
  const f = await fixture(g, { files: { "package.json": pkgFile("0.1.0") }, commit: true });
  const before = git(f.folder, "status", "--porcelain=v1", "-uall").toString();
  const headBefore = git(f.folder, "rev-parse", "HEAD").toString();
  await f.svc.read("story");
  for (const c of g.calls) {
    assert.equal(c.input, undefined);
    assert.ok(!c.args.join(" ").includes("mutation"));
  }
  assert.equal(git(f.folder, "status", "--porcelain=v1", "-uall").toString(), before);
  assert.equal(git(f.folder, "rev-parse", "HEAD").toString(), headBefore);
  assert.deepEqual(fs.readdirSync(f.folder).sort(), [".git", "package.json"]);
});

test("AC11 an unknown project id gives undefined", async () => {
  const f = await fixture(recordingGh(remote([])), {});
  assert.equal(await f.svc.read("nope"), undefined);
});

test("#104 AC10 many PATCH numbers: released = highest tag, development and local read as written", async () => {
  const f = await fixture(recordingGh(remote(["v0.1.9", "v0.1.100", "v0.1.37"], "0.1.137")), {
    files: { "package.json": pkgFile("0.1.100") },
  });
  assert.deepEqual(await f.svc.read("story"), {
    released: { state: "tag", tag: "v0.1.100" },
    development: { state: "version", version: "0.1.137" },
    local: { state: "version", version: "0.1.100", branch: "develop" },
  });
});
