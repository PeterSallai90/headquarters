// CI version check (#98, #104). Usage: node tools/release/check-version.ts <dir> [--against-tags | --against-ref <ref>]
// Exit 0 = pass, exit 1 = fail with a message that names package.json.
// --against-tags (pull requests into main): the version must be higher than the highest vX.Y.Z tag.
// --against-ref <ref> (pull requests into develop): the version must be higher than package.json at <ref> (only that file is read).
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
const refAt = args.indexOf("--against-ref");
const ref = refAt >= 0 ? args[refAt + 1] : undefined;
const dir = args.find((a, i) => !a.startsWith("--") && (refAt < 0 || i !== refAt + 1)) ?? ".";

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
try {
  const parsed: unknown = JSON.parse(fs.readFileSync(path.join(dir, "package-lock.json"), "utf8"));
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    fail("package-lock.json is not valid: it must contain a JSON object.");
  const lock = parsed as {
    version?: unknown;
    packages?: { ""?: { version?: unknown } };
  };
  if (lock.version !== field || lock.packages?.[""]?.version !== field)
    fail(
      `package-lock.json must carry the same version as package.json (${field}) in both version fields. Run: npm version ${field} --allow-same-version --no-git-tag-version`,
    );
} catch (e) {
  if ((e as NodeJS.ErrnoException).code !== "ENOENT" && !(e instanceof SyntaxError)) throw e;
  if (e instanceof SyntaxError) fail("package-lock.json is not valid JSON.");
}
if (refAt >= 0) {
  if (ref === undefined || ref.startsWith("-") || ref === "")
    fail("--against-ref needs a branch name, for example origin/develop.");
  const g = spawnSync("git", ["-C", dir, "show", `${ref}:package.json`], { encoding: "utf8" });
  if (g.status !== 0)
    fail(
      `package.json of ${ref} could not be read (is ${ref} fetched, and does it have a package.json?). Fetch it and run the check again.`,
    );
  let base: unknown;
  try {
    base = (JSON.parse(g.stdout) as { version?: unknown } | null)?.version;
  } catch {
    fail(`package.json of ${ref} is not valid JSON.`);
  }
  if (!isValid(base)) fail(`package.json "version" of ${ref} is missing or invalid, so it cannot be compared.`);
  if (compare(r.version, base) <= 0)
    fail(
      `package.json version ${r.version} must be higher than ${base} on ${ref}. Raise PATCH (for example to the next free number); if ${ref} has moved, rebase onto it first.`,
    );
}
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
