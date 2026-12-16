// #48 AC7/AC9: pure sentences of the run area. Run: node --test tests/shared/run-text.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import type { RunStatus } from "../../src/shared/api.ts";
import { commandText, stateText } from "../../src/shared/run-text.ts";

const status = (over: Partial<RunStatus> = {}): RunStatus => ({
  ok: true,
  command: ["npm", "run", "dev"],
  opens: "web",
  state: "stopped",
  runId: null,
  failure: null,
  exit: null,
  leftover: false,
  lines: [],
  droppedLines: 0,
  address: null,
  addressNote: null,
  ...over,
});
const exit = (code: number | null, over: Partial<NonNullable<RunStatus["exit"]>> = {}) => ({
  code,
  signal: null,
  byStop: false,
  forced: false,
  ...over,
});

test("AC1 commandText joins words and quotes words with a space or quote", () => {
  assert.equal(commandText(["npm", "run", "dev"]), "npm run dev");
  assert.equal(commandText(["node", "my file.js"]), 'node "my file.js"');
  assert.match(commandText(["echo", 'a"b']), /^echo ".*"$/);
  assert.equal(commandText([]), "");
});

test("AC1/AC3 stateText for plain states", () => {
  assert.equal(stateText(status()), "Stopped");
  assert.equal(stateText(status({ state: "starting" })), "Starting");
  assert.equal(stateText(status({ state: "running" })), "Running");
  assert.equal(stateText(status({ state: "stopping" })), "Stopping");
});

test("AC6 a failed start names the reason", () => {
  const s = status({ state: "failed", failure: { code: "not-found", message: 'The program "npm" was not found.' } });
  assert.equal(stateText(s), 'Failed to start: The program "npm" was not found.');
});

test("AC7 exit sentences", () => {
  assert.equal(stateText(status({ exit: exit(0) })), "Stopped: exited with code 0");
  assert.equal(stateText(status({ exit: exit(3) })), "Stopped/failed: exited with code 3");
  assert.equal(
    stateText(status({ exit: exit(null, { signal: "SIGKILL" }) })),
    "Stopped/failed: ended by signal SIGKILL",
  );
  assert.equal(stateText(status({ exit: exit(null, { signal: "SIGTERM", byStop: true }) })), "Stopped");
});
