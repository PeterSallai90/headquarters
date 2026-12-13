// One write per confirmation (ADR 0006 rule 5). In memory, per app; generic so #43 can reuse it.
import { createHash } from "node:crypto";

export type ConfirmState = "sending" | "unknown" | "failed" | "done";
export interface Entry<A> {
  fingerprint: string;
  state: ConfirmState;
  /** When the first attempt that may have written something started (look-ups use it). */
  firstAttemptAt: Date;
  answer?: A;
}
export type Claim<A> =
  | { kind: "new" | "retry" | "lookup"; firstAttemptAt: Date }
  | { kind: "in-progress" | "mismatch" }
  | { kind: "replay"; answer: A }
  /** A done entry whose answer is resumable (a step failed): only the missing steps run again. */
  | { kind: "resume"; answer: A };

export const MAX_ENTRIES = 500;

export function fingerprintOf(parts: readonly unknown[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

export interface ConfirmationStore<A> {
  /** Synchronous on purpose: two requests cannot both pass it. */
  claim(id: string, fingerprint: string, now: Date, resumable?: (answer: A) => boolean): Claim<A>;
  /** Records how an attempt ended. "done" keeps the answer for replays. */
  finish(id: string, state: Exclude<ConfirmState, "sending">, answer?: A): void;
}

export function createConfirmationStore<A>(): ConfirmationStore<A> {
  const entries = new Map<string, Entry<A>>();

  function evict(): void {
    // Map keeps insertion order: the oldest entry that is not being sent goes first.
    for (const [key, e] of entries) {
      if (entries.size < MAX_ENTRIES) return;
      if (e.state !== "sending") entries.delete(key);
    }
  }

  return {
    claim(id, fingerprint, now, resumable) {
      const e = entries.get(id);
      if (!e) {
        evict();
        entries.set(id, { fingerprint, state: "sending", firstAttemptAt: now });
        return { kind: "new", firstAttemptAt: now };
      }
      if (e.fingerprint !== fingerprint) return { kind: "mismatch" };
      if (e.state === "sending") return { kind: "in-progress" };
      if (e.state === "done" && e.answer !== undefined) {
        if (resumable?.(e.answer)) {
          e.state = "sending";
          return { kind: "resume", answer: e.answer };
        }
        return { kind: "replay", answer: e.answer };
      }
      if (e.state === "unknown") {
        e.state = "sending";
        return { kind: "lookup", firstAttemptAt: e.firstAttemptAt };
      }
      // "failed": nothing was written, so this is a fresh attempt.
      e.state = "sending";
      e.firstAttemptAt = now;
      return { kind: "retry", firstAttemptAt: now };
    },
    finish(id, state, answer) {
      const e = entries.get(id);
      if (!e) return;
      e.state = state;
      if (answer !== undefined) e.answer = answer;
    },
  };
}
