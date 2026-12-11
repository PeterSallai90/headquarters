import { useCallback, useEffect, useRef, useState } from "react";
import type { GithubError, PullDetailAnswer, PullDetailItem } from "../shared/api.ts";
import { safeGithubUrl } from "./github-url.ts";
import { CHECKS_TEXT, REVIEW_TEXT } from "./PullList.tsx";
import { Link } from "./router.tsx";

type Load =
  | { state: "loading" }
  | { state: "missing" }
  | { state: "error"; message: string }
  | { state: "done"; pull: PullDetailItem };

const GENERIC = "Could not load the pull request.";

export default function PullDetail({ projectId, number }: { projectId: string; number: number }) {
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const controller = useRef<AbortController | null>(null);

  const fetchPull = useCallback(() => {
    controller.current?.abort();
    const ctl = new AbortController();
    controller.current = ctl;
    setLoad({ state: "loading" });
    fetch(`/api/projects/${encodeURIComponent(projectId)}/pulls/${number}`, { signal: ctl.signal, cache: "no-store" })
      .then(async (res) => {
        if (ctl.signal.aborted) return;
        if (res.status === 404) {
          setLoad({ state: "missing" });
          return;
        }
        const body = (await res.json()) as PullDetailAnswer | GithubError;
        if (ctl.signal.aborted) return;
        if (!res.ok || !body.ok) {
          const message = "message" in body && typeof body.message === "string" ? body.message : GENERIC;
          setLoad({ state: "error", message });
          return;
        }
        setLoad({ state: "done", pull: body.pull });
      })
      .catch(() => {
        if (!ctl.signal.aborted) setLoad({ state: "error", message: GENERIC });
      });
  }, [projectId, number]);

  useEffect(() => {
    fetchPull();
    return () => controller.current?.abort();
  }, [fetchPull]);

  const back = <Link to={`/projects/${encodeURIComponent(projectId)}`}>Back to list</Link>;
  if (load.state === "loading") return <p>Loading pull request...</p>;
  if (load.state === "missing") {
    return (
      <div>
        <p>This pull request was not found.</p>
        {back}
      </div>
    );
  }
  if (load.state === "error") {
    return (
      <div>
        <p>{load.message}</p>
        <button type="button" onClick={fetchPull}>
          Try again
        </button>
        <p>{back}</p>
      </div>
    );
  }
  const p = load.pull;
  const href = safeGithubUrl(p.url);
  return (
    <div>
      <h2>
        {p.title} (#{p.number})
      </h2>
      <p>
        {p.state === "draft" && <span>[Draft] </span>}
        {p.state === "merged" && <span>[Merged] </span>}
        <span>{CHECKS_TEXT[p.checks]}</span> <span>{REVIEW_TEXT[p.review]}</span>
      </p>
      <p>
        {p.headBranch} into {p.baseBranch}
      </p>
      <p>
        Author: <span>{p.author}</span>
      </p>
      <p>Created: {p.createdAt}</p>
      <p>Updated: {p.updatedAt}</p>
      {p.mergedAt !== null && <p>Merged: {p.mergedAt}</p>}
      {p.labels.length > 0 && <p>Labels: {p.labels.join(", ")}</p>}
      <p>
        {p.changedFiles} files changed, {p.additions} added, {p.deletions} removed
      </p>
      <h3>Description</h3>
      <pre style={{ whiteSpace: "pre-wrap" }}>{p.body}</pre>
      {p.truncated && <p>Description shortened. Open on GitHub for the rest.</p>}
      <h3>Checks</h3>
      {p.checkRuns.length === 0 ? (
        <p>No checks</p>
      ) : (
        <ul>
          {p.checkRuns.map((c, i) => {
            const link = safeGithubUrl(c.url);
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: check names can repeat
              <li key={i}>
                <span>{c.name}</span> <span>{c.result}</span>
                {link && (
                  <>
                    {" "}
                    <a href={link} target="_blank" rel="noopener noreferrer">
                      Details
                    </a>
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <p>
        {href && (
          <a href={href} target="_blank" rel="noopener noreferrer">
            Open on GitHub
          </a>
        )}{" "}
        {back}
      </p>
    </div>
  );
}
