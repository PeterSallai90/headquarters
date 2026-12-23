// Which process is it, and ending it with its children (#119, ADR 0018 rules 6 and 11). A process is known by
// its id together with the start time the operating system reports, because ids are reused. Windows: four
// kernel32 calls through node:ffi, the only use of it in tools/. Linux (for the tests): /proc. Elsewhere, or
// when it cannot be read, openProcess gives null. node: modules only (D9).
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export interface ProcessRef {
  start: string; // opaque: equal only for the same process
  startedAtMs: number; // wall clock
  running(): boolean;
  close(): void;
}

const QUERY_AND_SYNCHRONIZE = 0x101000; // PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE
const WAIT_TIMEOUT = 258; // still running
const FILETIME_UNIX_MS = 11_644_473_600_000n; // 1601-01-01 to 1970-01-01

function loadKernel32() {
  // loaded on first use: the module is experimental and says so once
  return process.getBuiltinModule("node:ffi").dlopen("kernel32.dll", {
    OpenProcess: { arguments: ["u32", "i32", "u32"], return: "pointer" },
    GetProcessTimes: { arguments: ["pointer", "pointer", "pointer", "pointer", "pointer"], return: "i32" },
    WaitForSingleObject: { arguments: ["pointer", "u32"], return: "u32" },
    CloseHandle: { arguments: ["pointer"], return: "i32" },
  }).functions;
}
let kernel32: ReturnType<typeof loadKernel32> | undefined;

// A handle keeps the process id from being reused until close().
function openWindows(pid: number): ProcessRef | null {
  kernel32 ??= loadKernel32();
  const k = kernel32;
  const handle = k.OpenProcess(QUERY_AND_SYNCHRONIZE, 0, pid);
  if (!handle) return null;
  const times = [Buffer.alloc(8), Buffer.alloc(8), Buffer.alloc(8), Buffer.alloc(8)] as const;
  if (!k.GetProcessTimes(handle, ...times) || k.WaitForSingleObject(handle, 0) !== WAIT_TIMEOUT) {
    k.CloseHandle(handle);
    return null;
  }
  const created = times[0].readBigUInt64LE(); // 100 ns since 1601
  let open = true;
  return {
    start: String(created),
    startedAtMs: Number(created / 10_000n - FILETIME_UNIX_MS),
    running: () => open && k.WaitForSingleObject(handle, 0) === WAIT_TIMEOUT,
    close: () => {
      if (open) k.CloseHandle(handle);
      open = false;
    },
  };
}

// The start time in clock ticks since boot (field 22 of stat), or null when the process is not running.
function linuxTicks(pid: number): string | null {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" "); // from field 3, the state
    return fields[0] === "Z" || fields[0] === "X" ? null : (fields[19] ?? null);
  } catch {
    return null;
  }
}

function openLinux(pid: number): ProcessRef | null {
  const ticks = linuxTicks(pid);
  if (ticks === null) return null;
  const boot = fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
  const uptime = Number(fs.readFileSync("/proc/uptime", "utf8").split(" ")[0]);
  let open = true;
  return {
    start: `${boot}:${ticks}`,
    startedAtMs: Date.now() - uptime * 1000 + Number(ticks) * 10, // 100 ticks per second
    running: () => open && linuxTicks(pid) === ticks,
    close: () => {
      open = false;
    },
  };
}

// Above 1: on Linux the group of 1 would be every process.
const isPid = (pid: number): boolean => Number.isInteger(pid) && pid > 1 && pid <= 0xffff_ffff;

/** null: no such running process, or it cannot be read. */
export function openProcess(pid: number): ProcessRef | null {
  if (!isPid(pid)) return null;
  try {
    if (process.platform === "win32") return openWindows(pid);
    return process.platform === "linux" ? openLinux(pid) : null;
  } catch {
    return null;
  }
}

/** Ends the process and its children (on Linux: its process group). Never throws. */
export async function endTree(pid: number): Promise<void> {
  if (!isPid(pid)) return;
  if (process.platform !== "win32") {
    for (const target of [-pid, pid]) {
      try {
        process.kill(target, "SIGKILL");
        return;
      } catch {
        // no group of its own, or already gone
      }
    }
    return;
  }
  const taskkill = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");
  await new Promise<void>((resolve) => {
    const child = spawn(taskkill, ["/PID", String(pid), "/T", "/F"], {
      shell: false,
      windowsHide: true,
      stdio: "ignore",
    });
    child.once("error", () => resolve());
    child.once("close", () => resolve());
  });
}
