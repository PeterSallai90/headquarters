// #119: stands in for the owner's launcher. Arguments: <control folder> [more fixed arguments...] <base64>.
// It records how it was called in <control>/calls and behaves as <control>/mode.json says. It never opens a
// window; the "session" it starts is fixtures/fake-session.ts, which ends itself when the test says so.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const control = process.argv[2];
const mode = JSON.parse(fs.readFileSync(path.join(control, "mode.json"), "utf8")) as {
  mode: string;
  delayMs?: number;
  pid?: number;
};
const names = ["HQ_CHANNEL_TRUST_FROM", "NODE_OPTIONS", "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "HQ_CHANNEL_STORE"];
const env = Object.fromEntries(
  Object.entries(process.env).filter(([k]) => names.includes(k) || k.startsWith("HQ_RELAY_")),
);
const calls = path.join(control, "calls");
fs.mkdirSync(calls, { recursive: true });
const call = path.join(calls, `${Date.now()}-${process.pid}.json`);
fs.writeFileSync(`${call}.tmp`, JSON.stringify({ argv: process.argv.slice(3), pid: process.pid, env }));
fs.renameSync(`${call}.tmp`, call);

const session = path.join(import.meta.dirname, "fake-session.ts");
function startSession(withChild: boolean, args = [withChild ? "parent" : "idle"]): number {
  const child = spawn(process.execPath, [session, control, ...args], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.unref();
  fs.appendFileSync(path.join(control, "pids.txt"), `${child.pid}\n`);
  return child.pid as number;
}
const answer = (pid: number): void => {
  process.stdout.write(`{"pid":${pid}}\n`);
};

await new Promise((r) => setTimeout(r, mode.delayMs ?? 0));

switch (mode.mode) {
  case "ok":
    answer(startSession(false));
    break;
  case "ok-child":
    answer(startSession(true));
    break;
  case "ok-listener": {
    // the session runs the listen command of its start message inside its own process tree (#154)
    const data = JSON.parse(Buffer.from(process.argv.at(-1) as string, "base64").toString("utf8"));
    const line = (data.startMessage as string).split("\n").find((x) => x.startsWith('node "')) as string;
    const words = [...line.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]).slice(1);
    words[words.indexOf("--timeout") + 1] = "90";
    answer(startSession(false, ["listener", ...words]));
    break;
  }
  case "noisy": // other output before, a byte order mark, CRLF, empty lines after, text on stderr
    process.stderr.write('{"pid":1}\n');
    process.stdout.write(`opening a window\r\n${"x".repeat(10_000)}\r\n`);
    process.stdout.write(`\uFEFF{"pid":${startSession(false)}}\r\n\r\n`);
    break;
  case "exit1":
    process.stdout.write(`{"pid":${process.pid}}\n`);
    process.exitCode = 1;
    break;
  case "no-pid":
    process.stdout.write("done\n");
    break;
  case "silent":
    break;
  case "bad-pid":
    process.stdout.write('{"pid":"12"}\n');
    break;
  case "pid-not-last":
    answer(startSession(false));
    process.stdout.write("done\n");
    break;
  case "given-pid":
    answer(mode.pid as number);
    break;
  case "hang":
  case "hang-child": {
    if (mode.mode === "hang-child") {
      const child = spawn(process.execPath, [session, control, "idle"], { stdio: "ignore", windowsHide: true });
      fs.writeFileSync(path.join(control, "hang-child.txt"), String(child.pid));
    }
    const t0 = Date.now();
    setInterval(() => {
      if (Date.now() - t0 > 90_000 || fs.existsSync(path.join(control, "quit-all"))) process.exit(1);
    }, 100);
    break;
  }
  default:
    process.exitCode = 9;
}
