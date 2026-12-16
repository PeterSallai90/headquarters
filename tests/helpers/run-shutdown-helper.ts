// #48 AC10: a stand-in for Headquarters' main process, started by tests/server/run-shutdown.test.ts.
// Usage: node run-shutdown-helper.ts <pidfile> <fake-command-mode> <graceMs>
// Contract the developer must provide: src/server/run/shutdown.ts exports
//   installShutdown({ runs, close, proc?, exit? }) which wires SIGINT, SIGTERM (graceful: stop all runs,
//   then close(), then exit(0)), SIGHUP (force-stop all runs at once, then exit) and the "exit" event
//   (runs.killAllSync()). A second SIGINT/SIGTERM while shutting down force-ends everything and exits.
// Prints "ready <rootPid> <grandchildPid-or-0>" on stdout once the run and its child exist.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createRunManager } from "../../src/server/run/manager.ts";
import { installShutdown } from "../../src/server/run/shutdown.ts";

const [pidfile, mode, graceMs] = process.argv.slice(2);
const FAKE = path.resolve(import.meta.dirname, "fake-command.ts");
let rootPid = 0;
const runs = createRunManager({
  graceMs: Number(graceMs),
  log: () => {},
  spawnFn: ((file: string, args: string[], options: never) => {
    const child = spawn(file, args, options);
    rootPid = child.pid ?? 0;
    return child;
  }) as never,
} as never);
installShutdown({ runs, close: async () => {} });
await runs.start("p", { command: [process.execPath, FAKE, mode, pidfile], cwd: path.dirname(pidfile), opens: "web" });
const wait = async () => {
  if (mode === "ignore-term") {
    // The command must have installed its SIGTERM handler before the test signals; "spawn" comes earlier than that.
    for (let i = 0; i < 400; i++) {
      if (runs.status("p").lines.some((l) => l.text === "ignoring-term")) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    return 0;
  }
  if (mode !== "tree") return 0;
  for (let i = 0; i < 400; i++) {
    const t = fs.existsSync(pidfile) ? fs.readFileSync(pidfile, "utf8") : "";
    if (t) return Number(t);
    await new Promise((r) => setTimeout(r, 25));
  }
  return 0;
};
const grandchild = await wait();
console.log(`ready ${rootPid} ${grandchild}`);
setInterval(() => {}, 1000);
