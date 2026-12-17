import { useEffect, useState } from "react";
import type { DecisionsAnswer, ProjectAnswer, RunKind } from "../shared/api.ts";
import IssueList from "./IssueList.tsx";
import NewIssue from "./NewIssue.tsx";
import PullList from "./PullList.tsx";
import RunArea from "./RunArea.tsx";
import { Link } from "./router.tsx";
import VersionBlock from "./VersionBlock.tsx";

type Load =
  | { state: "loading" }
  | { state: "failed" }
  | { state: "missing" }
  | { state: "done"; answer: ProjectAnswer };

const RUN_TEXT: Record<RunKind, string> = {
  url: "opens a link",
  command: "starts a command",
  none: "not set up",
};

export default function ProjectHome({ id }: { id: string }) {
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [waitingCount, setWaitingCount] = useState<number | null>(null);
  const [writing, setWriting] = useState(false);
  // Bumped after a new issue, so the list below loads again.
  const [listKey, setListKey] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoad({ state: "loading" });
    fetch(`/api/projects/${encodeURIComponent(id)}`, { signal: controller.signal, cache: "no-store" })
      .then(async (res) => {
        if (res.status === 404) return setLoad({ state: "missing" });
        setLoad({ state: "done", answer: (await res.json()) as ProjectAnswer });
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoad({ state: "failed" });
      });
    return () => controller.abort();
  }, [id]);

  // The count of waiting decisions is a bonus: any failure here is ignored.
  useEffect(() => {
    const controller = new AbortController();
    setWaitingCount(null);
    fetch("/api/decisions", { signal: controller.signal, cache: "no-store" })
      .then(async (res) => {
        const body = (await res.json()) as DecisionsAnswer;
        if (!res.ok || !body.ok || !Array.isArray(body.projects)) return;
        const mine = body.projects.find((p) => p.id === id);
        if (mine?.ok === true && typeof mine.waitingCount === "number") setWaitingCount(mine.waitingCount);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [id]);

  const back = <Link to="/">Back to all projects</Link>;
  if (load.state === "loading") return null;
  if (load.state === "failed") {
    return (
      <div>
        <div>Could not load the project.</div>
        {back}
      </div>
    );
  }
  if (load.state === "missing") {
    return (
      <div>
        <div>Project not found</div>
        {back}
      </div>
    );
  }
  const a = load.answer;
  if (!a.ok) {
    return (
      <div>
        <div>{a.message}</div>
        <ul>
          {a.problems.map((line, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a static list of text lines
            <li key={i}>{line}</li>
          ))}
        </ul>
        {back}
      </div>
    );
  }
  const p = a.project;
  return (
    <div>
      <h2>{p.name}</h2>
      <VersionBlock projectId={p.id} showProblems />
      <p>
        Repository:{" "}
        <a href={`https://github.com/${p.repo}`} target="_blank" rel="noopener noreferrer">
          {p.repo}
        </a>
      </p>
      <p>Folder: {p.folderFound ? "folder found" : "folder not found"}</p>
      <p>How it runs: {RUN_TEXT[p.runKind]}</p>
      <p>
        <Link to={`/restore?project=${encodeURIComponent(p.id)}`}>Restore files from a backup</Link>
      </p>
      <section>
        <h3>Issues and pull requests</h3>
        {waitingCount !== null && waitingCount > 0 && (
          <p>
            {waitingCount} {waitingCount === 1 ? "decision" : "decisions"} waiting
          </p>
        )}
        {writing ? (
          <NewIssue
            projectId={p.id}
            repo={p.repo}
            onClose={() => setWriting(false)}
            onCreated={() => setListKey((k) => k + 1)}
          />
        ) : (
          <p>
            <button type="button" disabled={p.repo === ""} onClick={() => setWriting(true)}>
              New issue
            </button>
            {p.repo === "" && <span> This project has no GitHub repo registered</span>}
          </p>
        )}
        <h4>Issues</h4>
        <IssueList key={listKey} projectId={p.id} />
        <h4>Pull requests</h4>
        <PullList projectId={p.id} />
      </section>
      <section>
        <h3>Files</h3>
        <p>
          <Link to={`/projects/${encodeURIComponent(p.id)}/files`}>Files</Link>
        </p>
      </section>
      <RunArea projectId={p.id} run={a.run} runKind={p.runKind} />
      {back}
    </div>
  );
}
