// One automatic publish of the phone app (#215, ADR 0014 rules 42 to 49): claim, fetch develop, compare,
// night check, build, publish, phone message. The command line and the session start hook are in
// auto-publish.ts. What is said and sent is fixed text plus a checked version number (rule 49).
// node: modules and files in tools/ only (D9).
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { APP_ID, openPublished, VERSION_NAME_RE } from "../channel/app-release.ts";
import { refuseInsideRepo } from "../channel/outside-repo.ts";
import { endTree, openProcess } from "../channel/processes.ts";
import { NOT_WRITTEN, NotHigher, publish, Refused } from "../channel/publish-app.ts";
import { check } from "../night-guard/night-guard.ts";

/** The only source of a build (rule 43). No option or setting replaces it. */
export const ADDRESS = "https://github.com/PeterSallai90/headquarters.git";
export const BUILD_LIMIT_MS = 30 * 60_000;
const FETCH_LIMIT_MS = 5 * 60_000;
const GIT_LIMIT_MS = 5 * 60_000;
const NOTICE_LIMIT_MS = 30_000;
const WATCH_MS = 2000;
const MIN_FREE_BYTES = 3 * 1024 ** 3;
// gradle-wrapper.jar as published by Gradle (ADR 0016, section 6)
const WRAPPER_SHA256 = "3b8a25775a69158b5ad2b1d17a80a88dc7b40a352a73eb27d06c612a7ce68e98";
const BUILD_ENV = [
  "PATH",
  "SystemRoot",
  "ComSpec",
  "TEMP",
  "TMP",
  "USERPROFILE",
  "HOME",
  "APPDATA",
  "LOCALAPPDATA",
  "JAVA_HOME",
  "GRADLE_USER_HOME",
];

const REASONS = {
  key: "the signing key is not on this PC. Put your key back, or switch automatic publishing off here.",
  java: "Java was not found. Install it as the phone app guide says.",
  sdk: "the Android SDK was not found. Set it up as the phone app guide says.",
  disk: "there is not enough free disk space. Free at least 3 GB.",
  build: "the build failed. Ask a session to look at the last build.",
  time: "the build took longer than 30 minutes and was stopped. Try again when the PC is less busy.",
  refused: "the built app was refused. Ask a session to look into it.",
  write: "the app could not be saved. Check that the disk is not full, then start a new session.",
  error: "something went wrong. Ask a session to look into it.",
} as const;
export type Reason = keyof typeof REASONS;

export interface Parts {
  /** the checkout that holds the script: its config/local and phone-app/local.properties are read */
  repo: string;
  home: string;
  appFolder: string;
  address: string;
  env: NodeJS.ProcessEnv;
  sessionPid: number;
  /** [program, ...args] instead of the Gradle wrapper; for tests */
  buildCommand?: string[];
  limitMs: number;
  now: () => Date;
  night: Parameters<typeof check>[1];
  freeBytes: () => Promise<number>;
  notify: (text: string) => Promise<boolean>;
  say: (line: string) => void;
}

export interface State {
  v: 1;
  covered?: { head: string; versionCode: number };
  last?: { at: string; result: "published" | "failed"; version: string | null; reason: Reason | null };
  told?: { change: string; reasons: Reason[] };
}

export type Switch = "on" | "off" | "invalid";

export const switchFile = (repo: string): string => path.join(repo, "config", "local", "app-publish.json");
export const workFolder = (home: string): string => path.join(home, ".headquarters", "app-build");

export function readSwitch(repo: string): Switch {
  let text: string;
  try {
    text = fs.readFileSync(switchFile(repo), "utf8");
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? "off" : "invalid";
  }
  try {
    const enabled = (JSON.parse(text) as { enabled?: unknown } | null)?.enabled;
    if (typeof enabled !== "boolean") return "invalid";
    return enabled ? "on" : "off";
  } catch {
    return "invalid";
  }
}

/** A variable of [env]; on Windows the names do not depend on upper and lower case. */
export function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  if (process.platform !== "win32") return env[name];
  const wanted = name.toLowerCase();
  const found = Object.keys(env).find((k) => k.toLowerCase() === wanted);
  return found === undefined ? undefined : env[found];
}

export const androidHome = (env: NodeJS.ProcessEnv, home: string): string =>
  envValue(env, "ANDROID_USER_HOME") || path.join(home, ".android");

/** Only whether the key is there: it is never opened (rule 44). */
export const hasKey = (env: NodeJS.ProcessEnv, home: string): boolean =>
  fs.existsSync(path.join(androidHome(env, home), "debug.keystore"));

export function readState(home: string): State {
  try {
    const state = JSON.parse(fs.readFileSync(path.join(workFolder(home), "state.json"), "utf8")) as State | null;
    return state?.v === 1 ? state : { v: 1 };
  } catch {
    return { v: 1 };
  }
}

/** A state that cannot be written never changes what a run says or sends: a later run compares again. */
function writeState(home: string, state: State): void {
  const file = path.join(workFolder(home), "state.json");
  const temp = `${file}.tmp`;
  try {
    fs.writeFileSync(temp, `${JSON.stringify(state)}\n`);
    fs.renameSync(temp, file);
  } catch {
    // only the memory of this run is lost
  }
}

export const versionCode = (name: string): number => {
  const [a, b, c] = name.split(".").map(Number);
  return a * 1_000_000 + b * 10_000 + c;
};

/** The published version code, or 0 when nothing usable is published. */
export async function publishedCode(appFolder: string): Promise<number> {
  const published = await openPublished(appFolder);
  if (typeof published === "string") return 0;
  await published.apk.close().catch(() => {});
  return published.app.versionCode;
}

interface Run {
  env: NodeJS.ProcessEnv;
  cwd?: string;
  limitMs: number;
  stop?: AbortSignal;
  /** an open file that takes the output; without it standard output is returned */
  log?: number;
}
interface Ended {
  ok: boolean;
  out: string;
  timedOut: boolean;
}

/** Runs a program without a shell. After the time limit or [stop] it is ended with its children. */
function exec(command: string, args: string[], run: Run): Promise<Ended> {
  return new Promise((resolve) => {
    if (run.stop?.aborted) return resolve({ ok: false, out: "", timedOut: false });
    let out = "";
    let timedOut = false;
    let done = false;
    const child = spawn(command, args, {
      cwd: run.cwd,
      env: run.env,
      shell: false,
      windowsHide: true,
      detached: process.platform !== "win32", // a group of its own, so endTree takes the children
      stdio: run.log === undefined ? ["ignore", "pipe", "ignore"] : ["ignore", run.log, run.log],
    });
    const finish = (ok: boolean): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      run.stop?.removeEventListener("abort", kill);
      resolve({ ok, out, timedOut });
    };
    const kill = (): void => {
      void endTree(child.pid ?? 0).then(() => {
        child.stdout?.destroy();
        setTimeout(() => finish(false), 5000).unref();
      });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, run.limitMs);
    run.stop?.addEventListener("abort", kill, { once: true });
    child.stdout?.setEncoding("utf8").on("data", (part: string) => {
      out += part;
    });
    child.once("error", () => finish(false));
    child.once("close", (code) => finish(code === 0 && !timedOut && !run.stop?.aborted));
  });
}

/** Git without credentials, background maintenance or inherited GIT_* variables. */
export function git(
  env: NodeJS.ProcessEnv,
  args: string[],
  limitMs: number,
  stop?: AbortSignal,
  indexFile?: string,
): Promise<Ended> {
  const clean: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(env)) if (!name.toUpperCase().startsWith("GIT_")) clean[name] = value;
  clean.GIT_TERMINAL_PROMPT = "0";
  if (indexFile) clean.GIT_INDEX_FILE = indexFile;
  const config = ["credential.helper=", "maintenance.auto=false", "gc.auto=0", "core.longpaths=true"];
  config.push("core.autocrlf=false"); // exactly the files of the commit
  return exec("git", [...config.flatMap((c) => ["-c", c]), ...args], { env: clean, limitMs, stop });
}

/** The phone message: a notice in the fixed thread "Headquarters". */
export async function sendNotice(text: string): Promise<boolean> {
  const relay = path.resolve(import.meta.dirname, "..", "channel", "relay.ts");
  const args = [relay, "send", "--notice", "--session", "Headquarters", "--", text];
  return (await exec(process.execPath, args, { env: process.env, limitMs: NOTICE_LIMIT_MS })).ok;
}

/** One run at a time for each work folder: null when another run holds it. The system frees it on any end. */
function claim(work: string): Promise<net.Server | null> {
  const hash = crypto.createHash("sha256").update(path.resolve(work).toLowerCase()).digest("hex").slice(0, 16);
  const name = `headquarters-app-publish-${hash}`;
  const server = net.createServer((socket) => socket.destroy());
  return new Promise((resolve, reject) => {
    server.once("error", (e: NodeJS.ErrnoException) => (e.code === "EADDRINUSE" ? resolve(null) : reject(e)));
    server.listen(process.platform === "win32" ? `\\\\.\\pipe\\${name}` : `\0${name}`, () => resolve(server));
  });
}

const removeFolder = (folder: string): void => {
  try {
    fs.rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } catch {
    // a later run tries again
  }
};

function sdkFolder(parts: Parts): string | null {
  let folder = envValue(parts.env, "ANDROID_HOME");
  if (!folder) {
    try {
      const text = fs.readFileSync(path.join(parts.repo, "phone-app", "local.properties"), "utf8");
      // a Java properties file: a backslash escapes the next character
      folder = /^\s*sdk\.dir\s*[=:]\s*(.+?)\s*$/m.exec(text)?.[1].replace(/\\(.)/g, "$1");
    } catch {
      return null;
    }
  }
  return folder && fs.existsSync(folder) ? path.resolve(folder) : null;
}

/** What is missing for a build, or the build's Java and SDK. */
async function prepare(parts: Parts): Promise<Reason | { java: string; sdk: string }> {
  if (!hasKey(parts.env, parts.home)) return "key";
  const javaHome = envValue(parts.env, "JAVA_HOME");
  const java = javaHome && path.join(javaHome, "bin", process.platform === "win32" ? "java.exe" : "java");
  if (!java || !fs.existsSync(java)) return "java";
  const sdk = sdkFolder(parts);
  if (!sdk) return "sdk";
  if ((await parts.freeBytes()) < MIN_FREE_BYTES) return "disk";
  return { java, sdk };
}

function builtVersion(output: string): unknown {
  try {
    const info = JSON.parse(fs.readFileSync(path.join(output, "output-metadata.json"), "utf8")) as {
      applicationId?: unknown;
      elements?: { versionName?: unknown }[];
    };
    // another application is refused by publish() itself
    return info.applicationId === APP_ID ? info.elements?.[0]?.versionName : undefined;
  } catch {
    return undefined;
  }
}

/** Builds [head] in a folder of its own and publishes it. "stopped": the session ended. */
async function buildAndPublish(
  parts: Parts,
  head: string,
  target: string,
  stop: AbortSignal,
  sessionRuns: () => boolean,
): Promise<Reason | "published" | "not-higher" | "stopped"> {
  const ready = await prepare(parts);
  if (typeof ready === "string") return ready;
  const work = workFolder(parts.home);
  const folder = path.join(work, `r-${crypto.randomBytes(4).toString("hex")}`);
  const src = path.join(folder, "src");
  try {
    fs.mkdirSync(src, { recursive: true });
    const args = [`--git-dir=${path.join(work, "repo.git")}`, `--work-tree=${src}`, "read-tree", "-u", "--reset", head];
    const read = await git(parts.env, args, GIT_LIMIT_MS, stop, path.join(folder, "index"));
    if (stop.aborted) return "stopped";
    if (!read.ok) return "build";
    const app = path.join(src, "phone-app");
    const jar = fs.readFileSync(path.join(app, "gradle", "wrapper", "gradle-wrapper.jar"));
    if (crypto.createHash("sha256").update(jar).digest("hex") !== WRAPPER_SHA256) return "build";

    const env: NodeJS.ProcessEnv = {};
    for (const name of BUILD_ENV) {
      const value = envValue(parts.env, name);
      if (value !== undefined) env[name] = value;
    }
    env.ANDROID_HOME = ready.sdk;
    env.ANDROID_USER_HOME = androidHome(parts.env, parts.home);
    const [command, ...rest] = parts.buildCommand ?? [
      ready.java,
      "-Dorg.gradle.appname=gradlew",
      "-jar",
      "gradle/wrapper/gradle-wrapper.jar",
      "--no-daemon",
      "--console=plain",
      "--max-workers=2",
      "-Pkotlin.compiler.execution.strategy=in-process",
      ":app:assembleDebug",
    ];
    // checked again right before the build: without it Gradle would make a new key
    if (!hasKey(parts.env, parts.home)) return "key";
    const log = fs.openSync(path.join(work, "last-build.log"), "w");
    let built: Ended;
    try {
      built = await exec(command, rest, { env, cwd: app, limitMs: parts.limitMs, stop, log });
    } finally {
      fs.closeSync(log);
    }
    if (stop.aborted || !sessionRuns()) return "stopped";
    if (built.timedOut) return "time";
    if (!built.ok) return "build";
    const output = path.join(app, "app", "build", "outputs", "apk", "debug");
    const version = builtVersion(output);
    if (version !== undefined && version !== target) return "refused";
    try {
      await publish(output, parts.appFolder, { onlyHigher: true });
    } catch (e) {
      if (e instanceof NotHigher) return "not-higher";
      return e instanceof Refused && e.message !== NOT_WRITTEN ? "refused" : "write";
    }
    return "published";
  } catch {
    return stop.aborted ? "stopped" : "build";
  } finally {
    removeFolder(folder);
  }
}

async function failed(parts: Parts, reason: Reason, target: string | null, change: string): Promise<void> {
  const before = (await publishedCode(parts.appFolder)) > 0 ? " The version before is still offered." : "";
  const what = target ? `Version ${target}` : "The phone app";
  const text = `${what} could not be published: ${REASONS[reason]}${before}`;
  parts.say(text);
  const state = readState(parts.home);
  state.last = { at: parts.now().toISOString(), result: "failed", version: target, reason };
  const reasons = state.told?.change === change ? state.told.reasons : [];
  if (!reasons.includes(reason)) {
    if (await parts.notify(text)) state.told = { change, reasons: [...reasons, reason] };
    else parts.say("The message to the phone could not be sent.");
  }
  writeState(parts.home, state);
}

const isNight = (parts: Parts): boolean => {
  const now = parts.now();
  return [now, new Date(now.getTime() + BUILD_LIMIT_MS)].some((t) =>
    ["wrapUp", "stop", "late"].includes(check(t, parts.night).stage),
  );
};

/**
 * The bare repository in the work folder, ready for a fetch. A damaged one (an interrupted run) is removed
 * and made new; this is decided without the network, so an unreachable GitHub costs no new download.
 */
async function ownRepository(parts: Parts, repo: string, stop: AbortSignal): Promise<void> {
  // left by a run that was killed; this run holds the claim
  for (const lock of ["refs/heads/develop.lock", "packed-refs.lock", "config.lock", "HEAD.lock"]) {
    try {
      fs.rmSync(path.join(repo, lock), { force: true });
    } catch {
      // repo.git is not a folder: the check below removes it
    }
  }
  if (fs.existsSync(repo)) {
    const args = [`--git-dir=${repo}`, "fsck", "--no-dangling", "--no-progress"];
    const sound = await git(parts.env, args, GIT_LIMIT_MS, stop);
    if (!sound.ok && !sound.timedOut && !stop.aborted) removeFolder(repo);
  }
  if (!(await git(parts.env, ["init", "--bare", "--quiet", repo], GIT_LIMIT_MS, stop)).ok)
    throw new Error("no repository");
}

/** What a run knows about what it publishes, for the message about an unexpected error. */
interface Seen {
  head?: string;
  change?: string;
  version?: string;
}

/** Publishes until nothing is due or something fails; the exit code. */
async function publishWaiting(
  parts: Parts,
  seen: Seen,
  stop: AbortSignal,
  sessionRuns: () => boolean,
): Promise<number> {
  const work = workFolder(parts.home);
  const repo = path.join(work, "repo.git");
  const built = new Set<string>(); // a head is built once in a run
  for (;;) {
    Object.assign(seen, { head: undefined, change: undefined, version: undefined });
    await ownRepository(parts, repo, stop);
    const at = `--git-dir=${repo}`;
    const fetch = [at, "fetch", "--quiet", "--no-tags", parts.address, "+refs/heads/develop:refs/heads/develop"];
    const fetched = (await git(parts.env, fetch, FETCH_LIMIT_MS, stop)).ok;
    if (stop.aborted) return 0;
    if (!fetched) {
      parts.say("The phone app was not published: GitHub could not be reached. The next session tries again.");
      return 1;
    }
    const read = async (args: string[]): Promise<string> => {
      const r = await git(parts.env, [at, ...args], GIT_LIMIT_MS, stop);
      if (!r.ok) throw new Error("git failed");
      return r.out.trim();
    };
    const versionAt = async (commit: string): Promise<string> => {
      const { version } = JSON.parse(await read(["show", `${commit}:package.json`])) as { version?: unknown };
      if (typeof version !== "string" || !VERSION_NAME_RE.test(version)) throw new Error("not a version");
      return version;
    };
    const head = await read(["rev-parse", "refs/heads/develop"]);
    seen.head = head;
    const change = await read(["log", "-1", "--first-parent", "--format=%H", head, "--", "phone-app"]);
    if (!change) return 0;
    seen.change = change;
    seen.version = await versionAt(change);
    const needed = versionCode(seen.version);

    const cover = (): void => {
      writeState(parts.home, { ...readState(parts.home), covered: { head, versionCode: needed } });
    };
    if ((await publishedCode(parts.appFolder)) >= needed) {
      cover();
      return 0;
    }
    const target = await versionAt(head);
    // develop's version went down: what a build of it gives can never hold the change
    if (versionCode(target) < needed) throw new Error("the version went down");
    seen.version = target;
    if (built.has(head)) return 0;
    if (isNight(parts)) {
      parts.say("The new phone app version is left for later: the PC goes off soon. A later session publishes it.");
      return 0;
    }
    built.add(head);
    const result = await buildAndPublish(parts, head, target, stop, sessionRuns);
    if (result === "stopped") return 0;
    if (result === "not-higher") continue; // someone published meanwhile: compare again
    if (result !== "published") {
      await failed(parts, result, target, change);
      return 1;
    }
    const { told: _told, ...state } = readState(parts.home);
    const last: State["last"] = { at: parts.now().toISOString(), result: "published", version: target, reason: null };
    writeState(parts.home, { ...state, covered: { head, versionCode: needed }, last });
    const text = `Version ${target} of the phone app is ready. Open PCs and tap Check for update.`;
    const sent = await parts.notify(text);
    parts.say(sent ? text : `${text} The message to the phone could not be sent.`);
  }
}

/** One "run"; the exit code. */
export async function publishRun(parts: Parts): Promise<number> {
  if (readSwitch(parts.repo) !== "on") return 0;
  const session = openProcess(parts.sessionPid);
  if (!session) {
    parts.say("The phone app was not published: the session that asked for it was not found.");
    return 1;
  }
  let server: net.Server | null = null;
  let watch: NodeJS.Timeout | undefined;
  try {
    const work = workFolder(parts.home);
    refuseInsideRepo(path.join(work, "state.json"), "app work folder");
    server = await claim(work);
    if (!server) return 0;
    fs.mkdirSync(work, { recursive: true });
    for (const name of fs.readdirSync(work)) if (/^r-[0-9a-f]{8}$/.test(name)) removeFolder(path.join(work, name));
    const ended = new AbortController();
    watch = setInterval(() => {
      if (!session.running()) ended.abort();
    }, WATCH_MS);
    const seen: Seen = {};
    try {
      return await publishWaiting(parts, seen, ended.signal, () => session.running());
    } catch {
      if (ended.signal.aborted || !session.running()) return 0;
      // sent once for a phone app change; for a head when the change could not be found
      await failed(parts, "error", seen.version ?? null, seen.change ?? seen.head ?? "unknown");
      return 1;
    }
  } catch {
    // before the claim, or the failure itself could not be told
    // no detail: it could hold a path or text from outside (rule 49)
    parts.say("The phone app could not be published: something went wrong. Ask a session to look into it.");
    return 1;
  } finally {
    clearInterval(watch);
    session.close();
    server?.close();
  }
}
