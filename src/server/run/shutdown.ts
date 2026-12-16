// #48, ADR 0012 rule 9: when Headquarters closes, every command it started is stopped with it.
// SIGINT and SIGTERM: stop politely, close the server, exit. SIGHUP (terminal closed): force at once; a SIGHUP during a shutdown is ignored.
// A second SIGINT or SIGTERM during the shutdown force-ends everything and exits. The exit event is the net.
import type { RunManager } from "./manager.ts";

export interface ShutdownDeps {
  runs: Pick<RunManager, "stopAll" | "killAllSync">;
  /** Closes the server and what belongs to it. */
  close: () => Promise<void>;
  proc?: Pick<NodeJS.Process, "on">;
  exit?: (code: number) => void;
}

export function installShutdown(deps: ShutdownDeps): void {
  const proc = deps.proc ?? process;
  const exit = deps.exit ?? ((code: number) => process.exit(code));
  let shuttingDown = false;

  const finish = (force: boolean) => {
    deps.runs
      .stopAll({ force })
      .catch(() => {})
      .then(() => deps.close())
      .catch(() => {})
      .finally(() => exit(0));
  };

  const graceful = () => {
    if (shuttingDown) {
      deps.runs.killAllSync();
      exit(1);
      return;
    }
    shuttingDown = true;
    finish(false);
  };

  proc.on("SIGINT", graceful);
  proc.on("SIGTERM", graceful);
  proc.on("SIGHUP", () => {
    if (shuttingDown) return;
    shuttingDown = true;
    finish(true);
  });
  proc.on("exit", () => deps.runs.killAllSync());
}
