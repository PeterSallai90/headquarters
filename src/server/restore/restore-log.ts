// Local, gitignored log of every restore (#67): one JSON object per line, in the style of
// backup/backup-log.ts. Lines hold relative paths from the manifest, never file contents or absolute paths.
import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";

export type RestoreLogEntry = Record<string, unknown>;
export interface RestoreLog {
  /** Never throws; false when the line could not be written. */
  append(entry: RestoreLogEntry): Promise<boolean>;
}

export function createRestoreLog(file: string): RestoreLog {
  return {
    async append(entry) {
      try {
        await mkdir(dirname(file), { recursive: true });
        await appendFile(file, `${JSON.stringify(entry)}\n`, "utf8");
        return true;
      } catch {
        return false;
      }
    },
  };
}
