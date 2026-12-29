// #121 (D30, ADR 0021 rule 4): "is a task" and "at most 24 hours old" live in tools/channel/store.ts, so
// listen, list --unreported and the Messages page use the same functions.
// Run: node --test tests/tools/channel-store-task-age.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import * as store from "../../tools/channel/store.ts";

const HOUR = 3_600_000;
const NOW = Date.parse("2026-12-29T12:00:00Z");

interface Shared {
  TASK_MAX_AGE_MS: number;
  isTask(m: { kind?: string; from: string }): boolean;
  isFreshTask(m: { kind?: string; from: string; created: string }, now: number): boolean;
}
const shared = store as unknown as Shared;
const at = (ms: number) => new Date(NOW - ms).toISOString();

test("#121 the age limit of a task is 24 hours", () => {
  assert.equal(shared.TASK_MAX_AGE_MS, 24 * HOUR);
});

test("#121 a task is kind task, or no kind and not from a machine", () => {
  assert.equal(shared.isTask({ kind: "task", from: "machine" }), true);
  assert.equal(shared.isTask({ from: "phone" }), true);
  assert.equal(shared.isTask({ from: "voice" }), true);
  assert.equal(shared.isTask({ from: "machine" }), false);
  assert.equal(shared.isTask({ kind: "question", from: "phone" }), false);
  assert.equal(shared.isTask({ kind: "notice", from: "machine" }), false);
});

test("#121 exactly 24 hours is fresh, 1 ms more is not, an invalid time is not", () => {
  const task = (created: string) => ({ kind: "task", from: "phone", created });
  assert.equal(shared.isFreshTask(task(at(24 * HOUR)), NOW), true);
  assert.equal(shared.isFreshTask(task(at(24 * HOUR + 1)), NOW), false);
  assert.equal(shared.isFreshTask(task("not a date"), NOW), false);
});

test("#121 relay.ts uses the functions of store.ts and has no copy of its own", () => {
  const relay = fs.readFileSync(path.join(import.meta.dirname, "..", "..", "tools", "channel", "relay.ts"), "utf8");
  assert.doesNotMatch(relay, /function incoming\b|const incoming\b|\bMAX_WAIT_MS\b|const fresh\b|function fresh\b/);
  const imported = /import \{([^}]*)\} from "\.\/store\.ts";/.exec(relay)?.[1] ?? "";
  assert.match(imported, /\bisTask\b/);
  assert.match(imported, /\bisFreshTask\b/);
});
