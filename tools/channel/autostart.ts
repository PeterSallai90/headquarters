// Relay autostart at logon (#132, ADR 0015): one per-user Windows Task Scheduler task that runs
// tools/channel/relay-supervisor.ts (which runs and restarts the relay) with no console window.
// Run: node tools/channel/autostart.ts install | uninstall | status | --help   (node: modules only, D9)
// Env: HQ_SCHTASKS_BIN (default schtasks; a .js/.mjs/.ts file is run with Node, used by tests) and the
// relay's own HQ_RELAY_HOST / HQ_RELAY_PORT / HQ_RELAY_KEYS / HQ_RELAY_MACHINE / HQ_RELAY_LOCKOUT_SECONDS /
// HQ_RELAY_STARTER / HQ_RELAY_APP / HQ_CHANNEL_STORE, which `install` saves (names and values, never keys) to
// <home>/.headquarters/channel/autostart.json.
// Only exit codes of the scheduler are used, never its (localised) text. No admin rights needed.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readMachine } from "./machine.ts";
import { loadKeys } from "./relay-server.ts";
import {
  LOG_NAME,
  PID_FILE,
  probe,
  readSettings,
  SETTING_NAMES,
  SETTINGS_FILE,
  STOP_FILE,
} from "./relay-supervisor.ts";

const TASK_NAME = "Headquarters channel relay";
const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);

export interface AutostartDeps {
  platform: string;
  env: NodeJS.ProcessEnv;
  homedir: () => string;
  repoRoot: string;
  out: (s: string) => void;
  err: (s: string) => void;
  stopWaitMs?: number; // how long uninstall waits for the supervisor to stop (default 10 s)
}

const USAGE = `Usage: node tools/channel/autostart.ts <command>
  install     register the logon task "${TASK_NAME}" and start the relay now
  uninstall   stop the relay it started and remove the task (keys, store and log stay)
  status      show whether the task is registered and the relay answers (read-only)
  --help      this text
`;

class Fail extends Error {}

function xml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: matching control characters is the point
const BAD_PATH = /["%\u0000-\u001f]/;

function schtasks(env: NodeJS.ProcessEnv, args: string[]): number {
  const bin = env.HQ_SCHTASKS_BIN || "schtasks";
  const script = /\.(m?js|ts)$/.test(bin);
  const r = spawnSync(script ? process.execPath : bin, script ? [bin, ...args] : args, {
    encoding: "utf8",
    timeout: 15_000,
    windowsHide: true,
    env,
  });
  if (r.error) {
    if ((r.error as NodeJS.ErrnoException).code === "ENOENT")
      throw new Fail("schtasks not found (or HQ_SCHTASKS_BIN is wrong).");
    throw new Fail("schtasks could not be run.");
  }
  return r.status ?? 1;
}

function endpoint(env: NodeJS.ProcessEnv, saved: Record<string, string>): { host: string; port: number } {
  const host = env.HQ_RELAY_HOST ?? saved.HQ_RELAY_HOST ?? "127.0.0.1";
  const port = Number(env.HQ_RELAY_PORT ?? saved.HQ_RELAY_PORT ?? "8787");
  return { host, port };
}

function validate(env: NodeJS.ProcessEnv): void {
  for (const n of SETTING_NAMES) if (env[n] === "") throw new Fail(`${n} is set but empty`);
  const host = env.HQ_RELAY_HOST ?? "127.0.0.1";
  if (!LOOPBACK.has(host)) throw new Fail("HQ_RELAY_HOST must be 127.0.0.1, ::1 or localhost");
  const p = env.HQ_RELAY_PORT;
  if (p !== undefined && (!/^\d{1,5}$/.test(p) || Number(p) < 1 || Number(p) > 65535))
    throw new Fail("HQ_RELAY_PORT must be a number from 1 to 65535");
  const l = env.HQ_RELAY_LOCKOUT_SECONDS;
  if (l !== undefined && (!/^\d{1,6}$/.test(l) || Number(l) < 1 || Number(l) > 86_400))
    throw new Fail("HQ_RELAY_LOCKOUT_SECONDS must be a whole number from 1 to 86400");
}

function taskXml(user: string, conhost: string, node: string, supervisor: string, repo: string): string {
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>Headquarters channel relay (tools/channel/autostart.ts)</Description></RegistrationInfo>
  <Triggers><LogonTrigger><Enabled>true</Enabled><UserId>${xml(user)}</UserId></LogonTrigger></Triggers>
  <Principals><Principal id="Author"><UserId>${xml(user)}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries><StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit><AllowStartOnDemand>true</AllowStartOnDemand><AllowHardTerminate>true</AllowHardTerminate>
    <IdleSettings><StopOnIdleEnd>false</StopOnIdleEnd><RestartOnIdle>false</RestartOnIdle></IdleSettings>
    <RestartOnFailure><Interval>PT1M</Interval><Count>3</Count></RestartOnFailure>
    <Enabled>true</Enabled><Hidden>false</Hidden>
  </Settings>
  <Actions Context="Author"><Exec><Command>${xml(conhost)}</Command><Arguments>--headless "${xml(node)}" "${xml(supervisor)}"</Arguments><WorkingDirectory>${xml(repo)}</WorkingDirectory></Exec></Actions>
</Task>
`;
}

async function install(d: AutostartDeps): Promise<number> {
  const { env } = d;
  if (d.platform !== "win32") throw new Fail("autostart works on Windows only.");
  const supervisor = path.join(d.repoRoot, "tools", "channel", "relay-supervisor.ts");
  if (!fs.existsSync(path.join(d.repoRoot, "tools", "channel", "relay-server.ts")) || !fs.existsSync(supervisor))
    throw new Fail("the repository path cannot be resolved (tools/channel files not found).");
  for (const p of [d.repoRoot, process.execPath])
    if (BAD_PATH.test(p)) throw new Fail('a path contains a quote, a "%" or a control character; move the folder.');
  validate(env);
  const channel = path.join(d.homedir(), ".headquarters", "channel");
  const keysFile = env.HQ_RELAY_KEYS ?? path.join(channel, "relay-keys.json");
  try {
    loadKeys(keysFile);
  } catch (e) {
    throw new Fail(keysMessage(e as Error));
  }
  // A missing machine file is fine (the relay creates it); an invalid one is refused before anything changes.
  readMachine(env.HQ_RELAY_MACHINE ?? path.join(channel, "machine.json"));
  const root = env.SystemRoot || env.windir;
  const conhost = root ? path.join(root, "System32", "conhost.exe") : "";
  if (!conhost || !fs.existsSync(conhost)) throw new Fail("conhost.exe not found; autostart cannot hide the window.");
  schtasks(env, ["/Query", "/TN", TASK_NAME]); // throws "schtasks not found" before anything is changed
  const { host, port } = endpoint(env, {});
  const before = await probe(host, port);
  if (before === "other") throw new Fail(`port ${port} is used by another program; choose another HQ_RELAY_PORT.`);

  const saved: Record<string, string> = {};
  for (const n of SETTING_NAMES) if (env[n] !== undefined) saved[n] = env[n] as string;
  fs.mkdirSync(channel, { recursive: true });
  fs.writeFileSync(path.join(channel, SETTINGS_FILE), `${JSON.stringify({ version: 1, env: saved })}\n`);
  fs.rmSync(path.join(channel, STOP_FILE), { force: true });

  const domain = env.USERDOMAIN;
  const user = domain ? `${domain}\\${os.userInfo().username}` : os.userInfo().username;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hq-task-"));
  try {
    const file = path.join(tmp, "task.xml");
    const body = taskXml(user, conhost, process.execPath, supervisor, d.repoRoot);
    fs.writeFileSync(file, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(body, "utf16le")]));
    const code = schtasks(env, ["/Create", "/TN", TASK_NAME, "/XML", file, "/F"]);
    if (code !== 0) throw new Fail(`schtasks /Create failed (exit code ${code}); nothing was registered.`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  if (before === "relay") {
    d.out(`Task registered. A relay already answers on port ${port}; not starting a second one.\n`);
    return 0;
  }
  const run = schtasks(env, ["/Run", "/TN", TASK_NAME]);
  if (run !== 0) throw new Fail(`Task registered, but it could not be started (schtasks exit code ${run}).`);
  d.out("Task registered, relay started; check with `status` in a few seconds.\n");
  return 0;
}

function keysMessage(e: Error): string {
  const m = e.message;
  const first = m.split(". Create the keys")[0] ?? m;
  return `Run \`node tools/channel/relay-server.ts --make-keys\` first (${first}).`;
}

async function uninstall(d: AutostartDeps): Promise<number> {
  const { env } = d;
  if (d.platform !== "win32") throw new Fail("autostart works on Windows only.");
  if (schtasks(env, ["/Query", "/TN", TASK_NAME]) !== 0) {
    d.out("not installed\n");
    return 0;
  }
  const channel = path.join(d.homedir(), ".headquarters", "channel");
  fs.mkdirSync(channel, { recursive: true });
  fs.writeFileSync(path.join(channel, STOP_FILE), "");
  const pidFile = path.join(channel, PID_FILE);
  const end = Date.now() + (d.stopWaitMs ?? 10_000);
  while (fs.existsSync(pidFile) && Date.now() < end) await new Promise((r) => setTimeout(r, 200));
  schtasks(env, ["/End", "/TN", TASK_NAME]); // result ignored
  const del = schtasks(env, ["/Delete", "/TN", TASK_NAME, "/F"]);
  if (del !== 0) throw new Fail(`schtasks /Delete failed (exit code ${del}).`);
  d.out("Task removed.\n");
  const { host, port } = endpoint(env, readSettings(channel));
  if ((await probe(host, port)) === "relay") {
    d.err("The relay still answers; it stops at logoff.\n");
    return 1;
  }
  d.out("Relay stopped. Keys, store and log were not touched.\n");
  return 0;
}

async function status(d: AutostartDeps): Promise<number> {
  const { env } = d;
  if (d.platform !== "win32") throw new Fail("autostart works on Windows only.");
  const channel = path.join(d.homedir(), ".headquarters", "channel");
  const registered = schtasks(env, ["/Query", "/TN", TASK_NAME]) === 0;
  const { host, port } = endpoint(env, readSettings(channel));
  const answer = await probe(host, port);
  d.out(`task registered: ${registered ? "yes" : "no"}\n`);
  d.out(
    `relay running: ${answer === "relay" ? "yes" : "no"} (port ${port}${answer === "other" ? ", used by another program" : ""})\n`,
  );
  d.out(`log: ${path.join(channel, LOG_NAME)}\n`);
  return registered && answer === "relay" ? 0 : 1;
}

export async function runAutostart(argv: string[], deps?: Partial<AutostartDeps>): Promise<number> {
  const d: AutostartDeps = {
    platform: process.platform,
    env: process.env,
    homedir: os.homedir,
    repoRoot: path.resolve(import.meta.dirname, "..", ".."),
    out: (s) => void process.stdout.write(s),
    err: (s) => void process.stderr.write(s),
    ...deps,
  };
  const cmd = argv[0];
  if (cmd === "--help" || cmd === "-h" || cmd === "help") {
    d.out(USAGE);
    return 0;
  }
  try {
    if (cmd === "install") return await install(d);
    if (cmd === "uninstall") return await uninstall(d);
    if (cmd === "status") return await status(d);
  } catch (e) {
    d.err(`${(e as Error).message}\n`);
    return 1;
  }
  d.err(USAGE);
  return 1;
}

if (import.meta.main) process.exitCode = await runAutostart(process.argv.slice(2));
