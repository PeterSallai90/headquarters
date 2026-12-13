// The one check of a backup folder (ADR 0007): used by the save route, and later by every backup run.
// Messages are one plain sentence and never contain a path; projects are named by their display name.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { isInside } from "../project-path.ts";
import type { RegistryState } from "../registry.ts";

export type FolderCheckCode =
  | "not-absolute"
  | "not-found"
  | "not-a-folder"
  | "registry-invalid"
  | "inside-project"
  | "contains-project"
  | "inside-headquarters"
  | "contains-headquarters"
  | "overlaps-backup-folder"
  | "overlaps-auto-backup-folder"
  | "not-writable";

export const FOLDER_MESSAGES: Record<FolderCheckCode, (name: string) => string> = {
  "not-absolute": () => "Enter the full path of a folder, for example D:\\HQ-Backups.",
  "not-found": () => "That folder was not found.",
  "not-a-folder": () => "That is a file, not a folder.",
  "registry-invalid": () => "The project list cannot be read, so the folder cannot be checked.",
  "inside-project": (n) => `That folder lies inside the project ${n}.`,
  "contains-project": (n) => `That folder contains the project ${n}.`,
  "inside-headquarters": () => "That folder lies inside Headquarters itself.",
  "contains-headquarters": () => "That folder contains Headquarters itself.",
  "overlaps-backup-folder": () => "That folder overlaps the folder used for the manual backup.",
  "overlaps-auto-backup-folder": () => "That folder overlaps the folder used for the automatic backup.",
  "not-writable": () => "Headquarters cannot write to that folder.",
};

export interface FolderCheckContext {
  registry: RegistryState;
  repoRoot: string;
  /** Folders the checked one must not overlap, each with the refusal code to give. */
  otherFolders: { folder: string; code: FolderCheckCode }[];
}

/**
 * The context of a check of the manual or the automatic backup folder: the other backup folder goes in as the
 * one to avoid (ADR 0007 rule 17). Every call site uses this, so none passes an empty list by mistake.
 */
export function folderContext(
  kind: "manual" | "auto",
  stored: { backupFolder: string | null; autoBackup: { folder: string | null } },
  registry: RegistryState,
  repoRoot: string,
): FolderCheckContext {
  const other: FolderCheckContext["otherFolders"] = [];
  if (kind === "manual" && stored.autoBackup.folder !== null) {
    other.push({ folder: stored.autoBackup.folder, code: "overlaps-auto-backup-folder" });
  }
  if (kind === "auto" && stored.backupFolder !== null) {
    other.push({ folder: stored.backupFolder, code: "overlaps-backup-folder" });
  }
  return { registry, repoRoot, otherFolders: other };
}
export interface FolderCheckOptions {
  probeWrite: boolean;
  /** Tests only: replaces fs stat for the same-drive comparison. */
  stat?: (p: string) => Promise<{ dev: number | bigint }>;
  platform?: NodeJS.Platform;
}
export type FolderCheckResult =
  | { ok: true; real: string; warnings: string[] }
  | { ok: false; code: FolderCheckCode; message: string };

const MAX_LENGTH = 1024;
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are exactly what is refused
const CONTROL = /[\u0000-\u001f\u007f]/;
const realpath = promisify(fs.realpath.native);

/** Lexical rules (step 1). Returns the resolved absolute path or null. Runs before the file system sees the input. */
export function parseFolderInput(input: unknown, platform: NodeJS.Platform = process.platform): string | null {
  if (typeof input !== "string" || input === "" || input.length > MAX_LENGTH || CONTROL.test(input)) return null;
  if (platform === "win32") {
    const drive = /^[A-Za-z]:[\\/]/.test(input);
    const unc = /^\\\\[^\\/?.][^\\/]*\\+[^\\/]+/.test(input);
    if (!drive && !unc) return null;
    return path.win32.resolve(input);
  }
  return input.startsWith("/") ? path.posix.resolve(input) : null;
}

/** The folder browser's rule: a drive letter on Windows, an absolute path elsewhere; never a network (UNC) path. */
export function parseBrowsePath(input: unknown, platform: NodeJS.Platform = process.platform): string | null {
  if (platform === "win32" && !(typeof input === "string" && /^[A-Za-z]:[\\/]/.test(input))) return null;
  return parseFolderInput(input, platform);
}

async function realOrResolved(p: string): Promise<string> {
  try {
    return await realpath(p);
  } catch {
    return path.resolve(p);
  }
}

export async function checkBackupFolder(
  input: unknown,
  ctx: FolderCheckContext,
  opts: FolderCheckOptions,
): Promise<FolderCheckResult> {
  const refuse = (code: FolderCheckCode, name = ""): FolderCheckResult => ({
    ok: false,
    code,
    message: FOLDER_MESSAGES[code](name),
  });
  const abs = parseFolderInput(input, opts.platform);
  if (abs === null) return refuse("not-absolute");
  let real: string;
  try {
    if (!(await fs.promises.stat(abs)).isDirectory()) return refuse("not-a-folder");
    real = await realpath(abs);
  } catch {
    return refuse("not-found");
  }
  if (!ctx.registry.ok) return refuse("registry-invalid");
  const projects = await Promise.all(
    ctx.registry.projects.map(async (p) => ({ name: p.name, folder: p.folder, real: await realOrResolved(p.folder) })),
  );
  for (const p of projects) {
    if (isInside(p.real, real)) return refuse("inside-project", p.name);
    if (isInside(real, p.real)) return refuse("contains-project", p.name);
  }
  const hq = await realOrResolved(ctx.repoRoot);
  if (isInside(hq, real)) return refuse("inside-headquarters");
  if (isInside(real, hq)) return refuse("contains-headquarters");
  for (const other of ctx.otherFolders) {
    const o = await realOrResolved(other.folder);
    if (isInside(o, real) || isInside(real, o)) return refuse(other.code);
  }
  if (opts.probeWrite && !(await probeWrite(real))) return refuse("not-writable");
  return { ok: true, real, warnings: await sameDriveWarnings(projects, real, opts.stat) };
}

async function probeWrite(folder: string): Promise<boolean> {
  const file = path.join(folder, `.headquarters-write-test-${crypto.randomUUID()}`);
  let created = false;
  try {
    const handle = await fs.promises.open(file, "wx");
    created = true;
    try {
      await handle.write("x");
    } finally {
      await handle.close();
    }
    await fs.promises.unlink(file);
    return true;
  } catch {
    if (created) await fs.promises.unlink(file).catch(() => {});
    return false;
  }
}

async function sameDriveWarnings(
  projects: { name: string; real: string }[],
  folder: string,
  stat: FolderCheckOptions["stat"],
): Promise<string[]> {
  const st = stat ?? ((p: string) => fs.promises.stat(p));
  let dev: number | bigint;
  try {
    dev = (await st(folder)).dev;
  } catch {
    return [];
  }
  const warnings: string[] = [];
  for (const p of projects) {
    try {
      if ((await st(p.real)).dev === dev) {
        warnings.push(`${p.name} is on the same drive. A backup there will not survive a failure of that drive.`);
      }
    } catch {
      // the project folder is missing: nothing to compare
    }
  }
  return warnings;
}
