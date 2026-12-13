// #46, ADR 0009: checks one item of a project and hands its real path to the launcher. No HTTP in here.
// The only fs call is lstat on the path that resolveInProject returned; no contents are read, nothing is written.
import fs from "node:fs";
import path from "node:path";
import type { OpenCode } from "../shared/api.ts";
import { isNamespaceFolderName, MAX_OPEN_PATH, openableName } from "../shared/open-rules.ts";
import type { Launcher } from "./open-launcher.ts";
import { normalizeRelative, PathRefusedError } from "./project-path.ts";
import { isProjectId, type Registry, type RegistryFailure } from "./registry.ts";

export type OpenOutcome =
  | { kind: "opened"; name: string }
  | { kind: "registry"; state: RegistryFailure }
  | { kind: "project-missing" }
  | { kind: "not-supported" }
  | { kind: "error"; status: 400 | 404 | 409 | 500; code: OpenCode; message: string };

export const err = (status: 400 | 404 | 409 | 500, code: OpenCode, message: string): OpenOutcome => ({
  kind: "error",
  status,
  code,
  message,
});
const TYPE_REFUSED = err(400, "type-refused", "This file type cannot be opened from here.");
const MISSING = err(404, "missing", "That file no longer exists.");
const FAILED = err(500, "failed", "The item could not be opened.");
const GONE = new Set(["ENOENT", "ENOTDIR", "ENAMETOOLONG"]);

export interface CheckedItem {
  last: string;
  real: string;
  realRoot: string;
  stat: fs.Stats;
}

/** Registry, project, path containment and lstat: the checks every open action shares (#46, #92). */
export async function checkProjectItem(
  registry: Registry,
  projectId: string,
  rel: string,
): Promise<CheckedItem | OpenOutcome> {
  const state = await registry.reload();
  if (!state.ok) return { kind: "registry", state };
  if (!isProjectId(projectId)) return { kind: "project-missing" };
  const project = state.projects.find((p) => p.id === projectId);
  if (!project) return { kind: "project-missing" };
  if (!project.folderState.found) {
    return err(409, "folder-missing", "The folder of this project was not found. Check the project list.");
  }
  if (rel.length > MAX_OPEN_PATH) {
    return err(400, "too-long", "That path is too long to open (over 4,096 characters).");
  }
  let segments: string[];
  try {
    segments = normalizeRelative(rel);
  } catch (e) {
    if (e instanceof PathRefusedError) return err(400, "refused", e.message);
    return FAILED;
  }
  const last = segments[segments.length - 1];
  if (last === undefined) return err(400, "invalid", "The request is not valid.");

  let real: string;
  let realRoot: string;
  try {
    real = await registry.resolveInProject(projectId, rel);
    realRoot = await registry.resolveInProject(projectId, "");
  } catch (e) {
    if (e instanceof PathRefusedError) {
      if (e.reason === "check-failed") return FAILED;
      if (e.reason === "folder-not-found") {
        return err(409, "folder-missing", "The folder of this project was not found. Check the project list.");
      }
      if (e.reason === "unknown-project") return { kind: "project-missing" };
      if (e.reason === "registry-invalid") return FAILED;
      return err(400, "refused", e.message);
    }
    return FAILED;
  }

  let st: fs.Stats;
  try {
    st = await fs.promises.lstat(real);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException | undefined)?.code;
    return code !== undefined && GONE.has(code) ? MISSING : FAILED;
  }

  return { last, real, realRoot, stat: st };
}

export async function openProjectItem(
  registry: Registry,
  launcher: Launcher,
  projectId: string,
  rel: string,
): Promise<OpenOutcome> {
  const checked = await checkProjectItem(registry, projectId, rel);
  if ("kind" in checked) return checked;
  const { last, real, realRoot, stat: st } = checked;

  // A shell namespace folder (x.{GUID}) would open something other than a folder.
  const below = path.relative(realRoot, real).split(path.sep).filter(Boolean);
  if (below.some(isNamespaceFolderName)) return TYPE_REFUSED;
  if (st.isDirectory()) {
    // allowed
  } else if (st.isFile()) {
    if (!openableName(last) || !openableName(path.basename(real))) return TYPE_REFUSED;
  } else {
    return TYPE_REFUSED;
  }

  if (!launcher.supported) return { kind: "not-supported" };
  let outcome: Awaited<ReturnType<Launcher["open"]>>;
  try {
    outcome = await launcher.open(real);
  } catch {
    return FAILED;
  }
  console.log(`Open: ${outcome.kind}`);
  switch (outcome.kind) {
    case "opened":
      return { kind: "opened", name: last };
    case "busy":
      return err(409, "busy", "Still opening the last item. Try again in a moment.");
    case "missing":
      return MISSING;
    case "no-app":
      return err(409, "no-app", "No program is set to open this type on this PC.");
    case "cancelled":
      return err(409, "cancelled", "Opening was cancelled.");
    default:
      return FAILED;
  }
}
