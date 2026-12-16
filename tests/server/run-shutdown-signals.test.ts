// #48 AC10: a second SIGHUP during a shutdown does not close the server twice.
// Run: node --test tests/server/run-shutdown-signals.test.ts
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { installShutdown } from "../../src/server/run/shutdown.ts";

test("AC10 a second SIGHUP while a shutdown is under way is ignored", async () => {
  const proc = new EventEmitter();
  let closes = 0;
  let stops = 0;
  const exits: number[] = [];
  installShutdown({
    runs: {
      stopAll: async () => void stops++,
      killAllSync: () => {},
    },
    close: async () => {
      closes++;
      await new Promise((r) => setTimeout(r, 20));
    },
    proc: proc as never,
    exit: (code) => void exits.push(code),
  });
  proc.emit("SIGHUP");
  proc.emit("SIGHUP");
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(closes, 1);
  assert.equal(stops, 1);
  assert.deepEqual(exits, [0]);
});
