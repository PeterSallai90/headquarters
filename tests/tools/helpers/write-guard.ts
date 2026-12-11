// Test helper: records every write to one guarded path made through node:fs (sync, callback and
// promise variants, streams, write-mode opens), so tests can prove they never touch a real file.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const norm = (p: string): string => (process.platform === "win32" ? p.toLowerCase() : p);

function asPath(x: unknown): string | undefined {
  try {
    if (typeof x === "string") return path.resolve(x);
    if (Buffer.isBuffer(x)) return path.resolve(x.toString("utf8"));
    if (x instanceof URL) return fileURLToPath(x);
  } catch {
    // not a usable path
  }
  return undefined;
}

type Fn = (...a: unknown[]) => unknown;
const TWO_PATHS = new Set(["rename", "copyFile", "cp", "link", "symlink"]);
const ONE_PATH = [
  "writeFile",
  "appendFile",
  "rm",
  "unlink",
  "truncate",
  "createWriteStream",
  "mkdir",
  "rmdir",
  "utimes",
];
const MARK = Symbol.for("hq.write-guard");

export function installWriteGuard(guarded: string, record: (op: string) => void): void {
  const target = norm(path.resolve(guarded));
  const hits = (x: unknown): boolean => {
    const p = asPath(x);
    return p !== undefined && norm(p) === target;
  };
  const wrap = (obj: Record<string, unknown>, name: string, args: (a: unknown[]) => unknown[], label: string): void => {
    const orig = obj[name];
    if (typeof orig !== "function") return;
    obj[name] = function (this: unknown, ...a: unknown[]): unknown {
      if (args(a).some(hits)) record(label);
      return (orig as Fn).apply(this, a);
    };
  };
  const fsObj = fs as unknown as Record<string, unknown>;
  const promisesObj = fs.promises as unknown as Record<string, unknown>;
  if ((fsObj as { [MARK]?: boolean })[MARK]) return;
  (fsObj as { [MARK]?: boolean })[MARK] = true;
  for (const base of [...ONE_PATH, ...TWO_PATHS]) {
    const pick = TWO_PATHS.has(base) ? (a: unknown[]) => a.slice(0, 2) : (a: unknown[]) => a.slice(0, 1);
    wrap(fsObj, base, pick, base); // callback variant
    wrap(fsObj, `${base}Sync`, pick, `${base}Sync`);
    wrap(promisesObj, base, pick, `promises.${base}`);
  }
  // opens: only write-capable flags count
  const writeFlag = (f: unknown): boolean =>
    typeof f === "string" ? /[wa+]/.test(f) : typeof f === "number" && f !== 0;
  for (const [obj, name, label] of [
    [fsObj, "open", "open"],
    [fsObj, "openSync", "openSync"],
    [promisesObj, "open", "promises.open"],
  ] as const) {
    const orig = obj[name];
    if (typeof orig !== "function") continue;
    obj[name] = function (this: unknown, ...a: unknown[]): unknown {
      if (hits(a[0]) && writeFlag(a[1])) record(label);
      return (orig as Fn).apply(this, a);
    };
  }
  syncBuiltinESMExports(); // named imports of node:fs and node:fs/promises see the wrapped functions
}
