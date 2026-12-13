// #68 AC 5 and ADR 0007 rule 18: the due rule and the scheduler. Fake clock and fake timers; real git fixtures.
// Run: node --test tests/server/auto-scheduler.test.ts
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { dueProjects } from "../../src/server/backup/scheduler.ts";
import {
  aharness,
  autoIds,
  DAY,
  enableAuto,
  forgeAutoAgo,
  forgeBackup,
  HOUR,
  logLines,
  setFolder,
  settle,
  tickAndSettle,
  until,
} from "../helpers/auto-app.ts";

const NOW = new Date("2026-12-14T10:00:00.000Z");
const at = (ms: number) => new Date(NOW.getTime() + ms);
type Input = Parameters<typeof dueProjects>[0];
const input = (over: Partial<Input> & { p?: { id: string; lastAuto: Date | null; lastAttempt: Date | null }[] }) =>
  ({
    enabled: true,
    frequency: "daily",
    projects: over.p ?? [{ id: "a", lastAuto: null, lastAttempt: null }],
    ...over,
  }) as Input;

describe("#68 AC5 dueProjects", () => {
  it("never backed up: due", () => {
    assert.deepEqual(dueProjects(input({}), NOW), ["a"]);
  });
  it("off: nothing is due", () => {
    assert.deepEqual(dueProjects(input({ enabled: false }), NOW), []);
  });
  it("a backup just made is not due", () => {
    assert.deepEqual(dueProjects(input({ p: [{ id: "a", lastAuto: NOW, lastAttempt: null }] }), NOW), []);
  });
  it("one second before the interval is not due, exactly one interval is due", () => {
    const mk = (ago: number) => input({ p: [{ id: "a", lastAuto: at(-ago), lastAttempt: null }] });
    assert.deepEqual(dueProjects(mk(DAY - 1000), NOW), []);
    assert.deepEqual(dueProjects(mk(DAY), NOW), ["a"]);
  });
  it("the four frequencies use 1, 6, 24 and 168 hours", () => {
    for (const [frequency, hours] of [
      ["hourly", 1],
      ["6-hours", 6],
      ["daily", 24],
      ["weekly", 168],
    ] as const) {
      const mk = (ago: number) => input({ frequency, p: [{ id: "a", lastAuto: at(-ago), lastAttempt: null }] });
      assert.deepEqual(dueProjects(mk(hours * HOUR - 1000), NOW), [], frequency);
      assert.deepEqual(dueProjects(mk(hours * HOUR), NOW), ["a"], frequency);
    }
  });
  it("three intervals ago gives the project once (one catch-up run, no repeats)", () => {
    const r = dueProjects(input({ p: [{ id: "a", lastAuto: at(-3 * DAY), lastAttempt: null }] }), NOW);
    assert.deepEqual(r, ["a"]);
  });
  it("a createdAt in the future counts as now", () => {
    const future = input({ p: [{ id: "a", lastAuto: at(5 * DAY), lastAttempt: null }] });
    assert.deepEqual(dueProjects(future, NOW), []);
    // ADR 0007 rule 18: the future time is clamped to the evaluation time, so it holds back the next run until
    // the clock has passed it and one more interval (a pure function cannot remember an earlier evaluation).
    assert.deepEqual(dueProjects(future, at(DAY)), []);
    assert.deepEqual(dueProjects(future, at(6 * DAY - 1000)), []);
    assert.deepEqual(dueProjects(future, at(6 * DAY)), ["a"]);
  });
  it("after a failure the last attempt counts: tried again one interval later, not before", () => {
    const failed = input({ p: [{ id: "a", lastAuto: at(-10 * DAY), lastAttempt: at(-HOUR) }] });
    assert.deepEqual(dueProjects(failed, NOW), []);
    assert.deepEqual(dueProjects(failed, at(DAY - HOUR)), ["a"]);
  });
  it("an old attempt does not hold back a due project whose automatic backup is older still", () => {
    const r = dueProjects(input({ p: [{ id: "a", lastAuto: at(-9 * DAY), lastAttempt: at(-2 * DAY) }] }), NOW);
    assert.deepEqual(r, ["a"]);
  });
  it("several projects: only the due ones, in the given (registry) order", () => {
    const r = dueProjects(
      input({
        p: [
          { id: "c", lastAuto: null, lastAttempt: null },
          { id: "b", lastAuto: NOW, lastAttempt: null },
          { id: "a", lastAuto: at(-2 * DAY), lastAttempt: null },
        ],
      }),
      NOW,
    );
    assert.deepEqual(r, ["c", "a"]);
  });
  it("an empty project list gives nothing", () => {
    assert.deepEqual(dueProjects(input({ p: [] }), NOW), []);
  });
});

const backupLines = (h: ReturnType<typeof aharness>) => logLines(h).filter((l) => l.action === "backup");

describe("#68 AC5 scheduler", () => {
  it("start() checks once after 10 seconds and then every minute; the first tick runs a backup", async () => {
    const h = aharness();
    await enableAuto(h);
    h.scheduler.start();
    assert.equal(h.timers.timeouts.length, 1);
    assert.equal(h.timers.timeouts[0]?.ms, 10_000);
    assert.equal(h.timers.intervals.length, 1);
    assert.equal(h.timers.intervals[0]?.ms, 60_000);
    assert.equal(autoIds(h).length, 0);
    h.timers.timeouts[0]?.fn();
    await until(() => autoIds(h).length === 1, "the first automatic backup");
    await settle(h);
    h.scheduler.stop();
  });

  it("stop() clears the timers and a later interval callback starts nothing", async () => {
    const h = aharness();
    await enableAuto(h);
    h.scheduler.start();
    h.scheduler.stop();
    const handles = h.timers.cleared;
    assert.ok(handles.includes(h.timers.intervals[0]?.handle as object));
    assert.ok(handles.includes(h.timers.timeouts[0]?.handle as object));
    h.timers.intervals[0]?.fn();
    h.timers.timeouts[0]?.fn();
    await new Promise((r) => setTimeout(r, 150));
    await settle(h);
    assert.equal(autoIds(h).length, 0);
  });

  it("an old automatic backup gives exactly one run at the first tick and none at the next ticks", async () => {
    const h = aharness();
    await enableAuto(h);
    forgeAutoAgo(h, 3 * DAY);
    await tickAndSettle(h);
    assert.equal(autoIds(h).length, 2);
    assert.equal(backupLines(h).filter((l) => l.kind === "auto").length, 1);
    for (let i = 1; i <= 3; i++) {
      h.clock.now = new Date(h.clock.now.getTime() + 60_000);
      await tickAndSettle(h);
    }
    assert.equal(autoIds(h).length, 2);
    assert.equal(backupLines(h).length, 1);
  });

  it("a recent automatic backup is not repeated", async () => {
    const h = aharness();
    await enableAuto(h);
    forgeAutoAgo(h, HOUR);
    await tickAndSettle(h);
    assert.equal(autoIds(h).length, 1);
    assert.equal(logLines(h).length, 0);
  });

  it("the interval counts from the last automatic backup: hourly, 59 minutes is not due, 61 is", async () => {
    const h = aharness();
    await enableAuto(h, { frequency: "hourly" });
    forgeAutoAgo(h, 59 * 60_000);
    await tickAndSettle(h);
    assert.equal(autoIds(h).length, 1);
    h.clock.now = new Date(h.clock.now.getTime() + 2 * 60_000);
    await tickAndSettle(h);
    assert.equal(autoIds(h).length, 2);
  });

  it("switched on with no automatic backup yet: the first one starts at the next tick", async () => {
    const h = aharness();
    await enableAuto(h);
    await tickAndSettle(h);
    assert.equal(autoIds(h).length, 1);
  });

  it("no run while off, even when the project is long overdue", async () => {
    const h = aharness();
    await enableAuto(h, { enabled: false });
    forgeAutoAgo(h, 30 * DAY);
    await tickAndSettle(h);
    assert.equal(autoIds(h).length, 1);
    assert.equal(logLines(h).length, 0);
  });

  it("poke() after a settings save re-evaluates at once", async () => {
    const h = aharness();
    await enableAuto(h, { enabled: false });
    await tickAndSettle(h);
    assert.equal(autoIds(h).length, 0);
    await enableAuto(h);
    await h.scheduler.poke();
    await until(() => autoIds(h).length === 1, "the run after poke");
    await settle(h);
  });

  it("two projects due at once go into one run, in registry order", async () => {
    const h = aharness({ projects: 2 });
    await enableAuto(h);
    await tickAndSettle(h);
    assert.equal(autoIds(h, "story").length, 1);
    assert.equal(autoIds(h, "story-1").length, 1);
    assert.deepEqual(
      backupLines(h).map((l) => l.project),
      ["story", "story-1"],
    );
  });

  it("only the due project is backed up when the other has a recent one", async () => {
    const h = aharness({ projects: 2 });
    await enableAuto(h);
    forgeAutoAgo(h, HOUR, "story");
    await tickAndSettle(h);
    assert.equal(autoIds(h, "story").length, 1);
    assert.equal(autoIds(h, "story-1").length, 1);
  });

  it("the manual backup folder alone never counts as the last automatic backup", async () => {
    const h = aharness();
    await setFolder(h);
    await enableAuto(h);
    // a manual backup made a minute ago must not postpone the automatic one
    forgeBackup(h, [{ path: "previews/m.png" }], { kind: "manual", createdAt: h.clock.now.toISOString() });
    await tickAndSettle(h);
    assert.equal(autoIds(h).length, 1);
  });

  it("an automatic backup of another folder is ignored: only the current automatic folder counts", async () => {
    const h = aharness();
    await enableAuto(h);
    const other = aharness();
    forgeAutoAgo(other, HOUR); // lives in a different automatic folder
    await tickAndSettle(h);
    assert.equal(autoIds(h).length, 1);
  });
});

describe("#68 AC9 failure: tried again one interval later", () => {
  it("a failed project is not retried every minute but after one interval", async () => {
    const h = aharness({ autoRootExists: false });
    await enableAuto(h, { frequency: "hourly" });
    await tickAndSettle(h);
    const fails = () => backupLines(h).filter((l) => String(l.result).startsWith("failed:"));
    assert.equal(fails().length, 1);
    h.clock.now = new Date(h.clock.now.getTime() + 60_000);
    await tickAndSettle(h);
    h.clock.now = new Date(h.clock.now.getTime() + 30 * 60_000);
    await tickAndSettle(h);
    assert.equal(fails().length, 1);
    h.clock.now = new Date(h.clock.now.getTime() + 31 * 60_000);
    await tickAndSettle(h);
    assert.equal(fails().length, 2);
  });
});
