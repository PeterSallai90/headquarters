// CPU load generator for the load proof of #130. Starts (logical processors minus 2) busy processes, at
// least 1, at normal priority; CPU only. They end when the given command ends, when this process is
// interrupted or killed, and after 30 minutes at the latest.
// Usage: node scripts/load.ts [--workers N] [--max-seconds N] [-- command args...]
// --workers and --max-seconds can only lower the limits. Without a command the load runs until Ctrl+C or
// the time limit. Exit code: the command's own; 3 when the time limit ended the load before the command did;
// 130 when interrupted.
import { type ChildProcess, spawn } from "node:child_process";
import os from "node:os";

export const MAX_SECONDS = 30 * 60;
export const workerCount = (processors: number): number => Math.max(1, processors - 2);

const SLICE_MS = 50;

/** A busy child. It checks between slices that its parent still lives, so a killed parent leaves nothing. */
function burn(seconds: number): void {
  const end = performance.now() + seconds * 1000;
  const parent = process.ppid;
  process.on("disconnect", () => process.exit(0));
  const slice = () => {
    const stop = performance.now() + SLICE_MS;
    while (performance.now() < stop);
    if (performance.now() >= end || !process.connected) process.exit(0);
    try {
      process.kill(parent, 0);
    } catch {
      process.exit(0);
    }
    setImmediate(slice);
  };
  slice();
}

export interface LoadPlan {
  workers: number;
  seconds: number;
  command: string[];
}

/** What the arguments ask for, held to the limits; null for arguments that are not understood. */
export function loadPlan(args: string[], processors: number): LoadPlan | null {
  const split = args.indexOf("--");
  const own = split < 0 ? args : args.slice(0, split);
  const command = split < 0 ? [] : args.slice(split + 1);
  const limit = workerCount(processors);
  let workers = limit;
  let seconds = MAX_SECONDS;
  for (let i = 0; i < own.length; i += 2) {
    const value = Number(own[i + 1]);
    if (own[i] === "--workers" && Number.isInteger(value) && value >= 1) workers = Math.min(value, limit);
    else if (own[i] === "--max-seconds" && value > 0) seconds = Math.min(value, MAX_SECONDS);
    else return null;
  }
  return { workers, seconds, command };
}

function fail(message: string): never {
  console.error(message);
  process.exit(2);
}

function main(args: string[]): void {
  const plan = loadPlan(args, os.availableParallelism());
  if (!plan) fail("Usage: node scripts/load.ts [--workers N] [--max-seconds N] [-- command args...]");
  const { workers, seconds, command } = plan;

  const busy: ChildProcess[] = [];
  const stopLoad = () => {
    for (const child of busy) child.kill("SIGKILL");
  };
  process.on("exit", stopLoad);
  for (let i = 0; i < workers; i++) {
    busy.push(
      spawn(process.execPath, [import.meta.filename, "--burn", String(seconds)], {
        stdio: ["ignore", "ignore", "ignore", "ipc"],
        windowsHide: true,
      }),
    );
  }
  console.log(`load: ${workers} busy processes, at most ${seconds} s, pids ${busy.map((c) => c.pid).join(" ")}`);

  let running: ChildProcess | undefined;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    stopLoad();
    console.log("load: time limit reached, load stopped");
    if (!running) process.exit(0);
  }, seconds * 1000);
  for (const signal of ["SIGINT", "SIGTERM", "SIGBREAK", "SIGHUP"] as const) {
    process.on(signal, () => {
      running?.kill(signal);
      process.exit(130);
    });
  }

  const [file, ...rest] = command;
  if (file === undefined) return;
  running = spawn(file === "node" ? process.execPath : file, rest, { stdio: "inherit" });
  running.on("error", () => fail("load: the command could not be started"));
  running.on("close", (code) => {
    clearTimeout(timer);
    stopLoad();
    process.exitCode = timedOut ? 3 : (code ?? 1);
  });
}

if (import.meta.main) {
  if (process.argv[2] === "--burn") burn(Number(process.argv[3]) || 1);
  else main(process.argv.slice(2));
}
