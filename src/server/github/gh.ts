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
/** input: text written to the command's stdin as UTF-8 (ADR 0006). Without it stdin is closed at once. */
export type GhRunOptions = GhLimits & { input?: string };
export type GhRunner = (args: readonly string[], opts?: GhRunOptions) => Promise<GhOutcome>;

const MAX_TIMEOUT_MS = 30_000;
const DEFAULT_BYTES = 4 * 1024 * 1024;
const MAX_BYTES = 16 * 1024 * 1024;

function clamp(value: number | undefined, fallback: number, max: number): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return fallback;
  return Math.min(value, max);
}

/** One of the three places that start a process (the others are ../folder-dialog.ts and ../open-launcher.ts): execFile, argument array, no shell. Never rejects. */
export function createGhRunner(opts: { command?: string; prefixArgs?: readonly string[] } = {}): GhRunner {
  const command = opts.command ?? "gh";
  const prefix = opts.prefixArgs ?? [];
  return (args, opts) =>
    new Promise<GhOutcome>((resolve) => {
      try {
        const child = execFile(
          command,
          [...prefix, ...args],
          {
            shell: false,
            windowsHide: true,
            encoding: "utf8",
            timeout: clamp(opts?.timeoutMs, MAX_TIMEOUT_MS, MAX_TIMEOUT_MS),
            maxBuffer: clamp(opts?.maxBytes, DEFAULT_BYTES, MAX_BYTES),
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
        // A child that exits early closes the pipe (EPIPE); the runner must still never reject.
        child.stdin?.on("error", () => {});
        child.stdin?.end(opts?.input, "utf8");
      } catch {
        resolve({ kind: "spawn-failed" });
      }
    });
}
