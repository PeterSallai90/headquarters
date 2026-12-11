// Stand-in for the gh executable in runner tests (run with node). Modes by first argument:
// echo | sleep | big | exit <code> | stdin (echoes stdin unchanged)
const [mode, arg] = process.argv.slice(2);
if (mode === "echo") {
  process.stdout.write(JSON.stringify(process.argv.slice(3)));
} else if (mode === "sleep") {
  setTimeout(() => {}, 60_000);
} else if (mode === "big") {
  process.stdout.write("x".repeat(5 * 1024 * 1024));
} else if (mode === "exit") {
  process.stderr.write("SENTINEL-stderr-text");
  process.exitCode = Number(arg);
}
if (mode === "stdin") {
  const chunks: Buffer[] = [];
  process.stdin.on("data", (d) => chunks.push(Buffer.from(d)));
  process.stdin.on("end", () => process.stdout.write(Buffer.concat(chunks)));
}
