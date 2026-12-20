// #96 AC2, AC14, AC15: limits of the scan (ADR 0013 rules 2 and 7). Run: node --test tests/server/discover-limits.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { assertReadOnlyGit, j, mkProject, setup } from "../helpers/discover-app.ts";

const repos = (names: string[]) =>
  Object.fromEntries(names.map((n) => [n, { remote: `https://github.com/o/${n}`, branches: ["main"] }]));
const named = (n: number, prefix: string) =>
  Array.from({ length: n }, (_, i) => `${prefix}${String(i).padStart(3, "0")}`);

test("AC2 205 folders: 200 are examined, truncated is true, 5 are counted and never read", async () => {
  const names = named(205, "p");
  const t = setup({ repos: repos(names) });
  for (const n of names) mkProject(t.root, n, {});
  const a = await j(await t.scan());
  assert.equal(a.ok, true);
  assert.equal(a.rows.length, 200);
  assert.equal(a.examined, 200);
  assert.equal(a.truncated, true);
  assert.equal(a.notEntered, 5);
  assert.ok(!a.rows.some((r: any) => r.folderName === "p204"), "sorted by name, the last five are cut");
  assert.ok(!t.git.calls.some((c) => c.includes(path.join(t.root, "p204"))));
});
test("AC2 exactly 200 folders: not truncated", async () => {
  const names = named(200, "q");
  const t = setup({ repos: repos(names) });
  for (const n of names) mkProject(t.root, n, {});
  const a = await j(await t.scan());
  assert.equal(a.examined, 200);
  assert.equal(a.truncated, false);
  assert.equal(a.notEntered, 0);
});
test("AC14 200 git folders with a 5,000-line CLAUDE.md or a 1 MiB package.json: done in under 10 s", async () => {
  const names = named(200, "big");
  const t = setup({ repos: repos(names), delayMs: 2 });
  const claude = `# Big Project – rules\n${"a line of rules text that goes on\n".repeat(5000)}`;
  const pkg = JSON.stringify({ scripts: { dev: "x" }, pad: "p".repeat(1024 * 1024) });
  names.forEach((n, i) => {
    mkProject(t.root, n, i % 2 === 0 ? { claude } : { pkg });
  });
  assert.ok(fs.statSync(path.join(t.root, "big001", "package.json")).size >= 1024 * 1024);
  const start = Date.now();
  const a = await j(await t.scan());
  assert.ok(Date.now() - start < 10_000, `took ${Date.now() - start} ms`);
  assert.equal(a.rows.length, 200);
  assert.ok(a.rows.every((r: any) => r.group === "addable"));
  assert.equal(a.rows.find((r: any) => r.folderName === "big000").name, "Big Project");
  // a package.json at or above 1 MiB is not parsed: its dev script is not used
  assert.equal(a.rows.find((r: any) => r.folderName === "big001").run, null);
  assertReadOnlyGit(t.git.calls);
});
test("AC14 at most 8 folders are examined at the same time", async () => {
  const names = named(40, "c");
  const t = setup({ repos: repos(names), delayMs: 5 });
  for (const n of names) mkProject(t.root, n, {});
  await t.scan();
  assert.ok(t.git.maxParallel <= 8, `parallel ${t.git.maxParallel}`);
  assert.ok(t.git.maxParallel > 1, "folders are examined in parallel");
});
test("AC14 a folder with a hanging git: the scan ends at the deadline and the folder is unreadable ('took too long')", async () => {
  const hang = Object.assign(
    async (args: readonly string[]) => {
      if (args.some((a) => a.endsWith("hang"))) return new Promise<never>(() => {});
      return { kind: "done" as const, exitCode: 128, stdout: "", stderr: "" };
    },
    { calls: [] as string[][], maxParallel: 0 },
  );
  const t = setup({ git: hang as never, service: { scanDeadlineMs: 200 } });
  mkProject(t.root, "hang", {});
  mkProject(t.root, "quick", {});
  const start = Date.now();
  const a = await j(await t.scan());
  assert.ok(Date.now() - start < 5000, "does not wait for the hanging git");
  assert.equal(a.ok, true);
  const r = a.rows.find((x: any) => x.folderName === "hang");
  assert.deepEqual([r.group, r.reason], ["refused", "unreadable"]);
  assert.match(r.reasonText, /too long/i);
});
