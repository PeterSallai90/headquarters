// Stand-in for the PowerShell folder dialog in runner tests (run with node). Modes by first argument:
// ok <base64> | cancel | error | garbage | two-lines | exit <code> | sleep | big
const [mode, arg] = process.argv.slice(2);
if (mode === "ok") process.stdout.write(`HQ-DIALOG OK ${arg}\n`);
else if (mode === "cancel") process.stdout.write("HQ-DIALOG CANCEL\n");
else if (mode === "error") {
  process.stdout.write("HQ-DIALOG ERROR\n");
  process.exitCode = 1;
} else if (mode === "garbage") process.stdout.write("hello world\n");
else if (mode === "two-lines") process.stdout.write("HQ-DIALOG CANCEL\nHQ-DIALOG CANCEL\n");
else if (mode === "exit") {
  process.stderr.write("SENTINEL-stderr-text");
  process.exitCode = Number(arg);
} else if (mode === "sleep") setTimeout(() => {}, 60_000);
else if (mode === "big") process.stdout.write("x".repeat(200 * 1024));
