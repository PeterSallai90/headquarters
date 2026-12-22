// #130 AC 7: the CPU load generator and its safety limits. Every run here uses one busy process and ends
// within seconds. Run: node --test tests/tools/load.test.ts
import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { loadPlan, MAX_SECONDS, workerCount } from "../../scripts/load.ts";

const SCRIPT = path.join(import.meta.dirname, "..", "..", "scripts", "load.ts");
const opts = { timeout: 60_000 };

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Waits for the processes to end. The deadline is only how long a leftover process is tolerated. */
async function assertGone(pids: number[]): Promise<void> {
  const until = Date.now() + 15_000;
  while (pids.some(alive)) {
    assert.ok(Date.now() < until, `load processes left behind: ${pids.filter(alive).join(" ")}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** A command that runs until the test creates the flag file, so no timing decides the order. */
function waitingCommand(code: number) {
  const flag = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "hq-load-")), "go");
  const script = `const fs=require("node:fs");setInterval(()=>{if(fs.existsSync(process.argv[1]))process.exit(${code})},50)`;
  return { args: ["--", "node", "-e", script, flag], end: () => fs.writeFileSync(flag, "") };
}

interface Started {
  child: ChildProcess;
  pids: number[];
  output: () => string;
  exit: Promise<number | null>;
}

async function start(args: string[]): Promise<Started> {
  const child = spawn(process.execPath, [SCRIPT, ...args], { stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  const exit = new Promise<number | null>((resolve) => child.on("close", resolve));
  const pids = await new Promise<number[]>((resolve, reject) => {
    const read = (d: Buffer) => {
      out += d;
      const m = /pids ([\d ]+)\r?\n/.exec(out);
      if (m) resolve((m[1] as string).trim().split(" ").map(Number));
    };
    child.stdout?.on("data", read);
    child.stderr?.on("data", read);
    child.on("close", () => reject(new Error(`ended without pids: ${out}`)));
  });
  return { child, pids, output: () => out, exit };
}

describe("#130 AC7 the load generator keeps its limits", () => {
  it("uses logical processors minus 2 busy processes, at least 1", () => {
    assert.equal(workerCount(8), 6);
    assert.equal(workerCount(16), 14);
    for (const n of [1, 2, 3]) assert.equal(workerCount(n), 1, String(n));
  });

  it("stops after 30 minutes at the latest", () => {
    assert.equal(MAX_SECONDS, 1800);
  });

  // No processes here: this file also runs beside an active load, which already uses the whole limit.
  it("never plans more than the limit or a longer run than it, whatever is asked", () => {
    const most = { workers: 6, seconds: 1800, command: [] };
    assert.deepEqual(loadPlan([], 8), most);
    assert.deepEqual(loadPlan(["--workers", "9999", "--max-seconds", "99999"], 8), most);
    assert.deepEqual(loadPlan(["--workers", "2", "--max-seconds", "5", "--", "node", "-v"], 8), {
      workers: 2,
      seconds: 5,
      command: ["node", "-v"],
    });
    for (const bad of [["--workers", "0"], ["--max-seconds", "-1"], ["--forever"]]) {
      assert.equal(loadPlan(bad, 8), null, bad.join(" "));
    }
  });

  it("stops when the command ends and passes its exit code on", opts, async () => {
    const command = waitingCommand(7);
    const s = await start(["--workers", "1", ...command.args]);
    assert.ok(s.pids.every(alive), "the load runs while the command runs");
    command.end();
    assert.equal(await s.exit, 7);
    await assertGone(s.pids);
  });

  it("stops at its maximum time when no command is given", opts, async () => {
    const s = await start(["--workers", "1", "--max-seconds", "1"]);
    assert.equal(await s.exit, 0);
    await assertGone(s.pids);
  });

  it(
    "stops at its maximum time while the command goes on, and reports that the run was not under load",
    opts,
    async () => {
      const command = waitingCommand(0);
      const s = await start(["--workers", "1", "--max-seconds", "1", ...command.args]);
      await assertGone(s.pids);
      command.end();
      assert.equal(await s.exit, 3);
    },
  );

  it("leaves no process behind when it is interrupted or killed", opts, async () => {
    const s = await start(["--workers", "1"]);
    assert.ok(s.pids.every(alive));
    s.child.kill("SIGINT");
    await s.exit;
    await assertGone(s.pids);
  });

  it("refuses unknown arguments without starting load", opts, async () => {
    await assert.rejects(start(["--forever"]), /Usage/);
  });
});
