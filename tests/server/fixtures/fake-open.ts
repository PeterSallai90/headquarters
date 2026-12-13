// Stand-in for the PowerShell open script in launcher tests (run with node). Arguments: <mode> <recordFile>.
// It records its own argv and the decoded standard input (one base64 line) as a JSON line in <recordFile>.
// Modes: ok | no-app | missing | cancelled | error | garbage | sleep | slow
import fs from "node:fs";

const [mode, record] = process.argv.slice(2);
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => {
  input += d;
});
process.stdin.on("end", () => {
  const line = input.split("\n")[0] ?? "";
  const entry = {
    argv: process.argv.slice(2),
    stdinPath: Buffer.from(line, "base64").toString("utf8"),
    cwd: process.cwd(),
  };
  if (record) fs.appendFileSync(record, `${JSON.stringify(entry)}\n`);
  const say = (s: string, code = 0) => {
    process.stdout.write(`${s}\n`);
    process.exitCode = code;
  };
  if (mode === "ok") say("HQ-OPEN OK");
  else if (mode === "no-app") say("HQ-OPEN WIN32 1155", 1);
  else if (mode === "missing") say("HQ-OPEN WIN32 2", 1);
  else if (mode === "cancelled") say("HQ-OPEN WIN32 1223", 1);
  else if (mode === "error") say("HQ-OPEN ERROR", 1);
  else if (mode === "garbage") say("hello");
  else if (mode === "sleep") setTimeout(() => {}, 60_000);
  else if (mode === "slow") setTimeout(() => say("HQ-OPEN OK"), 400);
});
