// The time limits of `npm run test:perf` (#130) and the report of the measured values. All in milliseconds.
// The numbers come from earlier requirements and tests; they are not raised to make a run pass.

export const PERF_LIMITS = {
  registryLoadMs: 100, // 100 projects (#4)
  cleanupMs: 5000, // cleanup of 5,000 messages, 4,000 removable (#129)
  eventLoopP99Ms: 300, // during an automatic backup of 5,000 files (#68)
  presenceMs: 1000, // 200 stale and 50 live presence files (#118)
  listMs: 2000, // list of 10,000 messages (#110)
  pollAnswerMs: 2000, // a write answering a waiting poll (#112)
} as const;

/** Limits added after #130. */
export const ADDED_PERF_LIMITS = {
  listenBacklogMs: 2000, // one listen on 5,000 messages with 1,000 waiting tasks (#128)
  messagesPageMs: 2000, // one Messages page of 5,000 messages of about 1 KB (#121)
} as const;

export interface Measurement {
  name: string;
  /** NaN when the measurement did not happen. */
  value: number;
  limit: number;
}

/** One line per value with its limit. `ok` is false without measurements or with a value not under its limit. */
export function perfReport(measurements: Measurement[]): { ok: boolean; lines: string[] } {
  const passed = (m: Measurement) => Number.isFinite(m.value) && m.value < m.limit;
  return {
    ok: measurements.length > 0 && measurements.every(passed),
    lines: measurements.map((m) => {
      const value = Number.isFinite(m.value) ? `${Math.round(m.value)} ms` : "not measured";
      return `${passed(m) ? "ok  " : "FAIL"} ${m.name}: ${value} (limit ${m.limit} ms)`;
    }),
  };
}
