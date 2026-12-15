import type { RunDetail, RunKind } from "../shared/api.ts";
import RunCommand from "./RunCommand.tsx";
import RunLink from "./RunLink.tsx";

/** The "Run" area of the project home. A command project gets the start and stop controls (#48). */
export default function RunArea({ projectId, run, runKind }: { projectId: string; run?: RunDetail; runKind: RunKind }) {
  const kind = run?.kind ?? runKind;
  return (
    <section>
      <h3>Run</h3>
      {kind === "url" && <RunLink projectId={projectId} url={run?.kind === "url" ? run.url : ""} />}
      {kind === "command" && <RunCommand projectId={projectId} />}
      {kind === "none" && <p>No way to run this project is set up yet</p>}
    </section>
  );
}
