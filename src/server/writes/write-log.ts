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
  /** create-issue: "create" or "resume" (only the missing steps). answer-decision: which step ran. */
  step?: "create" | "resume" | "answer" | "label";
  /** answer-decision only: how the comment and the label ended. */
  comment?: string | null;
  label?: string | null;
  /** create-issue start line: the board number, the Priority name and the planned Status ("backlog"), or null. */
  board?: number | null;
  priority?: string | null;
  status?: "backlog" | null;
  /** create-issue start line: the parent epic number, or null. Never its title. */
  parent?: number | null;
  /** create-issue end line: done, already, skipped, not-tried or failed:<code>. Never an id. */
  boardStep?: string;
  statusStep?: string;
  priorityStep?: string;
  parentStep?: string;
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
