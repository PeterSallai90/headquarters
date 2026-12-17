// #99: "On this PC": the version file of the registered folder and its current branch. Read only (ADR 0003, ADR 0007 rule 9).
import fs from "node:fs";
import type { VersionAnswer } from "../../shared/api.ts";
import { parseGodotVersion, parsePackageVersion } from "../../shared/version.ts";
import { checkClone, gitReadArgs } from "../git-read.ts";
import type { GhRunner } from "../github/gh.ts";
import { PathRefusedError } from "../project-path.ts";
import { BRANCH_RE, type Registry } from "../registry.ts";

const MAX_FILE_BYTES = 1024 * 1024;
const unknown = (problem: string): VersionAnswer["local"] => ({ state: "unknown", problem });

/** The text of a regular file of the project: undefined when it does not exist, null when it cannot be read. */
async function readProjectFile(registry: Registry, id: string, rel: string): Promise<string | undefined | null> {
  const file = await registry.resolveInProject(id, rel);
  let st: fs.Stats;
  try {
    st = await fs.promises.lstat(file);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR" ? undefined : null;
  }
  if (!st.isFile() || st.size > MAX_FILE_BYTES) return null;
  try {
    return await fs.promises.readFile(file, "utf8");
  } catch {
    return null;
  }
}

type Branch = { branch: string | null; problem?: string };

async function readBranch(git: GhRunner, root: string): Promise<Branch> {
  const clone = await checkClone(git, root);
  if (clone === "not-a-repo")
    return { branch: null, problem: "The branch could not be read (the folder is not a git repository)." };
  if (clone === "git-missing") return { branch: null, problem: "The branch could not be read (git is not installed)." };
  if (clone !== "ok") return { branch: null, problem: "The branch could not be read (git did not answer)." };
  const out = await git([...gitReadArgs(root), "branch", "--show-current"], { timeoutMs: 15_000 });
  if (out.kind !== "done" || out.exitCode !== 0)
    return { branch: null, problem: "The branch could not be read (git did not answer)." };
  const name = out.stdout.trim();
  if (name === "") return { branch: null };
  if (name.length > 200 || !BRANCH_RE.test(name))
    return { branch: null, problem: "The branch could not be read (its name is not a usual branch name)." };
  return { branch: name };
}

export async function readLocalVersion(registry: Registry, git: GhRunner, id: string): Promise<VersionAnswer["local"]> {
  try {
    const root = await registry.resolveInProject(id, ".");
    let text = await readProjectFile(registry, id, "game/project.godot");
    let parse = parseGodotVersion;
    if (text === undefined) {
      text = await readProjectFile(registry, id, "package.json");
      parse = parsePackageVersion;
    }
    if (text === undefined) return unknown("No version file (game/project.godot or package.json) was found.");
    if (text === null) return unknown("The version file could not be read.");
    const r = parse(text);
    if (!r.ok) return unknown(`On this PC: ${r.message}`);
    const b = await readBranch(git, root);
    return { state: "version", version: r.version, ...b };
  } catch (e) {
    if (e instanceof PathRefusedError) {
      if (e.reason === "folder-not-found") return unknown("The project folder was not found.");
      if (e.reason === "through-link") return unknown("The version file is a link out of the project folder.");
      return unknown("The version file could not be checked.");
    }
    return unknown("The local version could not be read.");
  }
}
