// Relay supervisor (#132): started by the logon task (see autostart.ts). Runs relay-server.ts as a
// child, restarts it with a growing delay, writes a small log and stops when relay-supervisor.stop
// appears in the channel folder. node: modules only (D9). Never reads the keys file, never logs
// setting values, keys or message text. Run by hand: node tools/channel/relay-supervisor.ts
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { Readable } from "node:stream";

export const STOP_FILE = "relay-supervisor.stop";
export const PID_FILE = "relay-supervisor.pid";
export const SETTINGS_FILE = "autostart.json";
export const LOG_NAME = "relay.log";
/** The only settings autostart.json may carry (names only are logged). */
export const SETTING_NAMES = [
  "HQ_RELAY_HOST",
  "HQ_RELAY_PORT",
  "HQ_RELAY_KEYS",
  "HQ_RELAY_MACHINE",
  "HQ_RELAY_LOCKOUT_SECONDS",
  "HQ_CHANNEL_STORE",
  "HQ_RELAY_STARTER",
  "HQ_RELAY_APP",
] as const;

const LOG_CAP = 1 << 20; // 1 MiB; with one old file the total stays below 2 MiB
const DELAYS = [1000, 2000, 4000, 8000, 16000, 30000];
const MAX_EXITS = 5;
const WINDOW_MS = 60_000;

export interface Log {
  write(text: string): void;
}

/** Log file with one old file: before a write would pass the cap, relay.log becomes relay.log.1. */
export function createLog(file: string, maxBytes: number): Log {
  return {
    write(text: string): void {
      try {
        const line = `${new Date().toISOString()} ${text}\n`;
        const size = fs.existsSync(file) ? fs.statSync(file).size : 0;
        if (size > 0 && size + Buffer.byteLength(line) > maxBytes) {
          fs.rmSync(`${file}.1`, { force: true });
          fs.renameSync(file, `${file}.1`);
        }
        fs.appendFileSync(file, line);
      } catch {
        // logging is best effort
      }
    },
  };
}

/** "relay": answers 401 without keys; "other": another HTTP answer; "none": refused or no answer. */
export function probe(host: string, port: number, timeoutMs = 2000): Promise<"relay" | "other" | "none"> {
  return new Promise((resolve) => {
    const req = http.request({ host, port, method: "GET", path: "/messages", timeout: timeoutMs }, (res) => {
      res.resume();
      resolve(res.statusCode === 401 ? "relay" : "other");
    });
    req.on("timeout", () => {
      req.destroy();
      resolve("none");
    });
    req.on("error", () => resolve("none"));
    req.end();
  });
}

export interface SuperviseOptions {
  relayScript: string;
  channelDir: string;
  env?: NodeJS.ProcessEnv;
  log: Log;
  sleep?: (ms: number) => Promise<void>; // used only for restart delays
  now?: () => number;
  stopPollMs?: number;
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: matching control characters is the point
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;
const clean = (s: string): string => s.replace(CONTROL, "").slice(0, 300);

function forward(stream: Readable | null, log: Log): void {
  let rest = "";
  if (!stream) return;
  stream.setEncoding("utf8");
  stream.on("data", (chunk: string) => {
    rest += chunk;
    const parts = rest.split("\n");
    rest = parts.pop() ?? "";
    for (const p of parts) if (clean(p) !== "") log.write(`relay: ${clean(p)}`);
  });
  stream.on("end", () => {
    if (clean(rest) !== "") log.write(`relay: ${clean(rest)}`);
    rest = "";
  });
}

export async function supervise(opts: SuperviseOptions): Promise<number> {
  const { relayScript, channelDir, log } = opts;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = opts.now ?? Date.now;
  const stopFile = path.join(channelDir, STOP_FILE);
  const pidFile = path.join(channelDir, PID_FILE);

  fs.rmSync(stopFile, { force: true }); // a stale request from an uninstall that found nobody running
  fs.writeFileSync(pidFile, JSON.stringify({ pid: process.pid }));

  let stopped = false;
  let wake: () => void = () => {};
  const stopSignal = new Promise<void>((r) => {
    wake = r;
  });
  const poll = setInterval(() => {
    if (!stopped && fs.existsSync(stopFile)) {
      stopped = true;
      wake();
    }
  }, opts.stopPollMs ?? 1000);

  const exits: number[] = [];
  let delayIndex = 0;
  let code = 0;
  try {
    while (!stopped) {
      const started = now();
      const child = spawn(process.execPath, [relayScript], {
        stdio: ["ignore", "pipe", "pipe", "ipc"],
        env: opts.env ?? process.env,
        windowsHide: true,
      });
      log.write(`relay start pid=${child.pid ?? "?"}`);
      forward(child.stdout, log);
      forward(child.stderr, log);
      const closed = new Promise<number | null>((r) => {
        child.once("error", () => r(null));
        child.once("close", (c) => r(c));
      });
      const first = await Promise.race([closed.then((c) => ({ c })), stopSignal.then(() => null)]);
      if (first === null) {
        child.kill();
        await closed;
        break;
      }
      const ended = now();
      const secs = Math.round((ended - started) / 1000);
      if (stopped) break;
      if (ended - started >= WINDOW_MS) delayIndex = 0;
      exits.push(ended);
      const recent = exits.filter((t) => ended - t < WINDOW_MS);
      if (recent.length >= MAX_EXITS) {
        log.write(`relay exit code=${first.c} after ${secs}s`);
        log.write(`giving up: relay exited ${MAX_EXITS} times within 60 s`);
        code = 1;
        break;
      }
      const delay = DELAYS[Math.min(delayIndex, DELAYS.length - 1)] as number;
      delayIndex += 1;
      log.write(`relay exit code=${first.c} after ${secs}s; restart in ${delay / 1000}s`);
      await Promise.race([sleep(delay), stopSignal]);
    }
    if (stopped) {
      log.write("stopped by uninstall");
      code = 0;
    }
  } finally {
    clearInterval(poll);
    fs.rmSync(pidFile, { force: true });
    if (stopped) fs.rmSync(stopFile, { force: true });
  }
  return code;
}

export function readSettings(channelDir: string): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(channelDir, SETTINGS_FILE), "utf8")) as { env?: unknown };
    if (typeof cfg.env === "object" && cfg.env !== null) {
      for (const name of SETTING_NAMES) {
        const v = (cfg.env as Record<string, unknown>)[name];
        if (typeof v === "string") out[name] = v;
      }
    }
  } catch {
    // no settings file: defaults
  }
  return out;
}

async function main(): Promise<number> {
  const channelDir = path.join(os.homedir(), ".headquarters", "channel");
  fs.mkdirSync(channelDir, { recursive: true });
  const log = createLog(path.join(channelDir, LOG_NAME), LOG_CAP);
  const settings = readSettings(channelDir);
  const env: NodeJS.ProcessEnv = { ...process.env, ...settings };
  log.write("supervisor start");
  log.write(`settings: ${Object.keys(settings).join(", ") || "(none)"}`);
  const port = Number(env.HQ_RELAY_PORT ?? "8787");
  const host = env.HQ_RELAY_HOST ?? "127.0.0.1";
  if ((await probe(host, port)) === "relay") {
    log.write(`a relay already answers on its port; not starting a second one`);
    return 0;
  }
  return supervise({ relayScript: path.join(import.meta.dirname, "relay-server.ts"), channelDir, env, log });
}

if (import.meta.main) process.exitCode = await main();
