// #48, ADR 0012 rule 6: ending a started command together with everything it started.
// POSIX: the child leads its own process group, so one signal to the group reaches every member.
// Windows: taskkill ends the tree; it is started by absolute path with an argument array.
import { type ChildProcess, execFile, execFileSync, spawn } from "node:child_process";
import path from "node:path";

/** The only places of the run feature that touch node:child_process: starting a command and ending its tree. */
export type RunChild = ChildProcess;
export type SpawnFn = typeof spawn;
export const defaultSpawn: SpawnFn = spawn;

export interface TreeKiller {
  /** Ask politely where the system allows it (POSIX SIGTERM); on Windows the same as force. */
  stop(pid: number): Promise<void>;
  /** End the tree at once. */
  force(pid: number): Promise<void>;
  /** The same, without waiting; for the exit handler. */
  forceSync(pid: number): void;
}

export interface TreeKillerDeps {
  platform?: NodeJS.Platform;
  execFileFn?: typeof execFile;
  execFileSyncFn?: typeof execFileSync;
  killFn?: (pid: number, signal: NodeJS.Signals | number) => unknown;
  systemRoot?: string;
}

export function createTreeKiller(deps: TreeKillerDeps = {}): TreeKiller {
  const platform = deps.platform ?? process.platform;
  const execFileFn = deps.execFileFn ?? execFile;
  const execFileSyncFn = deps.execFileSyncFn ?? execFileSync;
  const killFn = deps.killFn ?? ((pid, signal) => process.kill(pid, signal));
  const root = deps.systemRoot ?? process.env.SystemRoot ?? "C:\\Windows";
  const taskkill = path.win32.join(root, "System32", "taskkill.exe");
  const taskkillArgs = (pid: number) => ["/PID", String(pid), "/T", "/F"];
  const win = platform === "win32";

  function signalGroup(pid: number, signal: NodeJS.Signals): void {
    try {
      killFn(-pid, signal);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e;
    }
  }

  function taskkillAsync(pid: number): Promise<void> {
    return new Promise((resolve) => {
      try {
        // Exit code 128 means the process is already gone; any other failure leaves the grace timer to try again.
        execFileFn(taskkill, taskkillArgs(pid), { windowsHide: true, timeout: 10_000 }, () => resolve());
      } catch {
        resolve();
      }
    });
  }

  const force = async (pid: number): Promise<void> => {
    if (win) return taskkillAsync(pid);
    signalGroup(pid, "SIGKILL");
  };

  return {
    async stop(pid) {
      if (win) return taskkillAsync(pid);
      signalGroup(pid, "SIGTERM");
    },
    force,
    forceSync(pid) {
      if (!win) return signalGroup(pid, "SIGKILL");
      try {
        execFileSyncFn(taskkill, taskkillArgs(pid), { windowsHide: true, timeout: 10_000, stdio: "ignore" });
      } catch {
        // taskkill failed or the tree is already gone: nothing more can be done while exiting.
      }
    },
  };
}
