import { useCallback, useEffect, useRef, useState } from "react";
import type { GithubError, IssueItem, IssuesAnswer } from "../shared/api.ts";
import { safeGithubUrl } from "./github-url.ts";

type Load =
  | { state: "loading" }
  | { state: "error"; message: string }
  | { state: "done"; issues: IssueItem[]; hasMore: boolean };

const GENERIC = "Could not load the issues.";

export default function IssueList({ projectId }: { projectId: string }) {
  const [label, setLabel] = useState("");
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [labels, setLabels] = useState<string[]>([]);
  const controller = useRef<AbortController | null>(null);

  const fetchIssues = useCallback(
    (wanted: string) => {
      controller.current?.abort();
      const ctl = new AbortController();
      controller.current = ctl;
      setLoad({ state: "loading" });
      const query = wanted ? `?${new URLSearchParams({ label: wanted }).toString()}` : "";
      fetch(`/api/projects/${encodeURIComponent(projectId)}/issues${query}`, { signal: ctl.signal, cache: "no-store" })
        .then(async (res) => {
          const body = (await res.json()) as IssuesAnswer | GithubError;
          if (ctl.signal.aborted) return;
          if (!res.ok || !body.ok) {
            const message = "message" in body && typeof body.message === "string" ? body.message : GENERIC;
            setLoad({ state: "error", message });
            return;
          }
          if (!wanted) setLabels([...new Set(body.issues.flatMap((i) => i.labels))].sort());
          setLoad({ state: "done", issues: body.issues, hasMore: body.hasMore });
        })
        .catch(() => {
          if (!ctl.signal.aborted) setLoad({ state: "error", message: GENERIC });
        });
    },
    [projectId],
  );

  useEffect(() => {
    fetchIssues(label);
    return () => controller.current?.abort();
  }, [fetchIssues, label]);

  const options = label && !labels.includes(label) ? [...labels, label] : labels;
  return (
    <div>
      <label>
        Label{" "}
        <select aria-label="Label" value={label} onChange={(e) => setLabel(e.target.value)}>
          <option value="">All labels</option>
          {options.map((l) => (
            <option key={l} value={l}>
              {l}
            </option>
          ))}
        </select>
      </label>{" "}
      <button type="button" onClick={() => fetchIssues(label)}>
        Refresh
      </button>
      {load.state === "loading" && <p>Loading issues...</p>}
      {load.state === "error" && (
        <div>
          <p>{load.message}</p>
          <button type="button" onClick={() => fetchIssues(label)}>
            Try again
          </button>
        </div>
      )}
      {load.state === "done" && load.issues.length === 0 && <p>No open issues</p>}
      {load.state === "done" && load.issues.length > 0 && (
        <ul>
          {load.issues.map((i) => {
            const href = safeGithubUrl(i.url);
            return (
              <li key={i.number}>
                <span>
                  #{i.number} {i.title}
                </span>
                {i.labels.map((l) => (
                  <span key={l}> [{l}]</span>
                ))}
                {i.milestone !== null && <span> Milestone: {i.milestone}</span>}{" "}
                {href && (
                  <a href={href} target="_blank" rel="noopener noreferrer">
                    Open on GitHub
                  </a>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {load.state === "done" && load.hasMore && <p>Showing the first 100</p>}
    </div>
  );
}
