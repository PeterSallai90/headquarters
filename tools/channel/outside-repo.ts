// Keeps private files of the channel (keys #112, machine file #120, starter settings #119) out of the repository.
// node: modules only (D9).
import fs from "node:fs";
import path from "node:path";

const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..");

// Refuses a file that would live inside the repository (it would risk being committed).
export function refuseInsideRepo(
  file: string,
  what: "keys file" | "machine file" | "starter settings file" | "app folder" | "app work folder",
): void {
  let dir = path.dirname(path.resolve(file));
  const rest: string[] = [];
  for (;;) {
    try {
      dir = fs.realpathSync(dir);
      break;
    } catch {
      const up = path.dirname(dir);
      if (up === dir) break;
      rest.unshift(path.basename(dir));
      dir = up;
    }
  }
  const full = path.join(dir, ...rest, path.basename(file));
  const rel = path.relative(fs.realpathSync(REPO_ROOT), full);
  if (rel !== "" && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
    throw new Error(`the ${what} must be outside the repository`);
}
