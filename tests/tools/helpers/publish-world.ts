// #215: a fixture world for the automatic publish. GitHub is a bare repository in a temporary folder, the
// Android build is a small Node script, the phone message and the chat lines are recorded. Nothing here
// starts Gradle, reads the real signing key, home folder or switch, or uses the network.

import assert from "node:assert/strict";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const REPO = path.resolve(import.meta.dirname, "..", "..", "..");
export const APP_ID = "app.headquarters.mobile";
export const GIB = 1024 ** 3;

/** The interface the tests expect of tools/phone-app/publish-run.ts (see the header of auto-publish.test.ts). */
export interface NightSettings {
  shutdown: string;
  plan: string;
  wrapUp: string;
  stop: string;
  country: string;
  extraHolidays: string[];
  extraWorkdays: string[];
}
export interface Parts {
  repo: string;
  home: string;
  appFolder: string;
  address: string;
  env: NodeJS.ProcessEnv;
  sessionPid: number;
  buildCommand: string[];
  limitMs: number;
  now: () => Date;
  night: NightSettings;
  freeBytes: () => Promise<number>;
  notify: (text: string) => Promise<boolean>;
  say: (line: string) => void;
}

export const NIGHT: NightSettings = {
  shutdown: "23:55",
  plan: "22:00",
  wrapUp: "23:15",
  stop: "23:40",
  country: "HU",
  extraHolidays: [],
  extraWorkdays: [],
};

/** What one run of the stand-in build saw. */
export interface BuildSeen {
  pid: number;
  child: number | null;
  cwd: string;
  env: Record<string, string>;
  version: string;
  files: string[];
  screen: string | null;
}

export type Mode =
  | { kind: "ok" }
  | { kind: "fail" }
  | { kind: "hang" }
  | { kind: "ci" }
  | { kind: "old-version" }
  | { kind: "too-large" }
  | { kind: "published-meanwhile"; version: string }
  | { kind: "merge-meanwhile"; version: string };

export const code = (name: string): number => {
  const [a, b, c] = name.split(".").map(Number);
  return a * 1_000_000 + b * 10_000 + c;
};

// The stand-in for Gradle. argv: <log> <mode file> <publish-app.ts> <app folder> <seed clone>.
const STAND_IN = `
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const [log, modeFile, publishApp, appFolder, seed] = process.argv.slice(2);
const mode = JSON.parse(fs.readFileSync(modeFile, "utf8"));
const src = path.join(process.cwd(), "..");
const version = JSON.parse(fs.readFileSync(path.join(src, "package.json"), "utf8")).version;
const files = fs.readdirSync(src, { recursive: true }).map((f) => String(f).split(path.sep).join("/"))
  .filter((f) => fs.statSync(path.join(src, f)).isFile()).sort();
const screenFile = path.join(process.cwd(), "app", "Screen.kt");
const screen = fs.existsSync(screenFile) ? fs.readFileSync(screenFile, "utf8") : null;
let child = null;
// A hanging build ends by itself when the test file is done. It is never ended by its id from outside: the
// ids of exited builds are soon given to other processes, such as another test file's git push.
const stop = path.join(path.dirname(log), "stop");
const WAIT = "const fs = require('node:fs'); setInterval(() => { if (fs.existsSync(process.argv[1]) || !fs.existsSync(process.argv[2])) process.exit(); }, 100);";
if (mode.kind === "hang") {
  child = spawn(process.execPath, ["-e", WAIT, stop, modeFile], { stdio: "ignore" }).pid;
}
fs.appendFileSync(log, JSON.stringify({ pid: process.pid, child, cwd: process.cwd(), env: process.env, version, files, screen }) + "\\n");
console.log("BUILDOUTPUTMARK compiling in " + process.cwd());

const nameCode = (n) => { const [a, b, c] = n.split(".").map(Number); return a * 1000000 + b * 10000 + c; };
function output(dir, name, applicationId, size) {
  fs.mkdirSync(dir, { recursive: true });
  const apk = path.join(dir, "app-debug.apk");
  fs.writeFileSync(apk, Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from("fixture " + name)]));
  if (size) fs.truncateSync(apk, size);
  fs.writeFileSync(path.join(dir, "output-metadata.json"), JSON.stringify({
    applicationId,
    elements: [{ versionCode: nameCode(name), versionName: name, outputFile: "app-debug.apk" }],
  }));
}
const out = path.join(process.cwd(), "app", "build", "outputs", "apk", "debug");

if (mode.kind === "hang") {
  setInterval(() => { if (fs.existsSync(stop) || !fs.existsSync(modeFile)) process.exit(); }, 100);
} else if (mode.kind === "fail") {
  console.error("BUILDOUTPUTMARK FAILURE: compile error in " + process.cwd());
  process.exit(1);
} else {
  const id = mode.kind === "ci" ? "${APP_ID}.ci" : "${APP_ID}";
  output(out, mode.kind === "old-version" ? "0.0.1" : version, id, mode.kind === "too-large" ? 209715201 : 0);
  if (mode.kind === "published-meanwhile") {
    const other = path.join(path.dirname(log), "other-build");
    output(other, mode.version, "${APP_ID}", 0);
    execFileSync(process.execPath, [publishApp, "--build", other], { env: { ...process.env, HQ_RELAY_APP: appFolder } });
  }
  if (mode.kind === "merge-meanwhile") {
    fs.writeFileSync(modeFile, JSON.stringify({ kind: "ok" }));
    const git = (...a) => execFileSync("git", ["-C", seed, ...a], { stdio: "pipe" });
    fs.writeFileSync(path.join(seed, "package.json"), JSON.stringify({ name: "fixture", version: mode.version }));
    fs.writeFileSync(path.join(seed, "phone-app", "app", "Screen.kt"), "screen " + mode.version);
    git("add", "-A");
    git("-c", "user.name=fixture", "-c", "user.email=fixture", "commit", "-qm", "merged during the build");
    git("push", "-q", "origin", "develop");
  }
}
`;

export function git(dir: string, ...args: string[]): string {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("GIT_")) delete env[k];
  return execFileSync(
    "git",
    ["-C", dir, "-c", "user.name=fixture", "-c", "user.email=fixture", "-c", "core.autocrlf=false", ...args],
    { encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"] },
  ).trim();
}

export function write(root: string, file: string, content: string | Buffer): void {
  const full = path.join(root, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

/** Every file below [dir] with the hash of its content. */
export function snapshot(dir: string, skip: string[] = []): Record<string, string> {
  if (!fs.existsSync(dir)) return {};
  const found: Record<string, string> = {};
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (skip.includes(e.name)) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      for (const [k, v] of Object.entries(snapshot(full, skip))) found[`${e.name}/${k}`] = v;
    } else found[e.name] = crypto.createHash("sha256").update(fs.readFileSync(full)).digest("hex");
  }
  return found;
}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export async function until(what: string, condition: () => boolean, ms = 30_000): Promise<void> {
  const end = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

export interface World {
  root: string;
  /** the bare repository that stands for GitHub */
  github: string;
  /** the clone that merges are pushed from */
  seed: string;
  /** the checkout that holds the script: config/local and phone-app/local.properties are read from it */
  checkout: string;
  home: string;
  appFolder: string;
  workFolder: string;
  javaHome: string;
  sdk: string;
  keyFile: string;
  said: string[];
  sent: string[];
  builds: () => BuildSeen[];
  mode: (m: Mode) => void;
  /** A merged pull request: a new version on develop, with or without a change in phone-app/. */
  merge: (version: string, phone?: boolean) => string;
  publishByHand: (version: string) => void;
  published: () => string | null;
  state: () => Record<string, unknown> | null;
  enable: (content?: string) => void;
  parts: (change?: Partial<Parts>) => Parts;
  buildCommand: string[];
}

const children: ChildProcess[] = [];
const roots: string[] = [];
const worlds: World[] = [];

export function sleeper(): ChildProcess {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  children.push(child);
  return child;
}

export function track(child: ChildProcess): ChildProcess {
  children.push(child);
  return child;
}

export async function cleanUp(): Promise<void> {
  // only processes this file holds a handle of are killed; hanging builds are told to stop
  for (const w of worlds) fs.writeFileSync(path.join(w.root, "stop"), "");
  await new Promise((r) => setTimeout(r, 1000));
  for (const c of children) {
    if (c.exitCode === null && c.signalCode === null) {
      const gone = new Promise((r) => c.once("close", r));
      c.kill("SIGKILL");
      await gone;
    }
  }
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}

let template: string | undefined;

/** GitHub, the seed clone and the checkout, made once. Their remotes are relative, so a copy works as it is. */
function repositories(): string {
  if (template) return template;
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "hq-auto-template-")));
  roots.push(root);
  const seed = path.join(root, "seed");
  fs.mkdirSync(seed);
  git(root, "init", "-q", "--bare", "-b", "develop", "github.git");
  git(seed, "init", "-q", "-b", "develop");
  git(seed, "remote", "add", "origin", "../github.git");
  write(seed, ".gitignore", "config/local/\nbuild/\nlocal.properties\n");
  write(seed, "package.json", JSON.stringify({ name: "fixture", version: "0.0.46" }));
  write(seed, "docs/readme.md", "docs");
  write(seed, "phone-app/app/Screen.kt", "screen 0.0.46");
  write(
    seed,
    "phone-app/gradle/wrapper/gradle-wrapper.jar",
    fs.readFileSync(path.join(REPO, "phone-app", "gradle", "wrapper", "gradle-wrapper.jar")),
  );
  git(seed, "add", "-A");
  git(seed, "commit", "-qm", "first");
  git(seed, "push", "-q", "origin", "develop");
  git(root, "clone", "-q", "-b", "develop", "github.git", "checkout");
  git(path.join(root, "checkout"), "remote", "set-url", "origin", "../github.git");
  template = root;
  return root;
}

/** A project at version 0.0.46 with a phone app, on develop; the switch is on and everything is in place. */
export function world(): World {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "hq-auto-")));
  roots.push(root);
  const at = (name: string) => path.join(root, name);
  const github = at("github.git");
  const seed = at("seed");
  const checkout = at("checkout");
  const home = at("home");
  const appFolder = at("app");
  const javaHome = at("jdk");
  const sdk = at("sdk");
  const log = at("builds.jsonl");
  const modeFile = at("mode.json");
  const script = at("stand-in-build.mjs");
  const keyFile = path.join(home, ".android", "debug.keystore");

  fs.writeFileSync(script, STAND_IN);
  fs.writeFileSync(modeFile, JSON.stringify({ kind: "ok" }));
  write(javaHome, "bin/java", "fixture");
  write(javaHome, "bin/java.exe", "fixture");
  write(sdk, "platform-tools/fixture", "fixture");
  write(home, ".android/debug.keystore", "not a key");

  for (const name of ["github.git", "seed", "checkout"]) {
    fs.cpSync(path.join(repositories(), name), at(name), { recursive: true });
  }

  const said: string[] = [];
  const sent: string[] = [];
  const env: NodeJS.ProcessEnv = { ...process.env, JAVA_HOME: javaHome, ANDROID_HOME: sdk };
  delete env.ANDROID_USER_HOME;
  const buildCommand = [process.execPath, script, log, modeFile, path.join(REPO, "tools", "channel", "publish-app.ts")];
  buildCommand.push(appFolder, seed);

  const enable = (content = '{ "enabled": true }'): void => write(checkout, "config/local/app-publish.json", content);
  enable();

  const w: World = {
    root,
    github,
    seed,
    checkout,
    home,
    appFolder,
    workFolder: path.join(home, ".headquarters", "app-build"),
    javaHome,
    sdk,
    keyFile,
    said,
    sent,
    buildCommand,
    enable,
    builds: () =>
      fs.existsSync(log)
        ? fs
            .readFileSync(log, "utf8")
            .split("\n")
            .filter(Boolean)
            .map((l) => JSON.parse(l) as BuildSeen)
        : [],
    mode: (m) => fs.writeFileSync(modeFile, JSON.stringify(m)),
    merge: (version, phone = true) => {
      write(seed, "package.json", JSON.stringify({ name: "fixture", version }));
      write(seed, phone ? "phone-app/app/Screen.kt" : "docs/readme.md", `${phone ? "screen" : "docs"} ${version}`);
      git(seed, "add", "-A");
      git(seed, "commit", "-qm", `COMMITMARK merge ${version}`);
      git(seed, "push", "-q", "origin", "develop");
      return git(seed, "rev-parse", "HEAD");
    },
    publishByHand: (version) => {
      const dir = at(`hand-${version}`);
      write(dir, "app-debug.apk", Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]));
      write(
        dir,
        "output-metadata.json",
        JSON.stringify({
          applicationId: APP_ID,
          elements: [{ versionCode: code(version), versionName: version, outputFile: "app-debug.apk" }],
        }),
      );
      execFileSync(process.execPath, [path.join(REPO, "tools", "channel", "publish-app.ts"), "--build", dir], {
        env: { ...process.env, HQ_RELAY_APP: appFolder },
        stdio: "pipe",
      });
    },
    published: () => {
      const file = path.join(appFolder, "app.json");
      return fs.existsSync(file)
        ? (JSON.parse(fs.readFileSync(file, "utf8")) as { versionName: string }).versionName
        : null;
    },
    state: () => {
      const file = path.join(home, ".headquarters", "app-build", "state.json");
      return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>) : null;
    },
    parts: (change = {}) => ({
      repo: checkout,
      home,
      appFolder,
      address: github,
      env,
      sessionPid: process.pid,
      buildCommand,
      limitMs: 60_000,
      now: () => new Date("2026-12-08T14:00"), // a Tuesday afternoon
      night: NIGHT,
      freeBytes: async () => 100 * GIB,
      notify: async (text) => {
        sent.push(text);
        return true;
      },
      say: (line) => said.push(line),
      ...change,
    }),
  };
  worlds.push(w);
  return w;
}

export const TOOLS = path.join(REPO, "tools");

export const runModule = async () => await import("../../../tools/phone-app/publish-run.ts");
export const hookModule = async () => await import("../../../tools/phone-app/auto-publish.ts");

export async function run(w: World, change: Partial<Parts> = {}): Promise<number> {
  const { publishRun } = await runModule();
  return publishRun(w.parts(change));
}

/** The hook's answer: "" or the text it gives the session. */
export async function hook(w: World, change: Partial<Parts> = {}): Promise<string> {
  const { sessionStart } = await hookModule();
  const p = w.parts(change);
  const out = await sessionStart({
    repo: p.repo,
    home: p.home,
    appFolder: p.appFolder,
    address: p.address,
    env: p.env,
    sessionPid: 4242,
  });
  if (out.trim() === "") return "";
  const json = JSON.parse(out) as { hookSpecificOutput: { hookEventName: string; additionalContext: string } };
  assert.equal(json.hookSpecificOutput.hookEventName, "SessionStart");
  return json.hookSpecificOutput.additionalContext;
}

export const COMMAND = /node "[^"\n]*tools[\\/]phone-app[\\/]auto-publish\.ts" run --session-pid 4242/;
export const DUE = /background/i;
export const NOTHING = /nothing waits/i;
export const UNREACHABLE = /GitHub could not be reached/i;

/** No path, address, build output or commit text in what reaches the session and the phone. */
export function clean(w: World, texts: string[]): void {
  for (const text of texts) {
    for (const bad of [w.root, w.root.replaceAll("\\", "/"), "BUILDOUTPUTMARK", "COMMITMARK", "github.git", "http"]) {
      assert.ok(!text.includes(bad), `"${bad}" in: ${text}`);
    }
    assert.doesNotMatch(text, /[A-Za-z]:[\\/]|\\/, text);
  }
}

/** One failure: one phone message and a chat line, the published app as it was, clean texts. */
export async function failsWith(w: World, reason: RegExp, change: Partial<Parts> = {}): Promise<void> {
  const before = snapshot(w.appFolder);
  await run(w, change);
  assert.deepEqual(snapshot(w.appFolder), before, "the published app changed");
  assert.equal(w.sent.length, 1, `phone messages: ${w.sent.join(" | ")}; chat: ${w.said.join(" | ")}`);
  assert.match(w.sent[0], /could not be published/i);
  assert.match(w.sent[0], reason);
  assert.ok(w.said.length >= 1, "no chat line");
  assert.match(w.said.join("\n"), reason);
  clean(w, [...w.sent, ...w.said]);
}

/** A world whose 0.0.46 is already published by the automatic way. */
export async function settled(): Promise<World> {
  const w = world();
  w.publishByHand("0.0.46");
  await run(w);
  assert.equal(w.builds().length, 0, "setup: a published version was built again");
  assert.ok(w.state()?.covered, "setup: the run did not compare the versions");
  return w;
}

/** A run in another process, with the same stand-ins. */
export function otherRun(w: World) {
  const { now: _now, freeBytes: _free, notify: _notify, say: _say, ...plain } = w.parts({ limitMs: 600_000 });
  const module = pathToFileURL(path.join(TOOLS, "phone-app", "publish-run.ts")).href;
  const driver = path.join(w.root, "driver.mjs");
  fs.writeFileSync(
    driver,
    `const { publishRun } = await import(${JSON.stringify(module)});
await publishRun({ ...${JSON.stringify(plain)}, sessionPid: ${process.pid}, now: () => new Date("2026-12-08T14:00"),
  freeBytes: async () => 1e12, notify: async () => true, say: () => {} });
`,
  );
  return track(spawn(process.execPath, [driver], { stdio: "ignore" }));
}
