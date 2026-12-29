// #130 AC 6 and 9: the wall-clock limits are measured by `npm run test:perf`, not by `npm run check`.
// Interface for scripts/perf-report.ts:
//   PERF_LIMITS = { registryLoadMs: 100, cleanupMs: 5000, eventLoopP99Ms: 300,
//                   presenceMs: 1000, listMs: 2000, pollAnswerMs: 2000 }
// (presence with 200 stale and 50 live files; list of 10,000 messages; a write answering a waiting poll)
//   perfReport([{ name, value, limit }]) -> { ok: boolean, lines: string[] }   values and limits in ms
// The command exits non-zero when `ok` is false.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const root = path.join(import.meta.dirname, "..", "..");
const text = (file: string) => fs.readFileSync(path.join(root, file), "utf8");

interface Report {
  PERF_LIMITS: Record<string, number>;
  perfReport(m: { name: string; value: number; limit: number }[]): { ok: boolean; lines: string[] };
}
const load = (): Promise<Report> => import(pathToFileURL(path.join(root, "scripts", "perf-report.ts")).href);

test("#130 AC6 package.json has the command npm run test:perf", () => {
  assert.equal(typeof JSON.parse(text("package.json")).scripts["test:perf"], "string");
});

test("#130 AC6 npm run check does not run the time measurements", () => {
  const parts = /DEFAULT_PARTS = \[(.*)\];/.exec(text("scripts/check.ts"))?.[1] ?? "";
  assert.equal(parts, '"lint", "typecheck", "test:node", "test:ui"');
});

test("#130 AC6 the command is documented next to the other check commands", () => {
  assert.match(text("docs/dev-setup.md"), /npm run test:perf/);
});

test("#130 AC6/AC9 the six limits keep their values", async () => {
  const { PERF_LIMITS } = await load();
  assert.deepEqual(PERF_LIMITS, {
    registryLoadMs: 100,
    cleanupMs: 5000,
    eventLoopP99Ms: 300,
    presenceMs: 1000,
    listMs: 2000,
    pollAnswerMs: 2000,
  });
});

test("#130 AC6 every measured value is printed with its limit", async () => {
  const { perfReport } = await load();
  const r = perfReport([
    { name: "registry", value: 42, limit: 100 },
    { name: "cleanup", value: 2204, limit: 5000 },
    { name: "event loop p99", value: 17, limit: 300 },
  ]);
  assert.equal(r.ok, true);
  const out = r.lines.join("\n");
  for (const part of ["registry", "42", "100", "cleanup", "2204", "5000", "event loop p99", "17", "300"]) {
    assert.ok(out.includes(part), `${part} missing in: ${out}`);
  }
});

test("#130 AC6 one value at or over its limit fails the command and the others are still printed", async () => {
  const { perfReport } = await load();
  for (const value of [100, 170]) {
    const r = perfReport([
      { name: "registry", value, limit: 100 },
      { name: "cleanup", value: 2204, limit: 5000 },
    ]);
    assert.equal(r.ok, false, String(value));
    assert.match(r.lines.join("\n"), /2204/);
  }
});

test("#130 AC6 a measurement that did not happen is not a pass", async () => {
  const { perfReport } = await load();
  assert.equal(perfReport([]).ok, false);
  assert.equal(perfReport([{ name: "registry", value: Number.NaN, limit: 100 }]).ok, false);
});

test("#121 AC5 npm run test:perf measures a Messages page of 5,000 messages against 2 seconds", async () => {
  const { ADDED_PERF_LIMITS } = (await load()) as unknown as { ADDED_PERF_LIMITS: Record<string, number> };
  assert.equal(ADDED_PERF_LIMITS.messagesPageMs, 2000);
  assert.match(text("scripts/perf.ts"), /\["messagesPageMs",/);
});
