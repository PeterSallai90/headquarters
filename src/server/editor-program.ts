// #92, ADR 0010 rule 2: the one rule for the editor program. Run on every save and again before every launch.
// Reads only realpath and stat of the one typed path; writes nothing.
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { EditorCode } from "../shared/api.ts";
import { lastExtension } from "../shared/open-rules.ts";
import { isInside } from "./project-path.ts";

const realpath = promisify(fs.realpath.native);

export type EditorCheck = { ok: true; real: string } | { ok: false; code: EditorCode; message: string };

export interface EditorContext {
  /** Folders the program must not be in: managed projects, Headquarters itself, backup folders. */
  forbiddenFolders: string[];
  platform?: NodeJS.Platform;
}

/** Real file names (lower-case) of programs that run or hand on files instead of showing them. */
const REFUSED_NAMES = (
  "cmd powershell powershell_ise pwsh wscript cscript mshta rundll32 regsvr32 explorer conhost msiexec hh cmstp " +
  "forfiles pcalua scriptrunner msbuild installutil wsl bash node deno bun python pythonw py pyw java javaw ruby " +
  "perl php msedge chrome firefox iexplore brave opera vivaldi"
).split(" ");
export const REFUSED_EDITORS: ReadonlySet<string> = new Set(REFUSED_NAMES.map((n) => `${n}.exe`));

const MAX_LENGTH = 1024;
const fail = (code: EditorCode, message: string): EditorCheck => ({ ok: false, code, message });
const NOT_ABSOLUTE = fail(
  "not-absolute",
  "Enter the full path of the editor program on a local drive, for example C:\\Program Files\\Editor\\editor.exe.",
);
const NOT_FOUND = fail("not-found", "That program was not found.");
const NOT_USABLE = fail("not-found", "That program cannot be used. Choose the program file in its install folder.");
const NOT_EXE = fail("not-exe", "Choose a program file ending in .exe.");
const REFUSED = fail(
  "refused-program",
  "This program runs or passes on files instead of showing them. Choose a text editor.",
);
const INSIDE = fail("inside-folder", "The editor cannot be inside a managed project, Headquarters or a backup folder.");
const FAILED = fail("failed", "The editor could not be saved.");

export async function checkEditorProgram(text: unknown, ctx: EditorContext): Promise<EditorCheck> {
  const platform = ctx.platform ?? process.platform;
  if (typeof text !== "string" || text === "" || text.length > MAX_LENGTH || text.includes("\0")) return NOT_ABSOLUTE;
  if (platform === "win32") {
    // A drive-letter path only: no UNC, \\?\ or \\.\ paths, no ":" after the drive (no alternate data stream).
    if (!/^[A-Za-z]:[\\/]/.test(text) || text.indexOf(":", 2) >= 0) return NOT_ABSOLUTE;
  } else if (!path.isAbsolute(text)) return NOT_ABSOLUTE;
  if (lastExtension(path.basename(text)) !== "exe") return NOT_EXE;

  let real: string;
  let st: fs.Stats;
  try {
    real = await realpath(text);
    st = await fs.promises.stat(real);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") return NOT_FOUND;
    return code === "EACCES" || code === "EPERM" || code === "UNKNOWN" || code === "EINVAL" ? NOT_USABLE : FAILED;
  }
  if (!st.isFile()) return NOT_EXE;
  const name = path.basename(real);
  if (lastExtension(name) !== "exe") return NOT_EXE;
  if (REFUSED_EDITORS.has(name.toLowerCase())) return REFUSED;
  if (ctx.forbiddenFolders.some((f) => isInside(f, real))) return INSIDE;
  return { ok: true, real };
}
