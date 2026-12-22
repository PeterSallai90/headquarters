// #130 (T4, T5): the wait helpers must fail on work that stopped, not on work that is still advancing.
// A fake server and a fake clock reproduce a slow run without load: each status read takes 10 simulated
// seconds. Run: node --test tests/server/wait-helpers.test.ts
import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { type Harness, waitRun } from "../helpers/backup-app.ts";
import { type RHarness, waitReview } from "../helpers/restore-app.ts";

const STEP_MS = 10_000;

/** A server whose n-th status answer is `answer(n)`; the clocks move 10 s with every read. */
function fake(answer: (n: number) => object) {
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
