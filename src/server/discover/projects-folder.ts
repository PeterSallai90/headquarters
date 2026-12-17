// The projects folder setting (ADR 0007 rules 24 to 27): where "Find projects" looks. The saved value, or the folder
// that holds Headquarters' own folder, worked out at run time. The path may be shown on Settings only.
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { ProjectsFolderAnswer } from "../../shared/api.ts";
import type { SettingsStore } from "../settings.ts";

export interface ResolvedProjectsFolder extends ProjectsFolderAnswer {
  /** The real path when the folder exists; never leaves the server. */
  real: string | null;
}

const realpath = promisify(fs.realpath.native);

async function realDirectory(p: string): Promise<string | null> {
  try {
    const real = await realpath(p);
    return (await fs.promises.stat(real)).isDirectory() ? real : null;
  } catch {
    return null;
  }
}

/** The saved folder or the default, and whether it exists (rule 25). */
export async function resolveProjectsFolder(
  settings: SettingsStore,
  defaultFolder: string,
): Promise<ResolvedProjectsFolder> {
  const saved = (await settings.read()).projectsFolder;
  const shown = saved ?? defaultFolder;
  const real = await realDirectory(shown);
  return { path: shown, isDefault: saved === null, found: real !== null, real };
}

export type FolderCheck =
  | { ok: true; real: string }
  | { ok: false; code: "invalid" | "path-refused" | "not-found" | "not-a-folder"; message: string };

// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are exactly what is refused
const CONTROL = /[\u0000-\u001f\u007f]/;

/**
 * What may be saved (rule 26): a full drive-letter path on Windows (an absolute path elsewhere) of an existing
 * folder. UNC and device paths are refused, so a scan never contacts a network share. The result is the real path.
 * Messages never repeat the typed path.
 */
export async function checkProjectsFolder(
  text: string,
  platform: NodeJS.Platform = process.platform,
): Promise<FolderCheck> {
  const refuse = (code: "invalid" | "path-refused" | "not-found" | "not-a-folder", message: string): FolderCheck => ({
    ok: false,
    code,
    message,
  });
  if (text === "" || text.length > 1024 || CONTROL.test(text)) {
    return refuse("invalid", "Enter the full path of a folder.");
  }
  const fullPath = platform === "win32" ? /^[A-Za-z]:[\\/]/.test(text) : path.posix.isAbsolute(text);
  if (!fullPath)
    return refuse("path-refused", "Enter the full path of a folder, for example one that starts with a drive letter.");
  let real: string;
  try {
    real = await realpath(text);
  } catch {
    return refuse("not-found", "That folder was not found.");
  }
  // A drive letter can point to a network share; its real path then starts with two separators.
  if (platform === "win32" && !/^[A-Za-z]:[\\/]/.test(real)) {
    return refuse("path-refused", "Network folders cannot be used as the projects folder.");
  }
  try {
    if (!(await fs.promises.stat(real)).isDirectory()) return refuse("not-a-folder", "That is not a folder.");
  } catch {
    return refuse("not-found", "That folder was not found.");
  }
  return { ok: true, real };
}
