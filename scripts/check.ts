// Runs every check part one after another, never stops after a failure, prints failures first.
// Usage: npm run check [part ...]   (default: lint typecheck test:node test:ui)
import { spawnSync } from "node:child_process";

const DEFAULT_PARTS = ["lint", "typecheck", "test:node", "test:ui"];
const npmCli = process.env.npm_execpath;

if (!npmCli) {
  console.error("Run it with npm: npm run check");
  process.exit(1);
}

const parts = process.argv.length > 2 ? process.argv.slice(2) : DEFAULT_PARTS;
const results = parts.map((part) => {
  const r = spawnSync(process.execPath, [npmCli, "run", "--silent", part], {
    stdio: "pipe",
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return { part, ok: r.status === 0, output: `${r.stdout ?? ""}${r.stderr ?? ""}${r.error ? String(r.error) : ""}` };
});

for (const r of results.filter((x) => !x.ok)) {
  console.log(`--- FAIL ${r.part} ---`);
  console.log(r.output.trimEnd());
}
for (const r of results) console.log(`${r.ok ? "ok  " : "FAIL"} ${r.part}`);
// Set exitCode instead of calling process.exit: on Linux a piped stdout may still hold unwritten output.
process.exitCode = results.every((r) => r.ok) ? 0 : 1;
