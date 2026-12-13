// #68 AC 2, 4: the lists and limits shared by the UI and the server (src/shared/backup-rules.ts).
// Run: node --test tests/shared/auto-backup-rules.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AUTO_FREQUENCIES,
  AUTO_KEEP_DEFAULT,
  AUTO_KEEP_MAX,
  AUTO_KEEP_MIN,
  isAutoFrequency,
} from "../../src/shared/backup-rules.ts";

test("AC2 the frequencies are exactly hourly, 6 hours, daily and weekly with their labels and hours", () => {
  assert.deepEqual(
    AUTO_FREQUENCIES.map((f) => [f.value, f.label, f.hours]),
    [
      ["hourly", "Every hour", 1],
      ["6-hours", "Every 6 hours", 6],
      ["daily", "Daily", 24],
      ["weekly", "Weekly", 168],
    ],
  );
});

test("AC2 isAutoFrequency accepts the four values and nothing else", () => {
  for (const v of ["hourly", "6-hours", "daily", "weekly"]) assert.equal(isAutoFrequency(v), true, v);
  for (const v of ["monthly", "", "Daily", 1, null, undefined, {}, ["daily"]]) assert.equal(isAutoFrequency(v), false);
});

test("AC4 the versions limits are 1 to 99 with default 5", () => {
  assert.equal(AUTO_KEEP_MIN, 1);
  assert.equal(AUTO_KEEP_MAX, 99);
  assert.equal(AUTO_KEEP_DEFAULT, 5);
});
