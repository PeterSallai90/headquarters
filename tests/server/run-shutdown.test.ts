// #48 AC10 (POSIX): Headquarters closing by SIGINT, SIGHUP or a second Ctrl+C ends every command and its children.
// Run: node --test tests/server/run-shutdown.test.ts
import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const HELPER = path.resolve(import.meta.dirname, "..", "helpers", "run-shutdown-helper.ts");
const posix = { skip: process.platform === "win32" ? "POSIX signals only" : false };
const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "hq-shut-")));
const helpers: ChildProcess[] = [];
after(() => {
  for (const h of helpers) if (h.exitCode === null) h.kill("SIGKILL");
});

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
async function until(f: () => boolean, ms = 8000) {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 25));
  }
}
async function launch(name: string, mode: string, graceMs: number) {
  const pidfile = path.join(tmp, `${name}.pid`);
  const h = spawn(process.execPath, [HELPER, pidfile, mode, String(graceMs)], { stdio: ["ignore", "pipe", "pipe"] });
  helpers.push(h);
  let out = "";
  let err = "";
  h.stdout?.on("data", (d) => (out += d));
  h.stderr?.on("data", (d) => (err += d));
  const exited = new Promise<{ code: number | null; signal: string | null }>((res) =>
    h.on("exit", (code, signal) => res({ code, signal })),
  );
  try {
    await until(() => /ready \d+ \d+/.test(out), 15000);
  } catch {
    throw new Error(`helper did not become ready: ${out} ${err}`);
  }
  const m = /ready (\d+) (\d+)/.exec(out);
  return { h, exited, root: Number(m?.[1]), grandchild: Number(m?.[2]) };
}
const withTimeout = <T>(p: Promise<T>, ms: number) =>
  Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error("helper did not exit")), ms))]);

for (const signal of ["SIGINT", "SIGHUP"] as const) {
  test(`AC10 ${signal} to Headquarters ends the command and its child process`, posix, async () => {
    const t = await launch(signal, "tree", 300);
    assert.ok(t.root > 0 && t.grandchild > 0);
    assert.ok(alive(t.root) && alive(t.grandchild));
    t.h.kill(signal);
    await withTimeout(t.exited, 10000);
    await until(() => !alive(t.root) && !alive(t.grandchild), 5000);
  });
}

test("AC10 SIGTERM to Headquarters ends the command and its child process", posix, async () => {
  const t = await launch("term", "tree", 300);
  t.h.kill("SIGTERM");
  await withTimeout(t.exited, 10000);
  await until(() => !alive(t.root) && !alive(t.grandchild), 5000);
});

test(
  "AC10 a second Ctrl+C force-ends a command that ignores the stop request, without waiting for the grace time",
  posix,
  async () => {
    const t = await launch("second", "ignore-term", 60000);
    assert.ok(alive(t.root));
    t.h.kill("SIGINT");
    await new Promise((r) => setTimeout(r, 500));
    assert.ok(alive(t.root), "the first Ctrl+C only asks politely; the command ignores it");
    assert.equal(t.h.exitCode, null, "Headquarters waits for the grace time after the first Ctrl+C");
    t.h.kill("SIGINT");
    await withTimeout(t.exited, 10000);
    await until(() => !alive(t.root), 5000);
  },
);

test("AC10 killing nothing else: an unrelated process survives the shutdown", posix, async () => {
  const other = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "ignore" });
  try {
    const t = await launch("other", "tree", 300);
    t.h.kill("SIGINT");
    await withTimeout(t.exited, 10000);
    assert.ok(other.pid !== undefined && alive(other.pid));
  } finally {
    other.kill("SIGKILL");
  }
});
