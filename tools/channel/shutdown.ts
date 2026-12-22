// Is the shutdown signal of `relay listen` due (#140, ADR 0014 rules 32 to 34)? The rule and its settings are
// the night guard's own. It is loaded at run time, so a missing or broken night guard cannot break the other
// commands of the channel CLI.

type NightGuard = Pick<typeof import("../night-guard/night-guard.ts"), "now" | "loadSettings" | "check">;

const CONFIRM_MS = 250;

// Returns a function that gives the shutdown time "HH:MM" when the signal is due, else null. Never throws.
// warn is called at most once, when the night guard cannot be loaded or evaluated.
export async function shutdownWatch(
  warn: () => void,
  load: () => Promise<NightGuard> = () => import("../night-guard/night-guard.ts"),
): Promise<() => string | null> {
  let warned = false;
  const fail = (): null => {
    if (!warned) warn();
    warned = true;
    return null;
  };
  let guard: NightGuard;
  try {
    guard = await load();
  } catch {
    fail();
    return () => null;
  }
  const start = performance.now();
  const evaluate = (): string | null => {
    const time = guard.now(performance.now() - start);
    if (Number.isNaN(time.getTime())) throw new Error("invalid time");
    const settings = guard.loadSettings(); // every time, so changed settings count
    const { stage } = guard.check(time, settings);
    return stage === "wrapUp" || stage === "stop" || stage === "late" ? settings.shutdown : null;
  };
  return () => {
    try {
      if (evaluate() === null) return null;
      // Confirm: a settings file that is being saved reads as the defaults for a moment.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, CONFIRM_MS);
      return evaluate();
    } catch {
      return fail();
    }
  };
}
