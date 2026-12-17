import fs from "node:fs";
import path from "node:path";
import { checkVersionField } from "../shared/version.ts";

/** The version in the package.json of a folder, or "unknown"; never throws. */
export function readVersion(dir: string): string {
  try {
    const r = checkVersionField(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
    return r.ok ? r.version : "unknown";
  } catch {
    return "unknown";
  }
}
