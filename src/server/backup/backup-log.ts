// Local, gitignored log of every backup run (#63): one JSON object per line, in the style of
// writes/write-log.ts. A line never holds file names, paths or contents.
import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";

export interface BackupLogEntry {
  time: string;
  /** Who made the line: the owner's manual run or the scheduler (ADR 0007 rule 23). */
  kind: "manual" | "auto";
  action: "backup" | "prune";
  project: string;
  backupId: string | null;
  /** done, done-with-skips, nothing, cancelled, failed:<code>, removed, deferred, refused:auto-active, prune-failed */
  result: string;
  files: number | null;
  bytes: number | null;
  skipped: number | null;
}
export interface BackupLog {
  /** Never throws; false when the line could not be written. */
  append(entry: BackupLogEntry): Promise<boolean>;
}

export function createBackupLog(file: string): BackupLog {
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
