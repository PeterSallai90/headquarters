// #99 AC1, AC2, AC4, AC6, AC7, AC8: the wording of the version block and the version-file parsers (pure).
// Run: node --test tests/shared/version-lines.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import type { VersionAnswer } from "../../src/shared/api.ts";
import {
  compareVersions,
  highestVersionTag,
  parseGodotVersion,
  parsePackageVersion,
  versionLines,
} from "../../src/shared/version.ts";

type Released = VersionAnswer["released"];
type Dev = VersionAnswer["development"];
type Local = VersionAnswer["local"];
const ans = (released: Released, development: Dev, local: Local): VersionAnswer => ({ released, development, local });
const tag = (t: string): Released => ({ state: "tag", tag: t });
const dev = (v: string): Dev => ({ state: "version", version: v });
const absent: Dev = { state: "absent" };
const local = (version: string, branch: string | null = "develop"): Local => ({ state: "version", version, branch });

test("AC1 released and local lines; no development line when equal to the released version", () => {
  const l = versionLines(ans(tag("v0.2.0"), dev("0.2.0"), local("0.2.0")));
  assert.equal(l.released, "Released v0.2.0");
  assert.equal(l.development, undefined);
  assert.equal(l.local, "On this PC: 0.2.0 (branch develop)");
  assert.deepEqual(l.warnings, []);
  assert.deepEqual(l.notes, []);
  assert.deepEqual(l.problems, []);
});

test("AC1 the development line appears when it differs from the released version", () => {
  const l = versionLines(ans(tag("v0.2.0"), dev("0.3.0"), local("0.3.0")));
  assert.equal(l.development, "In development: 0.3.0");
});

test("AC2 no tag: 'No version yet', development and local lines still show", () => {
  const l = versionLines(ans({ state: "none" }, dev("0.1.0"), local("0.1.0")));
  assert.equal(l.released, "No version yet");
  assert.equal(l.development, "In development: 0.1.0");
  assert.equal(l.local, "On this PC: 0.1.0 (branch develop)");
  assert.deepEqual(l.warnings, []);
});

test("AC7 GitHub not reachable: released unknown, no development line, local still shown", () => {
  const l = versionLines(ans({ state: "unknown" }, absent, local("0.1.0")));
  assert.equal(l.released, "Released: unknown (GitHub not reachable)");
  assert.equal(l.development, undefined);
  assert.equal(l.local, "On this PC: 0.1.0 (branch develop)");
  assert.deepEqual(l.warnings, []);
});

test("AC4 local older than released: a warning in words", () => {
  const l = versionLines(ans(tag("v0.2.0"), absent, local("0.1.0")));
  assert.deepEqual(l.warnings, ["Your local version is older than released v0.2.0"]);
});

test("AC4 local older than in development (which is higher than released)", () => {
  const l = versionLines(ans(tag("v0.2.0"), dev("0.3.0"), local("0.2.5")));
  assert.deepEqual(l.warnings, ["Your local version is older than in development 0.3.0"]);
});

test("AC4/AC6 the comparison is numeric: local 0.9.0 is older than released v0.10.0", () => {
  const l = versionLines(ans(tag("v0.10.0"), absent, local("0.9.0")));
  assert.equal(l.warnings.length, 1);
  assert.match(l.warnings[0] as string, /older than released v0\.10\.0/);
});

test("AC4 equal to the latest, or higher than released: no warning", () => {
  assert.deepEqual(versionLines(ans(tag("v0.2.0"), dev("0.3.0"), local("0.3.0"))).warnings, []);
  assert.deepEqual(versionLines(ans(tag("v0.2.0"), absent, local("0.2.0"))).warnings, []);
  assert.deepEqual(versionLines(ans(tag("v0.2.0"), absent, local("0.5.0"))).warnings, []);
});

test("AC4 a branch other than develop or main is shown with the note 'not on develop'", () => {
  const l = versionLines(ans(tag("v0.2.0"), absent, local("0.2.0", "12-feature")));
  assert.equal(l.local, "On this PC: 0.2.0 (branch 12-feature)");
  assert.deepEqual(l.notes, ["not on develop"]);
});

test("AC4 detached HEAD is shown as 'no branch' with the note; main gets no note", () => {
  const d = versionLines(ans(tag("v0.2.0"), absent, local("0.2.0", null)));
  assert.equal(d.local, "On this PC: 0.2.0 (no branch)");
  assert.deepEqual(d.notes, ["not on develop"]);
  assert.deepEqual(versionLines(ans(tag("v0.2.0"), absent, local("0.2.0", "main"))).notes, []);
});

test("AC5 local unknown: 'On this PC: unknown' and the problem is listed", () => {
  const l = versionLines(
    ans(tag("v0.2.0"), absent, { state: "unknown", problem: "The project folder was not found." }),
  );
  assert.equal(l.local, "On this PC: unknown");
  assert.deepEqual(l.problems, ["The project folder was not found."]);
  assert.deepEqual(l.warnings, []);
});

test("AC8 a problem with the develop file is listed, and there is no development line", () => {
  const l = versionLines(
    ans(
      tag("v0.2.0"),
      { state: "absent", problem: "The version in package.json is not a number like 1.2.3" },
      local("0.2.0"),
    ),
  );
  assert.equal(l.development, undefined);
  assert.deepEqual(l.problems, ["The version in package.json is not a number like 1.2.3"]);
});

test("AC6 numeric order: v0.1.0, v0.10.0, v0.2.0 give 0.10.0; other tag shapes are ignored", () => {
  assert.equal(highestVersionTag(["v0.1.0", "v0.10.0", "v0.2.0"]), "0.10.0");
  assert.equal(highestVersionTag(["develop-latest", "v1", "v1.2.3-beta", "v0.2.0"]), "0.2.0");
  assert.equal(highestVersionTag(["develop-latest", "v1", "v1.2.3-beta"]), null);
  assert.equal(highestVersionTag([]), null);
  assert.ok(compareVersions("0.10.0", "0.9.9") > 0);
});

test("AC3 parseGodotVersion reads config/version inside [application] only", () => {
  assert.deepEqual(
    parseGodotVersion('[application]\nconfig/name="X"\nconfig/version="0.3.0"\n[display]\nwindow/size=1\n'),
    {
      ok: true,
      version: "0.3.0",
    },
  );
  const other = parseGodotVersion('[application]\nconfig/name="X"\n[other]\nconfig/version="9.9.9"\n');
  assert.equal(other.ok, false);
});

test("AC8 parseGodotVersion and parsePackageVersion refuse malformed values with a plain message", () => {
  for (const r of [
    parseGodotVersion('[application]\nconfig/version="abc"\n'),
    parseGodotVersion(""),
    parsePackageVersion(JSON.stringify({ version: "abc" })),
    parsePackageVersion(JSON.stringify({ version: "1.2.3-beta" })),
    parsePackageVersion(JSON.stringify({ name: "x" })),
    parsePackageVersion("not json"),
  ]) {
    assert.equal(r.ok, false);
    if (!r.ok) assert.ok(r.message.length > 0);
  }
  assert.deepEqual(parsePackageVersion(JSON.stringify({ version: "1.2.3" })), { ok: true, version: "1.2.3" });
});

// #104 AC10: per-PR and per-test-round numbers are sorted and shown numerically.
test("#104 AC10 released is the highest tag even when develop is many PATCH numbers ahead", () => {
  assert.equal(highestVersionTag(["v0.1.9", "v0.1.100", "v0.1.37", "v0.2.0", "v0.1.1000"]), "0.2.0");
  assert.equal(highestVersionTag(["v0.1.9", "v0.1.100", "v0.1.37"]), "0.1.100");
  const l = versionLines(ans(tag("v0.1.0"), dev("0.1.37"), local("0.1.37")));
  assert.equal(l.released, "Released v0.1.0");
  assert.equal(l.development, "In development: 0.1.37");
  assert.equal(l.local, "On this PC: 0.1.37 (branch develop)");
  assert.deepEqual(l.warnings, []);
});

test("#104 AC10 numbers such as 0.1.37 and 0.1.100 are compared as numbers, not text", () => {
  assert.ok(compareVersions("0.1.100", "0.1.37") > 0);
  assert.ok(compareVersions("0.1.9", "0.1.10") < 0);
  const l = versionLines(ans(tag("v0.1.0"), dev("0.1.100"), local("0.1.37")));
  assert.deepEqual(l.warnings, ["Your local version is older than in development 0.1.100"]);
  assert.deepEqual(versionLines(ans(tag("v0.1.0"), dev("0.1.37"), local("0.1.100"))).warnings, []);
});
