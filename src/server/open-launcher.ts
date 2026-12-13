// Opens one real path in the PC's default app (#46, ADR 0009). The third place that starts a process (with
// github/gh.ts and folder-dialog.ts): one fixed PowerShell script, a fixed argument array; the path goes in on
// standard input as one base64 line, never on the command line.
import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { POWERSHELL_PATH } from "./folder-dialog.ts";

export type LaunchOutcome =
  | { kind: "opened" }
  | { kind: "busy" }
  | { kind: "missing" }
  | { kind: "no-app" }
  | { kind: "cancelled" }
  | { kind: "timeout" }
  | { kind: "failed" };

export interface Launcher {
  supported: boolean;
  open(absolutePath: string): Promise<LaunchOutcome>;
}

export const OPEN_TIMEOUT_MS = 15_000;
const MAX_STDOUT_BYTES = 4096;

// Default verb (what a double click does), no error window, Windows zone checks stay on.
export const OPEN_SCRIPT = `$ErrorActionPreference = 'Stop'
try {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line -or $line -notmatch '^[A-Za-z0-9+/]{1,40000}={0,2}$') { 'HQ-OPEN ERROR'; exit 1 }
  $p = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($line))
  if (-not [IO.Path]::IsPathRooted($p)) { 'HQ-OPEN ERROR'; exit 1 }
  $si = New-Object Diagnostics.ProcessStartInfo
  $si.FileName = $p
  $si.UseShellExecute = $true
  $si.ErrorDialog = $false
  $null = [Diagnostics.Process]::Start($si)
  'HQ-OPEN OK'
} catch {
  $e = $_.Exception
  while ($e -and -not ($e -is [ComponentModel.Win32Exception])) { $e = $e.InnerException }
  if ($e) { 'HQ-OPEN WIN32 ' + $e.NativeErrorCode } else { 'HQ-OPEN ERROR' }
  exit 1
}
`.replace(/\r?\n/g, "\r\n");

export const OPEN_ARGS: readonly string[] = Object.freeze([
  "-NoLogo",
  "-NoProfile",
  "-NonInteractive",
  "-Sta",
  "-EncodedCommand",
  Buffer.from(OPEN_SCRIPT, "utf16le").toString("base64"),
]);

/** Reads the one marker line the script writes. Anything unexpected is failed. */
export function parseOpenOutput(stdout: string, exitCode: number): LaunchOutcome {
  const lines = stdout
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.startsWith("HQ-OPEN"));
  if (lines.length !== 1) return { kind: "failed" };
  const line = lines[0] as string;
  if (line === "HQ-OPEN OK") return exitCode === 0 ? { kind: "opened" } : { kind: "failed" };
  const m = /^HQ-OPEN WIN32 ([0-9]{1,5})$/.exec(line);
  if (!m) return { kind: "failed" };
  const n = Number(m[1]);
  if (n === 1155) return { kind: "no-app" };
  if (n === 2 || n === 3) return { kind: "missing" };
  if (n === 1223) return { kind: "cancelled" };
  return { kind: "failed" };
}

export function createLauncher(
  opts: { platform?: NodeJS.Platform; command?: string; args?: readonly string[]; timeoutMs?: number } = {},
): Launcher {
  const supported = (opts.platform ?? process.platform) === "win32";
  const command = opts.command ?? POWERSHELL_PATH;
  const args = opts.args ?? OPEN_ARGS;
  const timeoutMs = opts.timeoutMs ?? OPEN_TIMEOUT_MS;
  let running = false;

  function open(absolutePath: string): Promise<LaunchOutcome> {
    if (!supported) return Promise.resolve({ kind: "failed" });
    if (running) return Promise.resolve({ kind: "busy" });
    running = true;
    return new Promise<LaunchOutcome>((resolve) => {
      const done = (o: LaunchOutcome) => {
        running = false;
        resolve(o);
      };
      try {
        const child = execFile(
          command,
          [...args],
          {
            shell: false,
            windowsHide: true,
            // Never a project folder: the viewer inherits it.
            cwd: process.platform === "win32" ? (process.env.SystemRoot ?? "C:\\Windows") : tmpdir(),
            timeout: timeoutMs,
            maxBuffer: MAX_STDOUT_BYTES,
            encoding: "utf8",
          },
          (err, stdout) => {
            if (!err) return done(parseOpenOutput(stdout, 0));
            const e = err as NodeJS.ErrnoException & { killed?: boolean; code?: number | string };
            if (e.killed) return done({ kind: "timeout" });
            // A non-zero exit still carries the marker line (WIN32 codes).
            if (typeof e.code === "number") return done(parseOpenOutput(String(stdout ?? ""), e.code));
            done({ kind: "failed" });
          },
        );
        child.stdin?.on("error", () => {});
        child.stdin?.end(`${Buffer.from(absolutePath, "utf8").toString("base64")}\n`);
      } catch {
        done({ kind: "failed" });
      }
    });
  }

  return { supported, open };
}
