import { useEffect, useState } from "react";
import type { ProjectVersionAnswer } from "../shared/api.ts";
import { type VersionLines, versionLines } from "../shared/version.ts";

/** Released, in development and on this PC for one project. It loads on its own, so the page is not slowed down. */
export default function VersionBlock({
  projectId,
  showProblems = false,
}: {
  projectId: string;
  showProblems?: boolean;
}) {
  const [lines, setLines] = useState<VersionLines | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setLines(null);
    fetch(`/api/projects/${encodeURIComponent(projectId)}/version`, { signal: controller.signal, cache: "no-store" })
      .then((res) => res.json() as Promise<ProjectVersionAnswer>)
      .then((body) => {
        if (body.ok) setLines(versionLines(body.version));
      })
      .catch(() => {});
    return () => controller.abort();
  }, [projectId]);

  if (lines === null) return null;
  return (
    <div>
      <div>{lines.released}</div>
      {lines.development !== undefined && <div>{lines.development}</div>}
      <div>{lines.local}</div>
      {lines.warnings.map((w) => (
        <div key={w}>
          <strong>{w}</strong>
        </div>
      ))}
      {lines.notes.map((n) => (
        <div key={n}>{n}</div>
      ))}
      {showProblems && [...new Set(lines.problems)].map((p) => <div key={p}>{p}</div>)}
    </div>
  );
}
