// Publishes a merged phone app change by itself (#215, ADR 0014 rules 42 to 49, docs/phone-app.md): the
// SessionStart hook gives the session the command, the session runs it as a background task.
// Run: node tools/phone-app/auto-publish.ts --help   (node: modules and files in tools/ only, D9)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { defaultAppFolder } from "../channel/app-release.ts";
import { loadSettings, now } from "../night-guard/night-guard.ts";
import {
  ADDRESS,
  BUILD_LIMIT_MS,
  git,
  hasKey,
  publishedCode,
  publishRun,
  readState,
  readSwitch,
  sendNotice,
  switchFile,
} from "./publish-run.ts";

const HELP = `Publish a merged phone app change by itself

node tools/phone-app/auto-publish.ts on        switch automatic publishing on, on this PC
node tools/phone-app/auto-publish.ts off       switch it off
node tools/phone-app/auto-publish.ts status    show the switch and the last result
node tools/phone-app/auto-publish.ts run --session-pid <n>
                                               publish what waits, for as long as the session <n> runs
node tools/phone-app/auto-publish.ts session-start
                                               the hook of a session start: gives the session the command
Help: node tools/phone-app/auto-publish.ts --help
`;

const REPO = path.resolve(import.meta.dirname, "..", "..");
const LOOK_LIMIT_MS = 3500;
// git gives up on a silent server itself and closes the connection; the limit above stays as the backstop
const LOOK_GIVE_UP = ["-c", "http.lowSpeedLimit=1", "-c", "http.lowSpeedTime=2"];

export interface Start {
  repo: string;
  home: string;
  appFolder: string;
  address: string;
  env: NodeJS.ProcessEnv;
  sessionPid: number;
}

const context = (text: string): string =>
  JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: text } });

/** What the SessionStart hook prints: nothing when automatic publishing is off. */
export async function sessionStart(start: Start): Promise<string> {
  const setting = readSwitch(start.repo);
  if (setting === "off") return "";
  if (setting === "invalid")
    return context("Phone app publishing is off: config/local/app-publish.json is not valid. Tell the owner.");

  const script = path.join(start.repo, "tools", "phone-app", "auto-publish.ts").replaceAll("\\", "/");
  const command = `node "${script}" run --session-pid ${start.sessionPid}`;
  const look = await git(start.env, [...LOOK_GIVE_UP, "ls-remote", start.address, "refs/heads/develop"], LOOK_LIMIT_MS);
  const head = /^([0-9a-f]{40,64})\trefs\/heads\/develop$/m.exec(look.out)?.[1];
  if (!look.ok || !head)
    return context(
      `Phone app publishing: GitHub could not be reached; tell the owner in one line. After a merge of a pull request that changes phone-app/, run this as a background command: ${command}`,
    );
  const { covered } = readState(start.home);
  if (covered?.head === head && (await publishedCode(start.appFolder)) >= covered.versionCode)
    return context(
      `Phone app publishing: nothing waits. After a merge of a pull request that changes phone-app/, run this as a background command: ${command}`,
    );
  return context(
    `Phone app publishing: start this now as a background command and answer the owner without waiting for it, unless a publish has already failed in this session: ${command}`,
  );
}

function appFolder(): string {
  const folder = process.env.HQ_RELAY_APP;
  if (folder === "") throw new Error("HQ_RELAY_APP is set but empty");
  return folder ?? defaultAppFolder();
}

function fail(text: string): void {
  process.stderr.write(`error: ${text}\n`);
  process.exitCode = 1;
}

function setSwitch(enabled: boolean): void {
  if (enabled && !hasKey(process.env, os.homedir())) {
    fail("the signing key is not on this PC, so automatic publishing stays off. See docs/phone-app.md");
    return;
  }
  fs.mkdirSync(path.dirname(switchFile(REPO)), { recursive: true });
  fs.writeFileSync(switchFile(REPO), `${JSON.stringify({ enabled })}\n`);
  process.stdout.write(`Automatic publishing of the phone app is ${enabled ? "on" : "off"} on this PC.\n`);
}

function status(): void {
  const { last } = readState(os.homedir());
  const setting = readSwitch(REPO);
  const lines = [`Automatic publishing is ${setting === "on" ? "on" : "off"}.`];
  if (setting === "invalid") lines.push("config/local/app-publish.json is not valid.");
  if (!last) lines.push("Nothing has been published or has failed yet.");
  else {
    const what = last.result === "published" ? "published" : `failed (${last.reason})`;
    lines.push(`Last result: version ${last.version ?? "unknown"} ${what}, ${last.at}.`);
  }
  process.stdout.write(`${lines.join("\n")}\n`);
}

async function run(sessionPid: number): Promise<void> {
  // only the lines the session has to say: no warning about the experimental node:ffi
  process.removeAllListeners("warning");
  try {
    os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL); // the build inherits it
  } catch {
    // runs at normal priority
  }
  process.exitCode = await publishRun({
    repo: REPO,
    home: os.homedir(),
    appFolder: appFolder(),
    address: ADDRESS,
    env: process.env,
    sessionPid,
    limitMs: BUILD_LIMIT_MS,
    now: () => now(),
    night: loadSettings(),
    freeBytes: async () => {
      const disk = await fs.promises.statfs(os.homedir());
      return disk.bavail * disk.bsize;
    },
    notify: sendNotice,
    say: (line) => process.stdout.write(`${line}\n`),
  });
}

async function hook(): Promise<void> {
  try {
    const text = await sessionStart({
      repo: REPO,
      home: os.homedir(),
      appFolder: appFolder(),
      address: ADDRESS,
      env: process.env,
      sessionPid: process.ppid, // the hook runs without a shell: the parent is the session
    });
    process.stdout.write(text);
  } catch {
    // a session start never fails because of this
  }
}

async function main(argv: string[]): Promise<void> {
  const [command, ...rest] = argv;
  if (command === "--help" || command === "-h" || command === "help") {
    process.stdout.write(HELP);
  } else if (command === "run") {
    const [option, value, ...more] = rest;
    if (option !== "--session-pid" || !/^\d+$/.test(value ?? "") || more.length)
      return fail("run takes only --session-pid <n>. Run with --help for usage");
    await run(Number(value));
  } else if (rest.length) {
    fail("unknown option. Run with --help for usage");
  } else if (command === "session-start") {
    await hook();
  } else if (command === "status") {
    status();
  } else if (command === "on" || command === "off") {
    setSwitch(command === "on");
  } else {
    fail("unknown command. Run with --help for usage");
  }
}

if (import.meta.main) await main(process.argv.slice(2));
