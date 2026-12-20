import { useEffect, useState } from "react";
import type { ProjectList as ProjectListAnswer } from "../shared/api.ts";
import BackupPanel from "./BackupPanel.tsx";
import { Link } from "./router.tsx";
import ScanPanel from "./ScanPanel.tsx";
import VersionBlock from "./VersionBlock.tsx";

type Load = { state: "loading" } | { state: "failed" } | { state: "done"; list: ProjectListAnswer };

export default function ProjectList() {
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [reload, setReload] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reload re-fetches the list after projects were added
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/projects", { signal: controller.signal, cache: "no-store" })
      .then((res) => res.json() as Promise<ProjectListAnswer>)
      .then((list) => setLoad({ state: "done", list }))
      .catch(() => {
        if (!controller.signal.aborted) setLoad({ state: "failed" });
      });
    return () => controller.abort();
  }, [reload]);

  if (load.state === "failed") return <div>Could not load the project list.</div>;
  if (load.state === "loading") return null;
  const { list } = load;
  const lines = list.notices ?? [];
  return (
    <>
      <div>{list.message}</div>
      {(list.problems ?? []).map((line, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a static list of text lines
        <p key={i}>{line}</p>
      ))}
      {lines.length > 0 && (
        <ul>
          {lines.map((line, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a static list of text lines
            <li key={i}>{line}</li>
          ))}
        </ul>
      )}
      {list.ok && list.projects.length === 0 && list.canAdd !== false && (
        <>
          <p>No projects yet</p>
          <ScanPanel onShowList={() => setReload((n) => n + 1)} />
          <p>Or add your projects by hand to the local project list file, then reload this page.</p>
        </>
      )}
      {list.canAdd === false && <p>Fix config/local/projects.json first</p>}
      {list.ok && list.projects.length > 0 && (
        <ul>
          {list.projects.map((p) => (
            <li key={p.id}>
              <Link to={`/projects/${encodeURIComponent(p.id)}`}>{p.name}</Link> <span>{p.repo}</span>{" "}
              <span>{p.folderFound ? "folder found" : "folder not found"}</span>
              <VersionBlock projectId={p.id} />
            </li>
          ))}
        </ul>
      )}
      {list.ok && list.projects.length > 0 && <BackupPanel />}
    </>
  );
}
