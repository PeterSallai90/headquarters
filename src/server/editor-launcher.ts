// Starts the owner's editor with one file (#92, ADR 0010 rule 5). The fourth place that starts a process.
// The editor program is started directly: no shell, one argument element (the real file path), no waiting for the
// editor to close. The editor path was checked by checkEditorProgram before this is called.
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";

export type EditorLaunchOutcome = { kind: "started" } | { kind: "busy" } | { kind: "timeout" } | { kind: "failed" };

export interface EditorLauncher {
  supported: boolean;
  start(editorReal: string, fileReal: string): Promise<EditorLaunchOutcome>;
}

interface Child {
  once(event: "spawn", listener: () => void): unknown;
  once(event: "error", listener: (e: unknown) => void): unknown;
  unref(): void;
}
type SpawnFn = (command: string, args: string[], options: Record<string, unknown>) => Child;

export const EDITOR_TIMEOUT_MS = 10_000;
const DROPPED_ENV = /^(electron_|node_|npm_)/i;

/** The server's environment without names that could make an Electron editor run as Node. */
function cleanEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !DROPPED_ENV.test(k)) env[k] = v;
  }
  return env;
}

export function createEditorLauncher(
  opts: { platform?: NodeJS.Platform; spawnFn?: SpawnFn; timeoutMs?: number } = {},
): EditorLauncher {
  const supported = (opts.platform ?? process.platform) === "win32";
  const spawnFn: SpawnFn = opts.spawnFn ?? (spawn as unknown as SpawnFn);
  const timeoutMs = opts.timeoutMs ?? EDITOR_TIMEOUT_MS;
  let running = false;

  function start(editorReal: string, fileReal: string): Promise<EditorLaunchOutcome> {
    if (!supported) return Promise.resolve({ kind: "failed" });
    if (running) return Promise.resolve({ kind: "busy" });
    running = true;
    return new Promise<EditorLaunchOutcome>((resolve) => {
      let finished = false;
      let timer: NodeJS.Timeout | undefined;
      const done = (o: EditorLaunchOutcome) => {
        if (finished) return;
        finished = true;
        if (timer) clearTimeout(timer);
        running = false;
        resolve(o);
      };
      try {
        const child = spawnFn(editorReal, [fileReal], {
          shell: false,
          windowsVerbatimArguments: false,
          detached: true,
          stdio: "ignore",
          windowsHide: false,
          // Never a project folder: the editor inherits it.
          cwd: process.env.SystemRoot ?? process.env.SYSTEMROOT ?? tmpdir(),
          env: cleanEnv(),
        });
        child.once("spawn", () => {
          child.unref();
          done({ kind: "started" });
        });
        child.once("error", () => done({ kind: "failed" }));
        timer = setTimeout(() => done({ kind: "timeout" }), timeoutMs);
      } catch {
        done({ kind: "failed" });
      }
    });
  }

  return { supported, start };
}
