// The channel starter (#119, ADR 0018): lists what the phone may start, runs the owner's launcher, stops what
// it started and starts such a session fresh (#139). It knows nothing about HTTP; the relay (relay-server.ts) holds one per process. It has no
// timer: states are worked out when a request asks. node: modules and files in tools/ only (D9).
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Listener } from "./presence.ts";
import { endTree, openProcess } from "./processes.ts";
import { createLog } from "./relay-supervisor.ts";
import { shutdownWatch } from "./shutdown.ts";
import { buildStart, sessionNameOf } from "./start-message.ts";
import {
  ACCOUNTS,
  type Account,
  outputFile,
  readRecord,
  removeOrphans,
  removeRecord,
  type StarterRecord,
  wasHeard,
  writeRecord,
} from "./starter-records.ts";
import { MODEL_RE, readStarterSettings, type StarterSettings } from "./starter-settings.ts";
import { normSession, storePath } from "./store.ts";

export const STARTING_SECONDS = 180; // without a heartbeat: "starting" this long at most
export const LAUNCH_SECONDS = 30; // the launcher has to end within this
const LOG_CAP = 1 << 20; // with one old file
const STOP_WAIT_MS = 5000;
const START_TOLERANCE_MS = 2000;
const TAIL_BYTES = 4096;
const REPO = path.resolve(import.meta.dirname, "..", "..");
const CLI = path.join(import.meta.dirname, "relay.ts");
const DROPPED_ENV = ["HQ_CHANNEL_TRUST_FROM", "NODE_OPTIONS", "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT"];

export type State = "listening" | "busy" | "starting" | "started, not listening";
export interface SessionView {
  id: string;
  project: string;
  session: string;
  account: Account;
  model: string | null;
  state: State;
  started: string;
}
export type StartResult =
  | { status: 201; id: string }
  | { status: 400 | 409 | 500 | 502; error: string; shutdown?: string };
export type StopResult = { status: 200; id: string } | { status: 404 | 500; error: string };
// "stopped": whether the old session was ended before the refusal or the failure.
export type FreshResult =
  | { status: 201; id: string }
  | { status: 400 | 404 | 409 | 500 | 502; error: string; stopped: boolean; shutdown?: string };

export interface StarterDeps {
  settingsFile: string | undefined; // without one the starter is not configured
  startingSeconds?: number;
  launchSeconds?: number;
  live(): Listener[]; // the relay's one presence reader
  announce(session: string, account: string, text: string): Promise<void>; // a notice; rejects when not written
  log(line: string): void; // the relay log
  processes?: { openProcess: typeof openProcess; endTree: typeof endTree };
}

interface Who {
  project?: string;
  account?: string;
  model?: string;
}
type Launched = { pid: number; detail?: never } | { pid?: never; detail: string };
type Refusal = { status: 400 | 409 | 502; error: string; shutdown?: string };
type Checked = { who: Who } & (
  | { refusal: Refusal }
  | {
      refusal?: never;
      settings: StarterSettings;
      project: StarterSettings["projects"][number];
      account: Account;
      model: string | null;
    }
);

const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const isFolder = (folder: string): boolean => {
  try {
    return fs.statSync(folder).isDirectory();
  } catch {
    return false;
  }
};

// The relay's environment without what would let a session write as "phone" or change its Node.
function launcherEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of Object.keys(env)) {
    const upper = name.toUpperCase(); // names have no case on Windows
    if (DROPPED_ENV.includes(upper) || upper.startsWith("HQ_RELAY_")) delete env[name];
  }
  if (env.HQ_CHANNEL_STORE) env.HQ_CHANNEL_STORE = path.resolve(env.HQ_CHANNEL_STORE);
  return env;
}

// The pid of the last non-empty line, or undefined.
function lastLinePid(file: string): number | undefined {
  const fd = fs.openSync(file, "r");
  try {
    const size = fs.fstatSync(fd).size;
    const buf = Buffer.alloc(Math.min(size, TAIL_BYTES));
    const n = fs.readSync(fd, buf, 0, buf.length, size - buf.length);
    const last = buf
      .subarray(0, n)
      .toString("utf8")
      .split("\n")
      .map((l) => l.replace(/^\uFEFF/, "").trim())
      .findLast((l) => l !== "");
    const pid = (JSON.parse(last ?? "") as { pid?: unknown } | null)?.pid;
    return Number.isInteger(pid) && (pid as number) > 0 ? (pid as number) : undefined;
  } catch {
    return undefined;
  } finally {
    fs.closeSync(fd);
  }
}

export function createStarter(deps: StarterDeps) {
  const processes = deps.processes ?? { openProcess, endTree };
  const startingMs = (deps.startingSeconds ?? STARTING_SECONDS) * 1000;
  const launchMs = (deps.launchSeconds ?? LAUNCH_SECONDS) * 1000;
  const inFlight = new Set<string>(); // ids whose launcher runs in this process
  const stops = new Map<string, Promise<StopResult>>();
  const freshRuns = new Map<string, Promise<FreshResult>>();
  const stamp = (text: string): void => deps.log(`${new Date().toISOString()} ${text}`);

  let lastReason = "";
  function settings(): StarterSettings | undefined {
    if (deps.settingsFile === undefined) return undefined;
    const r = readStarterSettings(deps.settingsFile, CLI);
    const reason = r.reason ?? "";
    if (reason !== lastReason && reason !== "") stamp(`starter not set up: ${reason}`);
    lastReason = reason;
    return r.settings;
  }

  // starter.log holds checked values only; a value that was not accepted is "-".
  function note(action: "start" | "stop" | "fresh", who: Who, result: string): void {
    const file = path.join(path.dirname(storePath()), "starter.log");
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
    } catch {
      // the log is best effort
    }
    createLog(file, LOG_CAP).write(
      `${action} project=${who.project ?? "-"} account=${who.account ?? "-"} model=${who.model ?? "-"} result=${result}`,
    );
  }
  // Only values that are still well formed leave a record that someone may have edited.
  const whoOf = (r: StarterRecord): Who => ({
    project: /^[A-Za-z0-9_-]{1,64}$/.test(r.project) ? r.project : undefined,
    account: r.account,
    model: r.model !== null && MODEL_RE.test(r.model) ? r.model : undefined,
  });

  // The night guard's rule, one watch per relay.
  let watch: Promise<() => string | null> | undefined;
  const nightWatch = (): Promise<() => string | null> => {
    watch ??= shutdownWatch(() => stamp("warning: the night guard cannot be checked; the starter allows starts"));
    return watch;
  };

  // Without this no process can be told apart, so nothing is started, ended or forgotten.
  const canRead = (): boolean => {
    const self = processes.openProcess(process.pid);
    self?.close();
    return self !== null;
  };
  function stillRuns(record: StarterRecord & { pid: number }): boolean {
    const ref = processes.openProcess(record.pid);
    if (!ref) return !canRead();
    ref.close();
    return ref.start === record.processStart;
  }

  // The records that are still valid, with their state; dead ones are removed.
  function look(): { record: StarterRecord; state: State }[] {
    const live = deps.live();
    const found: { record: StarterRecord; state: State }[] = [];
    for (const account of ACCOUNTS) {
      const record = readRecord(account);
      if (!record) continue;
      const age = Date.now() - Date.parse(record.createdAt); // wall clock: it must survive a restart
      const young = age >= 0 && age <= startingMs;
      const { pid } = record;
      const valid = pid === null ? young || inFlight.has(record.id) : stillRuns({ ...record, pid });
      if (!valid) {
        removeRecord(record);
        continue;
      }
      const key = normSession(record.session);
      let state: State = "started, not listening";
      if (live.some((l) => l.account === account && normSession(l.session) === key)) state = "listening";
      else if (wasHeard(record.id)) state = "busy";
      else if (pid === null || young) state = "starting";
      found.push({ record, state });
    }
    return found;
  }

  function list() {
    const s = settings();
    return {
      configured: s !== undefined,
      projects: s?.projects.map(({ id, name }) => ({ id, name })) ?? [],
      accounts: s?.accounts ?? [],
      models: s?.models ?? [],
      startFresh: true, // this relay has POST /start-fresh, set up or not
      sessions: look().map(
        ({ record, state }): SessionView => ({
          id: record.id,
          project: record.project,
          session: record.session,
          account: record.account,
          model: record.model,
          state,
          started: record.createdAt,
        }),
      ),
    };
  }

  function announce(record: StarterRecord, project: string, what: "started" | "stopped"): void {
    const text = `Channel starter: session ${what} (${project}, account ${record.account}).`;
    // not awaited: the answer to the phone does not wait, and a failure undoes nothing
    deps.announce(record.session, record.account, text).catch(() => stamp("starter notice was not written"));
  }

  // Runs the launcher without a shell. Its output goes to a file: a pipe stays open while a window inherited it.
  async function runLauncher(launcher: StarterSettings["launcher"], payload: string, id: string): Promise<Launched> {
    const file = outputFile(id);
    try {
      const fd = fs.openSync(file, "w");
      let exit: Promise<number | null | "not started">;
      let pid: number | undefined;
      let kill: () => void;
      try {
        const child = spawn(launcher.program, [...launcher.args, payload], {
          shell: false,
          windowsHide: true,
          cwd: os.homedir(),
          env: launcherEnv(),
          stdio: ["ignore", fd, "ignore"],
          detached: process.platform !== "win32",
        });
        exit = new Promise((resolve) => {
          child.on("error", () => resolve("not started")); // "on": a failed kill reports here too
          child.once("exit", (code) => resolve(code));
        });
        pid = child.pid;
        kill = () => child.kill("SIGKILL");
      } finally {
        fs.closeSync(fd);
      }
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<"timeout">((resolve) => {
        timer = setTimeout(() => resolve("timeout"), launchMs);
      });
      const code = await Promise.race([exit, late]);
      clearTimeout(timer);
      if (code === "timeout") {
        if (pid !== undefined) await processes.endTree(pid);
        kill();
        await exit;
        return { detail: "timeout" };
      }
      if (code === "not started") return { detail: "not started" };
      if (code !== 0) return { detail: "exit code" };
      const reported = lastLinePid(file);
      return reported === undefined ? { detail: "no pid" } : { pid: reported };
    } catch {
      return { detail: "not started" };
    } finally {
      try {
        fs.rmSync(file, { force: true });
      } catch {
        // the next start removes it
      }
    }
  }

  async function launch(
    record: StarterRecord,
    launcher: StarterSettings["launcher"],
    payload: string,
    project: string,
  ): Promise<StartResult> {
    const who = whoOf(record);
    const failed = (detail: string): StartResult => {
      removeRecord(record);
      note("start", who, `failed: launcher failed (${detail})`);
      return { status: 502, error: "launcher failed" };
    };
    const launchedAt = Date.now();
    const launched = await runLauncher(launcher, payload, record.id);
    if (launched.pid === undefined) return failed(launched.detail);
    const ref = processes.openProcess(launched.pid);
    if (!ref) return failed("no pid");
    try {
      // a process from before the launch is not ours (for example the terminal program with other windows)
      if (ref.startedAtMs < launchedAt - START_TOLERANCE_MS) return failed("process not new");
      try {
        writeRecord({ ...record, pid: launched.pid, processStart: ref.start });
      } catch {
        await processes.endTree(launched.pid); // a session that cannot be recorded could not be stopped
        removeRecord(record);
        note("start", who, "failed: record not written");
        return { status: 500, error: "internal error" };
      }
    } finally {
      ref.close();
    }
    note("start", who, "started");
    announce(record, project, "started");
    return { status: 201, id: record.id };
  }

  // Every reason to refuse a start, in this order. "old" is the session that a fresh one is to replace: it and
  // its listener do not take the account, and its model has to be offered still. No await in here.
  function check(want: Record<string, unknown>, due: () => string | null, old?: StarterRecord): Checked {
    const s = settings();
    const project = s?.projects.find((p) => p.id === want.project);
    const account = s?.accounts.find((a) => a === want.account);
    const model = typeof want.model === "string" && MODEL_RE.test(want.model) ? want.model : null;
    const who: Who = { project: project?.id, account, model: model ?? undefined };
    const refuse = (status: Refusal["status"], error: string, shutdown?: string): Checked => ({
      who,
      refusal: shutdown === undefined ? { status, error } : { status, error, shutdown },
    });
    if (!s) return refuse(502, "starter not set up");
    if (!project) return refuse(400, "project not listed");
    if (!account) return refuse(400, "account not on this PC");
    if (Object.hasOwn(want, "model") && model === null) return refuse(400, "model not valid");
    if (old && model !== null && !s.models.includes(model)) return refuse(400, "model not offered");
    const shutdown = due();
    if (shutdown !== null) return refuse(409, "after wrap-up time", shutdown);
    if (!canRead()) return refuse(502, "starter not set up");
    const mine = look().find((x) => x.record.account === account && x.record.id !== old?.id);
    if (mine?.state === "starting") return refuse(409, "already starting");
    const oldName = old && normSession(old.session);
    if (mine || deps.live().some((l) => l.account === account && normSession(l.session) !== oldName))
      return refuse(409, "already listening");
    if (!isFolder(project.folder)) return refuse(502, "project folder missing");
    return { who, settings: s, project, account, model };
  }

  async function start(body: Record<string, unknown>): Promise<StartResult> {
    const due = await nightWatch();
    // From here to the written record there is no await: that is what lets only one of parallel requests start.
    const checked = check(body, due);
    const { who } = checked;
    if (checked.refusal) {
      note("start", who, `refused: ${checked.refusal.error}`);
      return checked.refusal;
    }
    const { settings: s, project, account, model } = checked;

    const record: StarterRecord = {
      v: 1,
      id: randomUUID(),
      project: project.id,
      session: sessionNameOf(project.name, account),
      account,
      model,
      createdAt: new Date().toISOString(),
      pid: null,
      processStart: null,
    };
    const { payload } = buildStart({
      account,
      model,
      project,
      others: s.projects.filter((p) => p !== project),
      repo: REPO,
      settingsFile: path.resolve(deps.settingsFile as string),
      windows: process.platform === "win32",
    });
    try {
      writeRecord(record);
    } catch {
      note("start", who, "failed: record not written");
      return { status: 500, error: "internal error" };
    }
    removeOrphans();
    inFlight.add(record.id);
    try {
      return await launch(record, s.launcher, payload, project.name);
    } finally {
      inFlight.delete(record.id);
    }
  }

  async function end(id: string | null): Promise<StopResult> {
    const record = ACCOUNTS.map(readRecord).find((r) => r !== null && r.id === id);
    const notFound = (): StopResult => {
      note("stop", record ? whoOf(record) : {}, "refused: not found");
      return { status: 404, error: "not found" };
    };
    if (!record || record.pid === null) return notFound();
    const ref = processes.openProcess(record.pid);
    if (!ref || ref.start !== record.processStart) {
      ref?.close();
      const result = notFound();
      if (canRead()) removeRecord(record);
      return result;
    }
    // the open handle keeps the process id from passing to another process until the end is seen
    try {
      await processes.endTree(record.pid);
      const t0 = performance.now();
      while (ref.running() && performance.now() - t0 < STOP_WAIT_MS) await delay(50);
      if (ref.running()) {
        note("stop", whoOf(record), "failed: still running");
        return { status: 500, error: "internal error" };
      }
    } finally {
      ref.close();
    }
    removeRecord(record);
    note("stop", whoOf(record), "stopped");
    // the project's name may have left the settings; the session name ends with the account
    announce(record, record.session.slice(0, -(record.account.length + 1)), "stopped");
    return { status: 200, id: record.id };
  }

  // A second stop of the same session while the first runs gets the same result.
  function stop(id: string | null): Promise<StopResult> {
    const key = id ?? "";
    const running = stops.get(key);
    if (running) return running;
    const result = end(id).finally(() => stops.delete(key));
    stops.set(key, result);
    return result;
  }

  // Start fresh (ADR 0018, #139): every reason to refuse the new start is looked for before the old session is
  // ended, and nothing is started unless it was ended. An unexpected error is not caught: then it is not known.
  async function replace(id: string | null): Promise<FreshResult> {
    const due = await nightWatch();
    const old = look().find((x) => x.record.id === id && x.record.pid !== null)?.record;
    const refuse = (status: 400 | 404 | 409 | 500 | 502, error: string, shutdown?: string): FreshResult => {
      note("fresh", old ? whoOf(old) : {}, `refused: ${error}`);
      const result = { status, error, stopped: false };
      return shutdown === undefined ? result : { ...result, shutdown };
    };
    if (!old) return refuse(404, "not found");
    const { project, account, model } = old;
    const want = model === null ? { project, account } : { project, account, model };
    const { refusal } = check(want, due, old);
    if (refusal) return refuse(refusal.status, refusal.error, refusal.shutdown);
    const ended = await stop(old.id);
    if (ended.status === 404) return refuse(404, "not found");
    if (ended.status !== 200) return refuse(500, "not stopped");
    // a child of the ended window can live a moment longer: its listener gets time to go
    const t0 = performance.now();
    while (deps.live().some((l) => l.account === account) && performance.now() - t0 < STOP_WAIT_MS) await delay(50);
    const started = await start(want);
    return started.status === 201 ? started : { ...started, stopped: true };
  }

  // A second request for the same session while the first runs gets the same result.
  function startFresh(id: string | null): Promise<FreshResult> {
    const key = id ?? "";
    const running = freshRuns.get(key);
    if (running) return running;
    const result = replace(id).finally(() => freshRuns.delete(key));
    freshRuns.set(key, result);
    return result;
  }

  return { list, start, stop, startFresh };
}
