// #119: the process a fake launcher reports as the session. It ends itself when <control>/quit-all or
// <control>/quit-<pid> appears, when the control folder is gone, or after 3 minutes, so no test ever has to
// end a process by a bare id. "parent" also starts one child of its own. "listener" runs the given `relay
// listen` as its child (#154): a listener inside the session's process tree.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const [control, kind, ...command] = process.argv.slice(2);
if (kind === "listener") {
  const child = spawn(process.execPath, command, { stdio: "ignore", windowsHide: true });
  fs.writeFileSync(path.join(control, `child-${process.pid}.txt`), String(child.pid));
}
if (kind === "parent") {
  const child = spawn(process.execPath, [import.meta.filename, control, "idle"], {
    stdio: "ignore",
    windowsHide: true,
  });
  fs.writeFileSync(path.join(control, `child-${process.pid}.txt`), String(child.pid));
}
const t0 = Date.now();
setInterval(() => {
  const quit = [path.join(control, "quit-all"), path.join(control, `quit-${process.pid}`)];
  if (Date.now() - t0 > 180_000 || !fs.existsSync(control) || quit.some((f) => fs.existsSync(f))) process.exit(0);
}, 100);
