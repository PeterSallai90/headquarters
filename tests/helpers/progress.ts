// #130 AC 3: waits that fail on work that stopped, not on work that is still advancing. Elapsed time and answered
// polls are not progress.
import { createHook } from "node:async_hooks";

/** No wait lasts longer than this, however the work advances. */
export const CAP_MS = 600_000;

/** Counts the file system calls of this process, for phases that have no counter of their own. */
export function fileCalls(): { count(): number; stop(): void } {
  let n = 0;
  const hook = createHook({
    init(_id, type) {
      if (type === "FSREQPROMISE" || type === "FSREQCALLBACK") n++;
    },
  }).enable();
  return { count: () => n, stop: () => void hook.disable() };
}

/**
 * Waits until `isDone`. Rejects when `progress()` has not changed for `stallMs`, and after 600 s in any case;
 * the message names `what` and the last progress.
 */
export async function waitForProgress(
  isDone: () => boolean | Promise<boolean>,
  progress: () => unknown,
  stallMs: number,
  what: string | (() => string),
): Promise<void> {
  const start = performance.now();
  let changed = start;
  let last: unknown;
  while (!(await isDone())) {
    const value = progress();
    const now = performance.now();
    if (value !== last) {
      last = value;
      changed = now;
    }
    const name = typeof what === "string" ? what : what();
    if (now - changed >= stallMs) throw new Error(`${name}: no progress for ${stallMs / 1000} s (at ${value})`);
    if (now - start >= CAP_MS) throw new Error(`${name}: not finished after ${CAP_MS / 1000} s (at ${value})`);
    await new Promise((r) => setTimeout(r, 25));
  }
}
