// CI version check (#98). Usage: node tools/release/check-version.ts <dir> [--against-tags]
// Exit 0 = pass, exit 1 = fail with a message that names package.json.
// --against-tags (pull requests into main): the version must be higher than the highest vX.Y.Z tag.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

// tools/ imports only node: modules, so these small rules repeat src/shared/version.ts (same tests cover both).
const VERSION = /^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$/;
const TAG = /^v((?:0|[1-9][0-9]{0,8})\.(?:0|[1-9][0-9]{0,8})\.(?:0|[1-9][0-9]{0,8}))$/;
const isValid = (v: unknown): v is string => typeof v === "string" && v.length <= 32 && VERSION.test(v);
const compare = (a: string, b: string): number => {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  return (pa[0] ?? 0) - (pb[0] ?? 0) || (pa[1] ?? 0) - (pb[1] ?? 0) || (pa[2] ?? 0) - (pb[2] ?? 0);
};

const args = process.argv.slice(2);
const against = args.includes("--against-tags");
const dir = args.find((a) => !a.startsWith("--")) ?? ".";

function fail(message: string): never {
  console.error(`Version check failed: ${message}`);
  process.exit(1);
}

let text: string;
try {
  text = fs.readFileSync(path.join(dir, "package.json"), "utf8");
} catch {
  fail("package.json could not be read.");
}
let data: unknown;
try {
  data = JSON.parse(text);
} catch {
  fail("package.json is not valid JSON.");
}
const field =
  typeof data === "object" && data !== null && !Array.isArray(data)
    ? (data as { version?: unknown }).version
    : undefined;
if (!isValid(field))
  fail('package.json "version" is missing or not of the form 1.2.3 (MAJOR.MINOR.PATCH, no leading zeros, no suffix).');
const r = { version: field };
if (against) {
  const g = spawnSync("git", ["-C", dir, "tag", "--list"], { encoding: "utf8" });
  if (g.status !== 0) fail("package.json could not be compared: the tags could not be listed.");
  let top: string | null = null;
  for (const t of g.stdout.split("\n")) {
    const v = TAG.exec(t.trim())?.[1];
    if (v !== undefined && (top === null || compare(v, top) > 0)) top = v;
  }
  if (top !== null && compare(r.version, top) <= 0)
    fail(`package.json version ${r.version} must be higher than the latest release v${top}. Raise it.`);
}
console.log(`Version ${r.version} is fine.`);
