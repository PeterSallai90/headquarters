// #114 AC1: .github/workflows/phone-app.yml. Static text checks, with mutation tests that show each
// check can fail. Run: node --test tests/ci/phone-app-workflow.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

const root = path.resolve(import.meta.dirname, "..", "..");
const file = path.join(root, ".github", "workflows", "phone-app.yml");
const WRAPPER_SHA = "3b8a25775a69158b5ad2b1d17a80a88dc7b40a352a73eb27d06c612a7ce68e98";

/** Returns a list of problems found in the workflow text. */
function problems(text: string): string[] {
  const t = text.replace(/^\s*#.*$/gm, "");
  const need: [string, RegExp][] = [
    ["pull_request is the only trigger", /^on:\n {2}pull_request:\n(?: {4}.*\n| {6}.*\n)+(?=\S)/m],
    ["pull requests to develop and main", /^ {4}branches: \[develop, main\]$/m],
    ["runs for phone-app/**", /^ {6}- phone-app\/\*\*$/m],
    ["runs for its own change", /^ {6}- \.github\/workflows\/phone-app\.yml$/m],
    ["no permissions by default", /^permissions: \{\}$/m],
    ["job may only read", /^ {4}permissions:\n {6}contents: read\n(?! {6})/m],
    ["not for forks", /^ {4}if: github\.event\.pull_request\.head\.repo\.fork != true$/m],
    ["fixed runner", /^ {4}runs-on: ubuntu-24\.04$/m],
    ["time limit", /^ {4}timeout-minutes: 20$/m],
    ["no persisted credentials", /persist-credentials: false/],
    ["JDK 21", /JAVA_HOME="\$JAVA_HOME_21_X64"/],
    ["runs the unit tests", /gradlew[^\n]* :core:test\b/],
    ["builds the debug APK", /gradlew[^\n]* :app:assembleDebug\b/],
    ["runs Android lint", /gradlew[^\n]* :app:lintDebug\b/],
    ["CI build is a separate app", /gradlew[^\n]* -PciBuild\b/],
    ["upload pinned", /uses: actions\/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7\.0\.2/],
    ["offers the APK", /path: phone-app\/app\/build\/outputs\/apk\/debug\/app-debug\.apk/],
    ["missing APK fails", /if-no-files-found: error/],
    ["APK kept 7 days", /retention-days: 7$/m],
  ];
  const out = need.filter(([, re]) => !re.test(t)).map(([name]) => `missing: ${name}`);
  const banned: [string, RegExp][] = [
    ["pull_request_target", /pull_request_target/],
    ["secrets", /secrets\./],
    ["a failure that does not fail the job", /continue-on-error|\|\|\s*(true|:|exit 0)/],
    ["a skipped test task", /(^|\s)(-x|--exclude-task|--continue)(\s|$)/m],
    ["a write permission", /:\s*write(-all)?\s*$/m],
  ];
  out.push(...banned.filter(([, re]) => re.test(t)).map(([name]) => `found: ${name}`));
  const check = t.indexOf(`${WRAPPER_SHA}  phone-app/gradle/wrapper/gradle-wrapper.jar" | sha256sum --check`);
  const run = t.indexOf("./gradlew");
  if (check < 0 || run < 0 || check > run) out.push("the wrapper is not checked before it runs");
  return out;
}

const read = () => {
  assert.ok(fs.existsSync(file), "missing .github/workflows/phone-app.yml");
  return fs.readFileSync(file, "utf8");
};

test("AC1 the phone app job builds, tests and offers the APK, safely", () => {
  assert.deepEqual(problems(read()), []);
});

const mutations: [string, string, string][] = [
  ["another trigger", "on:\n  pull_request:", "on:\n  push:\n  pull_request:"],
  ["a second trigger after it", "permissions: {}", "  schedule:\npermissions: {}"],
  ["pull_request_target", "  pull_request:\n", "  pull_request_target:\n"],
  ["no test task", " :core:test", ""],
  ["no build task", " :app:assembleDebug", ""],
  ["no lint task", " :app:lintDebug", ""],
  ["no ciBuild", " -PciBuild", ""],
  ["ignored failure", "-PciBuild", "-PciBuild || true"],
  ["excluded task", "-PciBuild", "-PciBuild -x test"],
  ["wrong wrapper checksum", WRAPPER_SHA, `${WRAPPER_SHA.slice(1)}0`],
  ["write permission", "contents: read", "contents: write"],
  ["fork condition gone", "fork != true", "fork != false"],
  ["persisted credentials", "persist-credentials: false", "persist-credentials: true"],
  ["a secret", "-PciBuild", "-PciBuild -Pkey=${{ secrets.KEY }}"],
  ["missing APK ignored", "if-no-files-found: error", "if-no-files-found: ignore"],
  ["upload by tag", "@cf430e030ddbb5b0abf93d22962f4752f3646cd9", "@v7"],
];

test("AC1 the workflow check rejects each bad change", () => {
  const good = read();
  for (const [name, from, to] of mutations) {
    assert.ok(good.includes(from), `mutation "${name}" does not apply`);
    assert.notDeepEqual(problems(good.replace(from, to)), [], name);
  }
});
