import { useCallback, useEffect, useRef, useState } from "react";
import type { ChecksState, GithubError, PullItem, PullsAnswer, ReviewState } from "../shared/api.ts";
import { Link } from "./router.tsx";

type Load =
  | { state: "loading" }
  | { state: "error"; message: string }
  | { state: "done"; pulls: PullItem[]; hasMore: boolean };

const GENERIC = "Could not load the pull requests.";
export const CHECKS_TEXT: Record<ChecksState, string> = {
  passing: "Checks: passing",
  failing: "Checks: failing",
  pending: "Checks: pending",
  none: "Checks: none",
};
export const REVIEW_TEXT: Record<ReviewState, string> = {
  approved: "Review: approved",
  "changes-requested": "Review: changes requested",
  "review-required": "Review: review required",
  none: "Review: none",
};
const URGENT = new Set(["needs:owner", "needs:decision"]);

/** Open and draft first, then merged; within a group, pull requests that need the owner come first. */
function arrange(pulls: PullItem[]): PullItem[] {
  const rank = (p: PullItem) => (p.state === "merged" ? 2 : 0) + (p.labels.some((l) => URGENT.has(l)) ? 0 : 1);
  return pulls
    .map((p, i) => ({ p, i }))
    .sort((a, b) => rank(a.p) - rank(b.p) || a.i - b.i)
    .map((x) => x.p);
}

export default function PullList({ projectId }: { projectId: string }) {
  const [label, setLabel] = useState("");
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const controller = useRef<AbortController | null>(null);

  const fetchPulls = useCallback(() => {
    controller.current?.abort();
    const ctl = new AbortController();
    controller.current = ctl;
    setLoad({ state: "loading" });
    fetch(`/api/projects/${encodeURIComponent(projectId)}/pulls`, { signal: ctl.signal, cache: "no-store" })
      .then(async (res) => {
        const body = (await res.json()) as PullsAnswer | GithubError;
        if (ctl.signal.aborted) return;
        if (!res.ok || !body.ok) {
          const message = "message" in body && typeof body.message === "string" ? body.message : GENERIC;
          setLoad({ state: "error", message });
          return;
        }
        if (!Array.isArray(body.pulls)) {
          setLoad({ state: "error", message: GENERIC });
          return;
        }
        setLoad({ state: "done", pulls: body.pulls, hasMore: body.hasMore === true });
      })
      .catch(() => {
        if (!ctl.signal.aborted) setLoad({ state: "error", message: GENERIC });
      });
  }, [projectId]);

  useEffect(() => {
    fetchPulls();
    return () => controller.current?.abort();
  }, [fetchPulls]);

  const all = load.state === "done" ? load.pulls : [];
  const labels = [...new Set(all.flatMap((p) => p.labels))].sort();
  const shown = arrange(label ? all.filter((p) => p.labels.includes(label)) : all);
  return (
    <div>
      <label>
        Label{" "}
        <select aria-label="Label" value={label} onChange={(e) => setLabel(e.target.value)}>
          <option value="">All labels</option>
          {labels.map((l) => (
            <option key={l} value={l}>
              {l}
            </option>
          ))}
        </select>
      </label>{" "}
      <button type="button" onClick={fetchPulls}>
        Refresh
      </button>
      {load.state === "loading" && <p>Loading pull requests...</p>}
      {load.state === "error" && (
        <div>
          <p>{load.message}</p>
          <button type="button" onClick={fetchPulls}>
            Try again
          </button>
        </div>
      )}
      {load.state === "done" && shown.length === 0 && <p>No open pull requests</p>}
      {load.state === "done" && shown.length > 0 && (
        <ul>
          {shown.map((p) => (
            <li key={p.number}>
              <Link to={`/projects/${encodeURIComponent(projectId)}/pulls/${p.number}`}>
                #{p.number} {p.title}
              </Link>
              {p.state === "draft" && <span> [Draft]</span>}
              {p.state === "merged" && <span> [Merged]</span>}
              <span> Branch: </span>
              <span>{p.headBranch}</span>
              <span> Author: </span>
              <span>{p.author}</span>
              <span> {CHECKS_TEXT[p.checks]}</span>
              <span> {REVIEW_TEXT[p.review]}</span>
              {p.labels.map((l) => (
                <span key={l}> [{l}]</span>
              ))}
            </li>
          ))}
        </ul>
      )}
      {load.state === "done" && load.hasMore && <p>Showing the first 100 open pull requests</p>}
    </div>
  );
}
