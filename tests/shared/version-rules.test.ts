// #98 AC1, AC2, AC9: the version rules. Run: node --test tests/shared/version-rules.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkVersionField, compareVersions, highestVersionTag, isValidVersion } from "../../src/shared/version.ts";

test("AC1 accepts MAJOR.MINOR.PATCH", () => {
  for (const v of ["0.0.0", "0.1.0", "1.0.0", "10.20.30", "0.0.1"]) assert.equal(isValidVersion(v), true, v);
});

test("AC9 rejects 1.2.3-beta, 01.2.3, 1.2 and other odd input", () => {
  const bad = [
    "1.2.3-beta",
    "01.2.3",
    "1.02.3",
    "1.2.03",
    "1.2",
    "1",
    "1.2.3.4",
    "v1.2.3",
    " 1.2.3",
    "1.2.3\n",
    "",
    "a.b.c",
    "1.2.3+build",
    "-1.2.3",
  ];
  for (const v of bad) assert.equal(isValidVersion(v), false, JSON.stringify(v));
  assert.equal(isValidVersion(undefined as unknown as string), false);
  assert.equal(isValidVersion(123 as unknown as string), false);
  assert.equal(isValidVersion("1".repeat(100_000)), false);
});

test("AC1 package.json text: valid, missing, wrong form, not JSON, not an object", () => {
  assert.deepEqual(checkVersionField('{"name":"x","version":"0.0.0"}'), { ok: true, version: "0.0.0" });
  for (const text of [
    '{"name":"x"}',
    '{"version":"1.2"}',
    '{"version":"1.2.3-beta"}',
    '{"version":1}',
    "not json",
    "[]",
    "null",
    "",
  ]) {
    const r = checkVersionField(text);
    assert.equal(r.ok, false, text);
    if (!r.ok) assert.match(r.message, /package\.json/, text);
  }
});

test("AC2 compareVersions compares numbers, not text", () => {
  assert.ok(compareVersions("0.10.0", "0.9.0") > 0);
  assert.ok(compareVersions("0.1.0", "0.1.0") === 0);
  assert.ok(compareVersions("0.1.9", "0.2.0") < 0);
  assert.ok(compareVersions("1.0.0", "0.99.99") > 0);
});

test("AC2 highestVersionTag looks only at vX.Y.Z tags", () => {
  assert.equal(highestVersionTag(["v0.1.0", "v0.10.0", "v0.9.0"]), "0.10.0");
  assert.equal(highestVersionTag(["develop-latest", "v1.2", "v1.2.3-beta", "v01.2.3", "1.2.3", "release-m1"]), null);
  assert.equal(highestVersionTag(["develop-latest", "v0.2.0"]), "0.2.0");
  assert.equal(highestVersionTag([]), null);
});
