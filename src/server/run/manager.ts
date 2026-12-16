// #48, ADR 0012: the process manager. One run per project id; the state machine is
// stopped -> starting -> running -> stopping -> stopped, and starting -> failed.
// The manager knows nothing about the registry: it gets a ready command and folder from project-run.ts.
// Output is held in memory only; the log gets the project id, the state and the exit code, nothing else.
import { randomUUID } from "node:crypto";
import type { RunFailCode, RunOpens, RunState, RunStatus } from "../../shared/api.ts";
import { findLocalAddress } from "./address.ts";
import { createOutputBuffer, type OutputBuffer } from "./output.ts";
import { probeLocal } from "./probe.ts";
import { createTreeKiller, defaultSpawn, type RunChild, type SpawnFn, type TreeKiller } from "./process-tree.ts";

export interface StartSpec {
  /** The program and its arguments, exactly as they are started. */
  command: string[];
  /** The real path of the project folder. */
  cwd: string;
  /** The words shown to the owner ("Runs: ..."); the command itself when absent. */
  display?: string[];
  /** "window": the program opens its own window; no local address is looked for. */
  opens: RunOpens;
}

export interface RunManager {
  status(id: string): RunStatus;
  start(id: string, spec: StartSpec): Promise<RunStatus>;
  stop(id: string): Promise<RunStatus>;
  stopAll(options?: { force?: boolean }): Promise<void>;
  killAllSync(): void;
}

export interface RunManagerDeps {
  spawnFn?: SpawnFn;
  treeKiller?: TreeKiller;
  probe?: (url: string) => Promise<boolean>;
  setTimer?: (fn: () => void, ms: number) => NodeJS.Timeout;
  clearTimer?: (handle: NodeJS.Timeout) => void;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  graceMs?: number;
  spawnTimeoutMs?: number;
  addressNoteMs?: number;
  probeEveryMs?: number;
  log?: (message: string) => void;
}

const DROPPED_ENV = /^(npm_.*|INIT_CWD|NODE_OPTIONS|NODE_ENV|HQ_.*)$/i;
const LEFTOVER_MS = 2000;
const ACTIVE: readonly RunState[] = ["starting", "running", "stopping"];

/** ADR 0012 rule 5: the server's environment without npm, Node and Headquarters settings. */
export function runEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined && !DROPPED_ENV.test(key)) out[key] = value;
  }
  out.NO_COLOR = "1";
  out.FORCE_COLOR = "0";
  return out;
}

interface Run {
  id: string;
  runId: string;
  command: string[];
  opens: RunOpens;
  state: RunState;
  child: RunChild | null;
  pid: number | null;
  exited: boolean;
  stopRequested: boolean;
  byStop: boolean;
  forced: boolean;
  failure: { code: RunFailCode; message: string } | null;
  exit: { code: number | null; signal: string | null; byStop: boolean; forced: boolean } | null;
  leftover: boolean;
  address: { url: string; answers: boolean } | null;
  addressNote: "none-yet" | null;
  buffer: OutputBuffer;
  timers: Set<NodeJS.Timeout>;
  graceTimer: NodeJS.Timeout | null;
  probing: boolean;
  closed: boolean;
  waiters: (() => void)[];
  settled: Promise<void>;
  settle: () => void;
}

const EMPTY: RunStatus = {
  ok: true,
  command: [],
  opens: "web",
  state: "stopped",
  runId: null,
  failure: null,
  exit: null,
  leftover: false,
  lines: [],
  droppedLines: 0,
  address: null,
  addressNote: null,
};

const clip = (word: string): string =>
  [...word]
    .filter((ch) => ch.charCodeAt(0) >= 32)
    .slice(0, 200)
    .join("");

function startFailure(error: NodeJS.ErrnoException, name: string): { code: RunFailCode; message: string } {
  if (error.code === "ENOENT") {
    return {
      code: "not-found",
      message: `The program "${clip(name)}" was not found. Check the run command in the registry.`,
    };
  }
  if (error.code === "EACCES" || error.code === "EPERM") {
    return {
      code: "no-permission",
      message: `The program "${clip(name)}" could not be started: permission was denied.`,
    };
  }
  return { code: "failed", message: `The command could not be started (${error.code ?? "unknown error"}).` };
}

export function createRunManager(deps: RunManagerDeps = {}): RunManager {
  const spawnFn = deps.spawnFn ?? defaultSpawn;
  const platform = deps.platform ?? process.platform;
  const killer = deps.treeKiller ?? createTreeKiller({ platform });
  const probe = deps.probe ?? probeLocal;
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((h) => clearTimeout(h));
  const env = deps.env ?? process.env;
  const graceMs = deps.graceMs ?? 5000;
  const spawnTimeoutMs = deps.spawnTimeoutMs ?? 10_000;
  const addressNoteMs = deps.addressNoteMs ?? 60_000;
  const probeEveryMs = deps.probeEveryMs ?? 1000;
  const log = deps.log ?? ((message: string) => console.log(message));
  const runs = new Map<string, Run>();

  function snapshot(run: Run): RunStatus {
    const live = ACTIVE.includes(run.state);
    return {
      ok: true,
      command: [...run.command],
      opens: run.opens,
      state: run.state,
      runId: run.runId,
      failure: run.failure,
      exit: run.exit,
      leftover: run.leftover,
      lines: run.buffer.lines(),
      droppedLines: run.buffer.dropped(),
      address: live && run.address ? { ...run.address } : null,
      addressNote: run.state === "running" ? run.addressNote : null,
    };
  }

  function after(run: Run, ms: number, fn: () => void): NodeJS.Timeout {
    const handle = setTimer(() => {
      run.timers.delete(handle);
      fn();
    }, ms);
    run.timers.add(handle);
    return handle;
  }

  function clearTimers(run: Run): void {
    for (const t of run.timers) clearTimer(t);
    run.timers.clear();
    run.graceTimer = null;
  }

  function resolveWaiters(run: Run): void {
    const list = run.waiters.splice(0);
    for (const w of list) w();
  }

  function logState(run: Run, extra = ""): void {
    log(`Run ${run.id}: ${run.state}${extra}`);
  }

  function fail(run: Run, failure: { code: RunFailCode; message: string }): void {
    run.state = "failed";
    run.failure = failure;
    logState(run, ` (${failure.code})`);
    clearTimers(run);
    run.settle();
    resolveWaiters(run);
  }

  async function safely(action: () => Promise<void> | void): Promise<void> {
    try {
      await action();
    } catch {
      // The process may be gone already; the grace timer and the exit event decide what happens next.
    }
  }

  function forceTree(run: Run): Promise<void> {
    if (run.exited || run.pid === null) return Promise.resolve();
    const pid = run.pid;
    return safely(() => killer.force(pid));
  }

  async function beginStop(run: Run): Promise<void> {
    if (run.state !== "running" && run.state !== "starting") return;
    run.byStop = true;
    run.state = "stopping";
    logState(run);
    if (run.exited || run.pid === null) return;
    const pid = run.pid;
    run.graceTimer = after(run, graceMs, () => {
      if (run.exited) return;
      run.forced = true;
      void forceTree(run);
    });
    await safely(() => killer.stop(pid));
  }

  function checkAddress(run: Run, text: string): void {
    if (run.opens === "window") return;
    if (run.address !== null) return;
    const url = findLocalAddress(text);
    if (url === null) return;
    run.address = { url, answers: false };
    runProbe(run);
  }

  function runProbe(run: Run): void {
    if (run.probing || run.closed || run.address === null || run.address.answers) return;
    const address = run.address;
    run.probing = true;
    void probe(address.url)
      .catch(() => false)
      .then((answers) => {
        run.probing = false;
        if (run.exited || runs.get(run.id) !== run) return;
        if (answers) address.answers = true;
        else after(run, probeEveryMs, () => runProbe(run));
      });
  }

  function onSpawn(run: Run): void {
    if (run.state !== "starting") return;
    run.state = "running";
    logState(run);
    for (const t of run.timers) clearTimer(t);
    run.timers.clear();
    if (run.opens !== "window") {
      after(run, addressNoteMs, () => {
        if (run.address === null) run.addressNote = "none-yet";
      });
    }
    if (run.stopRequested) void beginStop(run);
    resolveWaiters(run);
  }

  function onExit(run: Run, code: number | null, signal: string | null): void {
    if (run.exited) return;
    run.exited = true;
    clearTimers(run);
    const wasFailed = run.state === "failed";
    run.exit = { code, signal, byStop: run.byStop, forced: run.forced };
    if (!wasFailed) run.state = "stopped";
    logState(run, ` (exit code ${code ?? "none"}${signal ? `, signal ${signal}` : ""})`);
    // POSIX: after every exit (on its own or after a stop) children may be left behind; they share the process group.
    if (platform !== "win32" && run.pid !== null) {
      const pid = run.pid;
      void safely(() => killer.force(pid));
    }
    if (platform === "win32" && !run.closed) {
      after(run, LEFTOVER_MS, () => {
        if (!run.closed) run.leftover = true;
      });
    }
    run.settle();
    resolveWaiters(run);
  }

  function attach(run: Run, child: RunChild): void {
    child.on("error", (error: NodeJS.ErrnoException) => {
      if (run.state === "starting") {
        fail(run, startFailure(error, run.command[0] ?? ""));
      }
    });
    child.on("spawn", () => onSpawn(run));
    child.on("exit", (code, signal) => onExit(run, code, signal));
    child.on("close", () => {
      run.closed = true;
      for (const t of run.timers) clearTimer(t);
      run.timers.clear();
    });
    child.stdout?.on("data", (chunk: Buffer) => run.buffer.push("out", chunk));
    child.stderr?.on("data", (chunk: Buffer) => run.buffer.push("err", chunk));
    child.stdout?.on("end", () => run.buffer.end("out"));
    child.stderr?.on("end", () => run.buffer.end("err"));
  }

  function start(id: string, spec: StartSpec): Promise<RunStatus> {
    // The slot is claimed here, before any await, so parallel requests start at most one process.
    const current = runs.get(id);
    if (current && ACTIVE.includes(current.state)) return Promise.resolve(snapshot(current));
    let settle: () => void = () => {};
    const settled = new Promise<void>((resolve) => {
      settle = resolve;
    });
    const run: Run = {
      id,
      runId: randomUUID(),
      command: [...(spec.display ?? spec.command)],
      opens: spec.opens,
      state: "starting",
      child: null,
      pid: null,
      exited: false,
      stopRequested: false,
      byStop: false,
      forced: false,
      failure: null,
      exit: null,
      leftover: false,
      address: null,
      addressNote: null,
      buffer: createOutputBuffer({
        maxLines: 200,
        maxLineChars: 2000,
        onLine: (text) => checkAddress(run, text),
      }),
      timers: new Set(),
      graceTimer: null,
      probing: false,
      closed: false,
      waiters: [],
      settled,
      settle,
    };
    runs.set(id, run);
    logState(run);
    const [file = "", ...args] = spec.command;
    const done = new Promise<RunStatus>((resolve) => run.waiters.push(() => resolve(snapshot(run))));
    try {
      const child = spawnFn(file, args, {
        cwd: spec.cwd,
        env: runEnv(env),
        shell: false,
        windowsVerbatimArguments: false,
        windowsHide: spec.opens !== "window",
        detached: platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
      });
      run.child = child;
      run.pid = child.pid ?? null;
      attach(run, child);
    } catch (e) {
      fail(run, startFailure(e as NodeJS.ErrnoException, run.command[0] ?? ""));
      return done;
    }
    after(run, spawnTimeoutMs, () => {
      if (run.state !== "starting") return;
      const seconds = Math.max(1, Math.round(spawnTimeoutMs / 1000));
      const pid = run.pid;
      fail(run, { code: "start-timeout", message: `The command did not start within ${seconds} seconds.` });
      if (pid !== null && !run.exited) void safely(() => killer.force(pid));
    });
    return done;
  }

  async function stop(id: string): Promise<RunStatus> {
    const run = runs.get(id);
    if (!run) return { ...EMPTY };
    if (run.state === "starting") {
      run.stopRequested = true;
      run.byStop = true;
    } else if (run.state === "running") {
      await beginStop(run);
    }
    return snapshot(run);
  }

  async function stopAll(options: { force?: boolean } = {}): Promise<void> {
    const live = [...runs.values()].filter((r) => ACTIVE.includes(r.state));
    const pending: Promise<void>[] = [];
    for (const run of live) {
      if (run.state === "starting") {
        run.stopRequested = true;
        run.byStop = true;
      }
      if (options.force) {
        run.byStop = true;
        if (run.state === "running") run.state = "stopping";
        if (run.state === "stopping" || run.state === "starting") {
          run.forced = true;
          pending.push(forceTree(run));
        }
      } else if (run.state === "running") {
        pending.push(beginStop(run));
      }
    }
    await Promise.all(pending);
    // Waits for every process to end; the cap keeps a stuck process from holding up the shutdown.
    let cap: NodeJS.Timeout | undefined;
    const capped = new Promise<void>((resolve) => {
      cap = setTimer(resolve, options.force ? 2000 : graceMs + 3000);
    });
    await Promise.race([Promise.all(live.map((r) => r.settled)), capped]);
    if (cap !== undefined) clearTimer(cap);
    for (const run of runs.values()) clearTimers(run);
  }

  function killAllSync(): void {
    for (const run of runs.values()) {
      if (run.exited || run.pid === null || !ACTIVE.includes(run.state)) continue;
      try {
        killer.forceSync(run.pid);
      } catch {
        // Nothing more can be done while the process exits.
      }
    }
  }

  return {
    status: (id) => {
      const run = runs.get(id);
      return run ? snapshot(run) : { ...EMPTY };
    },
    start,
    stop,
    stopAll,
    killAllSync,
  };
}
