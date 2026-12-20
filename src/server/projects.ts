import type { ProjectAnswer, ProjectList, ProjectSummary, RunDetail, RunKind } from "../shared/api.ts";
import type { RegisteredProject, RegistryState } from "./registry.ts";
import { toStatus } from "./registry.ts";

function runKind(p: RegisteredProject): RunKind {
  if (p.run && "url" in p.run) return "url";
  if (p.run && "command" in p.run) return "command";
  return "none";
}

/** Only these five fields leave the server: no folder, command or url. */
export function toProjectSummary(p: RegisteredProject): ProjectSummary {
  return { id: p.id, name: p.name, repo: p.repo, runKind: runKind(p), folderFound: p.folderState.found };
}

export function toProjectList(s: RegistryState): ProjectList {
  const projects = s.ok ? s.projects.map(toProjectSummary) : [];
  return { ...toStatus(s), projects };
}

/** Built field by field: the address of a link, but never the words of a command. */
export function toRunDetail(p: RegisteredProject): RunDetail {
  if (p.run && "url" in p.run) return { kind: "url", url: p.run.url };
  if (p.run && "command" in p.run) return { kind: "command" };
  return { kind: "none" };
}

/** undefined = no such project. */
export function toProjectAnswer(s: RegistryState, id: string): ProjectAnswer | undefined {
  if (!s.ok) {
    const st = toStatus(s);
    return { ok: false, message: st.message, problems: st.problems };
  }
  const p = s.projects.find((x) => x.id === id);
  return p ? { ok: true, project: toProjectSummary(p), run: toRunDetail(p) } : undefined;
}
