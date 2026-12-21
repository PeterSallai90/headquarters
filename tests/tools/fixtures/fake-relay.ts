// Fake relay for the #132 supervisor tests. Env: FAKE_RELAY_COUNT (file, one line per start),
// FAKE_RELAY_PID (file with its pid), FAKE_RELAY_FAIL_RUNS (first n runs exit 1; default: always),
// FAKE_RELAY_STDERR (a line written to stderr at start).
import fs from "node:fs";

const countFile = process.env.FAKE_RELAY_COUNT;
let n = 1;
if (countFile) {
  n = (fs.existsSync(countFile) ? fs.readFileSync(countFile, "utf8").split("\n").filter(Boolean).length : 0) + 1;
  fs.appendFileSync(countFile, `${n}\n`);
}
if (process.env.FAKE_RELAY_PID) fs.writeFileSync(process.env.FAKE_RELAY_PID, String(process.pid));
if (process.env.FAKE_RELAY_STDERR) process.stderr.write(`${process.env.FAKE_RELAY_STDERR}\n`);
if (n <= Number(process.env.FAKE_RELAY_FAIL_RUNS ?? "Infinity")) {
  process.exitCode = 1;
} else {
  console.log(JSON.stringify({ listening: "127.0.0.1:1" }));
  process.on("disconnect", () => process.exit(0));
  setInterval(() => {}, 1000);
}
