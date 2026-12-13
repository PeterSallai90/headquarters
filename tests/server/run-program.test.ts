// #48 AC2/AC4: program resolution and process-tree killing, platform logic tested on any OS.
// Run: node --test tests/server/run-program.test.ts
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { createTreeKiller } from "../../src/server/run/process-tree.ts";
import { resolveProgram } from "../../src/server/run/program.ts";

const NPM = "C:\\tools\\node";
const CLI = `${NPM}\\node_modules\\npm\\bin\\npm-cli.js`;
const XCLI = `${NPM}\\node_modules\\npm\\bin\\npx-cli.js`;
const win = (files: string[], PATH = `C:\\other;${NPM}`, execPath = "C:\\run\\node.exe") => ({
  platform: "win32" as const,
  env: { PATH },
  execPath,
  isFile: (p: string) => files.map((f) => f.toLowerCase()).includes(p.toLowerCase()),
  path: path.win32,
});

test("AC2 Windows: npm maps to node.exe in the npm folder with npm-cli.js first", () => {
  const ctx = win([`${NPM}\\npm.cmd`, CLI, `${NPM}\\node.exe`]);
  const r = resolveProgram(["npm", "run", "dev"], ctx as never);
  assert.deepEqual(r, { ok: true, file: `${NPM}\\node.exe`, args: [CLI, "run", "dev"] });
});

test("AC2 Windows: npx, any case and .cmd suffix; node falls back to PATH when node.exe is missing", () => {
  const ctx = win([`${NPM}\\npm.cmd`, XCLI, `${NPM}\\npx-cli.js`]);
  for (const name of ["npx", "NPX", "npx.cmd", "Npx.CMD"]) {
    const r = resolveProgram([name, "vite"], ctx as never);
    assert.deepEqual(r, { ok: true, file: "node", args: [XCLI, "vite"] }, name);
  }
});

test("AC2 Windows: falls back to the folder of the running Node, else npm-missing", () => {
  const run = "C:\\run";
  const withFallback = win([`${run}\\node_modules\\npm\\bin\\npm-cli.js`], "C:\\nothing");
  const r = resolveProgram(["npm", "start"], withFallback as never);
  assert.equal(r.ok, true);
  if (r.ok) assert.equal(r.args[0], `${run}\\node_modules\\npm\\bin\\npm-cli.js`);
  const none = resolveProgram(["npm", "start"], win([], "C:\\nothing") as never);
  assert.equal(none.ok, false);
  if (!none.ok) assert.equal(none.code, "npm-missing");
});

test("AC2 Windows: empty and relative PATH entries are skipped", () => {
  const ctx = win(["rel\\npm.cmd", "rel\\node_modules\\npm\\bin\\npm-cli.js"], ";rel;", "C:\\run\\node.exe");
  const r = resolveProgram(["npm"], ctx as never);
  assert.equal(r.ok, false);
});

test("AC2 Windows: other .cmd and .bat programs are refused before start", () => {
  const ctx = win([]);
  for (const name of ["yarn.cmd", "build.BAT", "x.Cmd"]) {
    const r = resolveProgram([name, "a"], ctx as never);
    assert.equal(r.ok, false, name);
    if (!r.ok) {
      assert.equal(r.code, "batch-file");
      assert.match(r.message, /batch file/);
      assert.doesNotMatch(r.message, /C:\\/);
    }
  }
  assert.deepEqual(resolveProgram(["node", "a.js"], ctx as never), { ok: true, file: "node", args: ["a.js"] });
});

test("AC2 POSIX: the command is passed unchanged, also npm and .cmd names", () => {
  const ctx = { platform: "linux" as const, env: {}, execPath: "/usr/bin/node", isFile: () => false, path: path.posix };
  assert.deepEqual(resolveProgram(["npm", "run", "dev"], ctx as never), {
    ok: true,
    file: "npm",
    args: ["run", "dev"],
  });
  assert.deepEqual(resolveProgram(["x.cmd"], ctx as never), { ok: true, file: "x.cmd", args: [] });
});

function killer(platform: "win32" | "linux") {
  const calls: unknown[][] = [];
  const kills: [number, string | number][] = [];
  const k = createTreeKiller({
    platform,
    systemRoot: "C:\\Windows",
    execFileFn: ((file: string, args: string[], opts: unknown, cb?: (e: Error | null) => void) => {
      calls.push([file, args, opts]);
      (cb ?? (opts as (e: Error | null) => void))(null);
    }) as never,
    execFileSyncFn: ((file: string, args: string[], opts: unknown) => {
      calls.push(["sync", file, args, opts]);
    }) as never,
    killFn: (pid: number, sig: string | number) => {
      kills.push([pid, sig]);
      return true;
    },
  } as never);
  return { k, calls, kills };
}

test("AC4 Windows: stop and force run taskkill by absolute path with /T /F and the pid only", async () => {
  const { k, calls, kills } = killer("win32");
  await k.stop(4242);
  await k.force(4242);
  assert.equal(calls.length, 2);
  for (const c of calls) {
    assert.equal(c[0], "C:\\Windows\\System32\\taskkill.exe");
    assert.deepEqual(c[1], ["/PID", "4242", "/T", "/F"]);
    assert.equal((c[2] as { windowsHide: boolean }).windowsHide, true);
  }
  assert.deepEqual(kills, []);
});

test("AC4 POSIX: stop sends SIGTERM and force SIGKILL to the process group", async () => {
  const { k, calls, kills } = killer("linux");
  await k.stop(77);
  await k.force(77);
  k.forceSync(77);
  assert.deepEqual(kills, [
    [-77, "SIGTERM"],
    [-77, "SIGKILL"],
    [-77, "SIGKILL"],
  ]);
  assert.deepEqual(calls, []);
});

test("AC4 ESRCH from an already gone process is ignored", async () => {
  const k = createTreeKiller({
    platform: "linux",
    systemRoot: "",
    execFileFn: (() => {}) as never,
    killFn: () => {
      throw Object.assign(new Error("gone"), { code: "ESRCH" });
    },
  } as never);
  await k.stop(1);
  await k.force(1);
  k.forceSync(1);
});
