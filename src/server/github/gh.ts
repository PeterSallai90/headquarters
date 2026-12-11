import { execFile } from "node:child_process";

export type GhOutcome =
  | { kind: "done"; exitCode: number; stdout: string; stderr: string }
  | { kind: "missing" }
  | { kind: "timeout" }
  | { kind: "too-large" }
  | { kind: "spawn-failed" };
export interface GhLimits {
  timeoutMs?: number;
  maxBytes?: number;
}
export type GhRunner = (args: readonly string[], limits?: GhLimits) => Promise<GhOutcome>;

const MAX_TIMEOUT_MS = 30_000;
const DEFAULT_BYTES = 4 * 1024 * 1024;
const MAX_BYTES = 16 * 1024 * 1024;

function clamp(value: number | undefined, fallback: number, max: number): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return fallback;
  return Math.min(value, max);
}

/** The only place that starts a process: execFile, argument array, no shell. Never rejects. */
export function createGhRunner(opts: { command?: string; prefixArgs?: readonly string[] } = {}): GhRunner {
  const command = opts.command ?? "gh";
  const prefix = opts.prefixArgs ?? [];
  return (args, limits) =>
    new Promise<GhOutcome>((resolve) => {
      try {
        execFile(
          command,
          [...prefix, ...args],
          {
            shell: false,
            windowsHide: true,
            encoding: "utf8",
            timeout: clamp(limits?.timeoutMs, MAX_TIMEOUT_MS, MAX_TIMEOUT_MS),
            maxBuffer: clamp(limits?.maxBytes, DEFAULT_BYTES, MAX_BYTES),
            env: { ...process.env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", NO_COLOR: "1" },
          },
          (err, stdout, stderr) => {
            if (!err) return resolve({ kind: "done", exitCode: 0, stdout, stderr });
            const e = err as NodeJS.ErrnoException & { killed?: boolean };
            if (e.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return resolve({ kind: "too-large" });
            if (e.killed) return resolve({ kind: "timeout" });
            if (e.code === "ENOENT") return resolve({ kind: "missing" });
            if (typeof e.code === "number") return resolve({ kind: "done", exitCode: e.code, stdout, stderr });
            resolve({ kind: "spawn-failed" });
          },
        );
      } catch {
        resolve({ kind: "spawn-failed" });
      }
    });
}
