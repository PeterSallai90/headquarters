// #47 / ADR 0011 rules 7 and 9: at most one outbound check per project and address per window; the
// result (a success or a failure) is kept in memory, and a failed check writes one short log line.
import type { LinkCheck } from "../../shared/api.ts";

export interface LinkChecker {
  get(projectId: string, url: string): Promise<LinkCheck>;
}

export function createLinkChecker(o: {
  check: (url: string) => Promise<LinkCheck>;
  now: () => number;
  windowMs?: number;
  log?: (line: string) => void;
}): LinkChecker {
  const windowMs = o.windowMs ?? 30_000;
  const entries = new Map<string, { startedAt: number; promise: Promise<LinkCheck> }>();
  return {
    get(projectId, url) {
      const now = o.now();
      for (const [key, e] of entries) if (now - e.startedAt >= windowMs) entries.delete(key);
      const key = `${projectId}\n${url}`;
      const kept = entries.get(key);
      if (kept) return kept.promise;
      // Stored before the first await, so a second request during the check shares it.
      const promise = o.check(url).then(
        (result) => {
          if (result.state === "failed") {
            // Never the address, the host or an error message: only the project id and the reason.
            o.log?.(
              `Link check failed: ${projectId} ${result.reason}${result.status === null ? "" : ` ${result.status}`}`,
            );
          }
          return result;
        },
        (): LinkCheck => {
          o.log?.(`Link check failed: ${projectId} network`);
          return { state: "failed", reason: "network", status: null };
        },
      );
      entries.set(key, { startedAt: now, promise });
      return promise;
    },
  };
}
