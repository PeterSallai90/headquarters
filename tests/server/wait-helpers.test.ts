// #130 AC 3 (T3, T4, T5): the waits fail on work that stopped, not on work that is still advancing, and no
// run lasts longer than 600 s. Elapsed time and answered polls are not progress.
// Interface for T3, in tests/helpers/progress.ts:
//   waitForProgress(isDone, progress, stallMs, what): Promise<void>
//   rejects when progress() has not changed for stallMs, and after 600 s in any case.
// A fake server and a fake clock reproduce a slow run without load: each status read takes 10 simulated
// seconds. Run: node --test tests/server/wait-helpers.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, it, mock } from "node:test";
import { pathToFileURL } from "node:url";
import { type Harness, waitRun } from "../helpers/backup-app.ts";
import { type RHarness, waitReview } from "../helpers/restore-app.ts";

const STEP_MS = 10_000;

/** A server whose n-th status answer is `answer(n)`; the clocks move 10 s with every read. */
function fake(answer: (n: number) => object, work: () => Promise<unknown> = async () => {}) {
  let time = Date.now();
  let reads = 0;
  mock.method(Date, "now", () => time);
  mock.method(performance, "now", () => time);
  const app = {
    request: async () => {
      time += STEP_MS;
      reads++;
      // Ends a helper that would wait for ever.
      if (reads > 100) throw new Error("the helper never gave up");
      await work();
      return Response.json(answer(reads));
    },
  };
  return { h: { app, restoreGit: [] }, reads: () => reads };
}

const run = (state: string, filesDone: number) => ({
  state,
  projects: [{ id: "story", state, filesDone, filesTotal: 5001, bytesDone: filesDone, bytesTotal: 5001 }],
});
const review = (state: string, done: number) => ({
  state,
  progress: state === "reviewing" ? { done, total: 5000, bytesDone: done, bytesTotal: 5000 } : null,
});

afterEach(() => mock.restoreAll());

/** 600 s are 60 reads. */
const atCap = (reads: number) => assert.ok(reads >= 59 && reads <= 62, `gave up after ${reads} reads`);

describe("#130 AC3 T4 waitRun", () => {
  it("waits for a run that takes 120 s but copies files all the time", async () => {
    const f = fake((n) => (n < 12 ? run("copying", n * 400) : run("done", 5001)));
    const end = await waitRun(f.h as unknown as Harness, "r1");
    assert.equal(end.state, "done");
  });

  it("fails when no file is copied for 60 s, and names the state and the counter", async () => {
    const f = fake((n) => run("copying", Math.min(n, 3) * 411));
    await assert.rejects(waitRun(f.h as unknown as Harness, "r1"), (e: Error) => {
      assert.match(e.message, /copying/);
      assert.match(e.message, /1233/);
      return true;
    });
    assert.ok(f.reads() >= 9 && f.reads() <= 12, `gave up after ${f.reads()} reads`);
  });
});

describe("#130 AC3 T4 waitRun, scan and cap", () => {
  it("counts file system calls as progress while the scan has no product counter", async () => {
    const scan = async () => {
      await fs.promises.realpath(import.meta.filename);
      await fs.promises.lstat(import.meta.filename);
    };
    const f = fake((n) => (n < 12 ? run("scanning", 0) : run("done", 5001)), scan);
    const end = await waitRun(f.h as unknown as Harness, "r1");
    assert.equal(end.state, "done");
  });

  it("gives up after 600 s even when the run keeps advancing", async () => {
    const f = fake((n) => run("copying", n));
    await assert.rejects(waitRun(f.h as unknown as Harness, "r1"), /copying/);
    atCap(f.reads());
  });
});

describe("#130 AC3 T5 waitReview", () => {
  it("waits for a review that takes 120 s but checks files all the time", async () => {
    const f = fake((n) => (n < 12 ? review("reviewing", n * 400) : review("ready", 5000)));
    const end = await waitReview(f.h as unknown as RHarness, "r1", ["ready"]);
    assert.equal(end.state, "ready");
  });

  it("fails when nothing advances for 60 s, and names the state and the counter", async () => {
    const f = fake((n) => review("reviewing", Math.min(n, 3) * 411));
    await assert.rejects(waitReview(f.h as unknown as RHarness, "r1", ["ready"]), (e: Error) => {
      assert.match(e.message, /reviewing/);
      assert.match(e.message, /1233/);
      return true;
    });
    assert.ok(f.reads() >= 9 && f.reads() <= 12, `gave up after ${f.reads()} reads`);
  });
});

describe("#130 AC3 T5 waitReview, cap", () => {
  it("gives up after 600 s even when the review keeps advancing", async () => {
    const f = fake((n) => review("reviewing", n));
    await assert.rejects(waitReview(f.h as unknown as RHarness, "r1", ["ready"]), /reviewing/);
    atCap(f.reads());
  });
});

type WaitForProgress = (isDone: () => boolean, progress: () => unknown, stallMs: number, what: string) => Promise<void>;
const helper = async (): Promise<WaitForProgress> =>
  (await import(pathToFileURL(path.join(import.meta.dirname, "..", "helpers", "progress.ts")).href)).waitForProgress;

/** A clock that moves 10 s with every look at the work; `n` counts the looks. */
function fakeWork() {
  let time = Date.now();
  const w = { n: 0 };
  mock.method(Date, "now", () => time);
  mock.method(performance, "now", () => time);
  const isDone = (end: number) => () => {
    time += STEP_MS;
    w.n++;
    if (w.n > 100) throw new Error("the helper never gave up");
    return w.n >= end;
  };
  return { w, isDone };
}

describe("#130 AC3 T3 waitForProgress", () => {
  it("waits for work that takes 500 s and writes files all the time", async () => {
    const wait = await helper();
    const { w, isDone } = fakeWork();
    await wait(isDone(50), () => w.n, 120_000, "the run");
    assert.equal(w.n, 50);
  });

  it("fails after 120 s in which no file is written, although time passes and it is asked again", async () => {
    const wait = await helper();
    const { w, isDone } = fakeWork();
    await assert.rejects(
      wait(isDone(1000), () => Math.min(w.n, 3), 120_000, "the run"),
      /the run/,
    );
    assert.ok(w.n >= 15 && w.n <= 18, `gave up after ${w.n} looks`);
  });

  it("gives up after 600 s even when the work keeps advancing", async () => {
    const wait = await helper();
    const { w, isDone } = fakeWork();
    await assert.rejects(
      wait(isDone(1000), () => w.n, 120_000, "the run"),
      /the run/,
    );
    atCap(w.n);
  });
});

describe("#130 AC3 the longer total time is for T3, T4 and T5 only", () => {
  const root = path.join(import.meta.dirname, "..", "..");

  it("exactly those three tests have a 600 s cap", () => {
    const found: Record<string, number> = {};
    const tests = path.join(root, "tests");
    for (const name of fs.readdirSync(tests, { recursive: true, encoding: "utf8" })) {
      const file = path.join(tests, name);
      if (!/\.test\.tsx?$/.test(name) || file === import.meta.filename) continue;
      const n = fs.readFileSync(file, "utf8").match(/timeout: 600_?000/g)?.length;
      if (n) found[name.replaceAll("\\", "/")] = n;
    }
    assert.deepEqual(found, {
      "server/auto-run.test.ts": 1,
      "server/backup-run.test.ts": 1,
      "server/restore-review.test.ts": 1,
    });
  });

  it("the global test timeout stays 120 s", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    assert.match(pkg.scripts["test:node"], /--test-timeout=120000 /);
  });
});
