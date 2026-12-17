// #48, ADR 0012 rules 1 and 4: checks the registry, the project and its folder, then hands a ready
// command to the manager. The command comes only from the registry; nothing here comes from the request.
import fs from "node:fs";
import type { RunAnswer, RunOpens, RunStatus } from "../../shared/api.ts";
import { isProjectId, type RegisteredProject, type Registry, toStatus } from "../registry.ts";
import type { RunManager } from "./manager.ts";
import { type ProgramContext, realProgramContext, resolveProgram } from "./program.ts";

/** `not-found` is the plain "Project not found" 404 of ADR 0004; everything else is a JSON answer. */
export type ProjectRunResult = { kind: "not-found" } | { kind: "answer"; status: 200 | 409; body: RunAnswer };

const NOT_COMMAND: RunAnswer = { ok: false, code: "not-command", message: "This project has no command to run." };
const answer = (body: RunAnswer, status: 200 | 409 = 200): ProjectRunResult => ({ kind: "answer", status, body });
const NO_RUN: RunAnswer = { ok: false, code: "no-run", message: "No way to run set" };
const ACTIVE = ["starting", "running", "stopping"];

type Loaded =
  | { kind: "result"; result: ProjectRunResult }
  | { kind: "project"; project: RegisteredProject & { run: { command: string[]; opens: RunOpens } } };

async function loadProject(registry: Registry, id: string): Promise<Loaded> {
  const state = await registry.reload();
  if (!state.ok) {
    const st = toStatus(state);
    return {
      kind: "result",
      result: answer({ ok: false, code: "registry", message: st.message, problems: st.problems }),
    };
  }
  const project = state.projects.find((p) => p.id === id);
  if (!project) return { kind: "result", result: { kind: "not-found" } };
  if (!project.run) return { kind: "result", result: answer(NO_RUN) };
  if (!("command" in project.run)) return { kind: "result", result: answer(NOT_COMMAND) };
  return { kind: "project", project: project as RegisteredProject & { run: { command: string[]; opens: RunOpens } } };
}

/**
 * A project without a `run` entry never touches the manager (#96, criterion 19): asked first, before any
 * manager call. A project that is not in the list, or an invalid registry, is left to the checks that follow.
 */
async function withoutRun(registry: Registry, id: string): Promise<ProjectRunResult | null> {
  const state = await registry.reload();
  if (!state.ok) return null;
  const project = state.projects.find((p) => p.id === id);
  return project && !project.run ? answer(NO_RUN) : null;
}

/** The status of a project's run. A run that exists answers even if the registry changed meanwhile. */
export async function projectRunStatus(registry: Registry, manager: RunManager, id: string): Promise<ProjectRunResult> {
  if (!isProjectId(id)) return { kind: "not-found" };
  const none = await withoutRun(registry, id);
  if (none) return none;
  const live = manager.status(id);
  if (live.runId !== null) return answer(live);
  const loaded = await loadProject(registry, id);
  if (loaded.kind === "result") return loaded.result;
  return answer({ ...live, command: [...loaded.project.run.command], opens: loaded.project.run.opens });
}

async function realFolder(registry: Registry, id: string): Promise<string | null> {
  try {
    const real = await registry.resolveInProject(id, "");
    return (await fs.promises.stat(real)).isDirectory() ? real : null;
  } catch {
    return null;
  }
}

/** Starts the registered command in the project folder. Never starts a second process for a project. */
export async function startProjectRun(
  registry: Registry,
  manager: RunManager,
  id: string,
  context: ProgramContext = realProgramContext(),
): Promise<ProjectRunResult> {
  if (!isProjectId(id)) return { kind: "not-found" };
  const none = await withoutRun(registry, id);
  if (none) return none;
  const current = manager.status(id);
  if (current.state === "stopping") {
    return answer({ ok: false, code: "busy", message: "The command is still stopping. Try again in a moment." }, 409);
  }
  if (ACTIVE.includes(current.state)) return answer(current);
  const loaded = await loadProject(registry, id);
  if (loaded.kind === "result") return loaded.result;
  const cwd = await realFolder(registry, id);
  if (cwd === null) {
    return answer(
      { ok: false, code: "folder-missing", message: "The project folder was not found, so nothing was started." },
      409,
    );
  }
  const words = loaded.project.run.command;
  const program = resolveProgram(words, context);
  if (!program.ok) return answer({ ok: false, code: program.code, message: program.message }, 409);
  // The slot is claimed inside the manager before its first await.
  const status: RunStatus = await manager.start(id, {
    command: [program.file, ...program.args],
    cwd,
    display: words,
    opens: loaded.project.run.opens,
  });
  return answer(status);
}

/** Stops the run of a project. Without a run nothing happens and the answer is the plain status. */
export async function stopProjectRun(registry: Registry, manager: RunManager, id: string): Promise<ProjectRunResult> {
  if (!isProjectId(id)) return { kind: "not-found" };
  const none = await withoutRun(registry, id);
  if (none) return none;
  if (manager.status(id).runId === null) return projectRunStatus(registry, manager, id);
  return answer(await manager.stop(id));
}
