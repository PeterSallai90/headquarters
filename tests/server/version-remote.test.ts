// #99 AC6, AC7, AC8, AC9: the GitHub read of tags and version files with a fake gh.
// Run: node --test tests/server/version-remote.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readRemoteVersion } from "../../src/server/github/versions.ts";
import {
  blob,
  failureOutcomes,
  godotFile,
  MIB,
  okOutcome,
  pkgFile,
  recordingGh,
  variable,
  versionJson,
} from "../helpers/versions.ts";

const REPO = "example-owner/example-repo";
const read = async (json: string) => readRemoteVersion(recordingGh(okOutcome(json)).run, REPO, "develop");

test("AC9 one constant query: literal first: 100, no double quote, values only as -f variables, timeout at most 5 s", async () => {
  const g = recordingGh(okOutcome(versionJson([])));
  await readRemoteVersion(g.run, REPO, "develop");
  assert.equal(g.calls.length, 1);
  const call = g.calls[0];
  assert.ok(call);
  assert.deepEqual(call.args.slice(0, 2), ["api", "graphql"]);
  const query = variable(call.args, "query") as string;
  assert.ok(query.includes("first: 100"));
  assert.ok(!query.includes('"'));
  assert.ok(!query.includes("example-owner") && !query.includes("develop"));
  assert.ok(!query.trimStart().startsWith("mutation"));
  assert.equal(variable(call.args, "owner"), "example-owner");
  assert.equal(variable(call.args, "name"), "example-repo");
  assert.equal(variable(call.args, "tagPrefix"), "refs/tags/");
  assert.equal(variable(call.args, "tagQuery"), "v");
  assert.equal(variable(call.args, "godot"), "develop:game/project.godot");
  assert.equal(variable(call.args, "pkg"), "develop:package.json");
  assert.ok(call.timeoutMs !== undefined && call.timeoutMs <= 5000);
  assert.equal(call.input, undefined);
});

test("AC6 the registry's default branch is used, not a fixed 'develop'", async () => {
  const g = recordingGh(okOutcome(versionJson([])));
  await readRemoteVersion(g.run, REPO, "main");
  assert.equal(variable((g.calls[0] as { args: string[] }).args, "pkg"), "main:package.json");
});

test("AC6 the highest valid tag wins in numeric order; other tag shapes are ignored", async () => {
  const r = await read(versionJson(["v0.1.0", "develop-latest", "v0.10.0", "v1", "v1.2.3-beta", "v0.2.0"]));
  assert.equal(r.ok, true);
  if (r.ok) assert.deepEqual(r.released, { state: "tag", tag: "v0.10.0" });
});

test("AC2 no valid tag: released is 'none'", async () => {
  for (const tags of [[], ["develop-latest", "v1"]]) {
    const r = await read(versionJson(tags));
    assert.equal(r.ok, true);
    if (r.ok) assert.deepEqual(r.released, { state: "none" });
  }
});

test("AC9 a full page of 100 tags is read and the highest valid one is found", async () => {
  const tags = Array.from({ length: 100 }, (_, i) => `v0.${i}.0`).reverse();
  const r = await read(versionJson(tags));
  assert.equal(r.ok, true);
  if (r.ok) assert.deepEqual(r.released, { state: "tag", tag: "v0.99.0" });
});

test("AC3 development version from package.json", async () => {
  const r = await read(versionJson([], { pkg: blob(pkgFile("0.3.0")) }));
  assert.equal(r.ok && r.development.state === "version" && r.development.version, "0.3.0");
});

test("AC3 game/project.godot is read before package.json", async () => {
  const r = await read(versionJson([], { godot: blob(godotFile("0.4.0")), pkg: blob(pkgFile("9.9.9")) }));
  assert.equal(r.ok && r.development.state === "version" && r.development.version, "0.4.0");
});

test("AC8/AC11 missing file, malformed value, binary, truncated or over 1 MiB: absent, and a problem for the readable-but-wrong cases", async () => {
  const cases: [string, Parameters<typeof versionJson>[1], boolean][] = [
    ["no file", {}, false],
    ["malformed package.json value", { pkg: blob(pkgFile("abc")) }, true],
    ["malformed godot value", { godot: blob(godotFile("abc")) }, true],
    ["not json", { pkg: blob("<<<") }, true],
    ["binary", { pkg: blob(pkgFile("1.0.0"), { isBinary: true }) }, true],
    ["truncated", { pkg: blob(pkgFile("1.0.0"), { isTruncated: true }) }, true],
    ["over 1 MiB", { pkg: blob(pkgFile("1.0.0"), { byteSize: MIB + 1 }) }, true],
  ];
  for (const [name, files, problem] of cases) {
    const r = await read(versionJson(["v0.1.0"], files));
    assert.equal(r.ok, true, name);
    if (!r.ok) continue;
    assert.equal(r.development.state, "absent", name);
    if (r.development.state === "absent") assert.equal(r.development.problem !== undefined, problem, name);
    assert.deepEqual(r.released, { state: "tag", tag: "v0.1.0" }, name);
  }
});

test("AC7 timeout, rate limit, missing repository and missing gh: not ok, with a failure code", async () => {
  for (const [name, outcome] of Object.entries(failureOutcomes)) {
    const r = await readRemoteVersion(recordingGh(outcome).run, REPO, "develop");
    assert.equal(r.ok, false, name);
    if (!r.ok) assert.ok(typeof r.failure.code === "string" && r.failure.code.length > 0, name);
  }
});

test("AC7 an answer that is not the expected shape is not ok", async () => {
  assert.equal((await read("not json")).ok, false);
  assert.equal((await read(JSON.stringify({ data: { repository: { refs: "x" } } }))).ok, false);
});
