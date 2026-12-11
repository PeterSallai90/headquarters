// Local, gitignored log of every GitHub write attempt (ADR 0006 rule 6): one JSON object per line.
// Callers decide what goes in; this file never holds a body text, a token or a path.
import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";

export interface WriteLogEntry {
  time: string;
  project: string;
  repo: string;
  action: "create-issue" | "answer-decision";
  confirmationId: string;
  phase: "start" | "end";
  title?: string;
  /** null on the start line. */
  result: string | null;
  issue: number | null;
  /** answer-decision only: which step ran, and how the comment and the label ended. */
  step?: "answer" | "label";
  comment?: string | null;
  label?: string | null;
}
export interface WriteLog {
  /** Never throws; false when the line could not be written. */
  append(entry: WriteLogEntry): Promise<boolean>;
}

export function createWriteLog(file: string): WriteLog {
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
