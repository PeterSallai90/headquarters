// The settings file (ADR 0007): config/local/settings.json, written by Headquarters with a temp file
// and a rename. The project registry is written by its own writer (registry-writer.ts), never from here.
// Four sections, each read on its own (rule 16): `backup` (the manual backup folder), `autoBackup` (#68),
// `editor` (#92) and `projects` (the projects folder, #96, rules 24 to 27).
// Every write reads the file again inside the one write chain and writes the whole object.
import fs from "node:fs";
import path from "node:path";
import {
  AUTO_FREQUENCY_DEFAULT,
  AUTO_KEEP_DEFAULT,
  AUTO_SETTINGS_NOTICE,
  type AutoFrequency,
  isAutoFrequency,
  isAutoKeep,
  SETTINGS_FILE_NOTICE,
} from "../shared/backup-rules.ts";
import { writeFileAtomic } from "./atomic-file.ts";

export const SETTINGS_NOTICE = SETTINGS_FILE_NOTICE;
export const AUTO_NOTICE = AUTO_SETTINGS_NOTICE;
export const EDITOR_NOTICE = "The editor setting could not be read; no editor is set.";
export const PROJECTS_NOTICE = "The projects folder setting could not be read; the default folder is used.";

export interface AutoBackupSettings {
  enabled: boolean;
  frequency: AutoFrequency;
  folder: string | null;
  keep: number;
}
export interface Settings {
  backupFolder: string | null;
  autoBackup: AutoBackupSettings;
  /** The editor program (#92, ADR 0010); null when not set or the section is wrong. */
  editor: string | null;
  /** Where "Find projects" looks (#96, ADR 0007 rule 24); null when not set or the section is wrong (the default applies). */
  projectsFolder: string | null;
  notice: string | null;
}
export interface SettingsStore {
  /** Never throws. */
  read(): Promise<Settings>;
  setBackupFolder(real: string): Promise<void>;
  setAutoBackup(auto: AutoBackupSettings): Promise<void>;
  setEditor(real: string): Promise<void>;
  /** null removes the section, so the default applies again. */
  setProjectsFolder(real: string | null): Promise<void>;
}

export const autoDefaults = (): AutoBackupSettings => ({
  enabled: false,
  frequency: AUTO_FREQUENCY_DEFAULT,
  folder: null,
  keep: AUTO_KEEP_DEFAULT,
});

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

interface Parsed {
  /** What the file holds; null when the section is missing. */
  backupFolder: string | null;
  backupBad: boolean;
  /** undefined: the section is missing or wrong. */
  auto: AutoBackupSettings | undefined;
  autoBad: boolean;
  editor: string | null;
  editorBad: boolean;
  projects: string | null;
  projectsBad: boolean;
  /** The file as a whole is not readable. */
  fileBad: boolean;
}

const BAD_FILE: Parsed = {
  backupFolder: null,
  backupBad: true,
  auto: undefined,
  autoBad: false,
  editor: null,
  editorBad: false,
  projects: null,
  projectsBad: false,
  fileBad: true,
};

function parseEditor(section: unknown): { path: string | null; bad: boolean } {
  if (section === undefined) return { path: null, bad: false };
  if (!isRecord(section)) return { path: null, bad: true };
  const p = section.path;
  return typeof p === "string" && p !== "" ? { path: p, bad: false } : { path: null, bad: true };
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are exactly what is refused
const CONTROL = /[\u0000-\u001f\u007f]/;
export const hasControlCharacter = (text: string): boolean => CONTROL.test(text);

/**
 * The lexical part of ADR 0007 rule 26: a full drive-letter path on Windows (an absolute path elsewhere), no
 * control characters. UNC, device and relative paths fail, so a scan never contacts a network share.
 */
export function isFullFolderPath(text: string, platform: NodeJS.Platform = process.platform): boolean {
  if (text === "" || text.length > 1024 || hasControlCharacter(text)) return false;
  return platform === "win32" ? /^[A-Za-z]:[\\/]/.test(text) : path.posix.isAbsolute(text);
}

function parseProjects(section: unknown): { folder: string | null; bad: boolean } {
  if (section === undefined) return { folder: null, bad: false };
  if (!isRecord(section)) return { folder: null, bad: true };
  const folder = section.folder;
  if (folder === undefined || folder === null) return { folder: null, bad: false };
  return typeof folder === "string" && isFullFolderPath(folder) ? { folder, bad: false } : { folder: null, bad: true };
}

function parseBackup(section: unknown): { folder: string | null; bad: boolean } {
  if (section === undefined) return { folder: null, bad: false };
  if (!isRecord(section)) return { folder: null, bad: true };
  const folder = section.folder;
  if (folder === undefined || folder === null) return { folder: null, bad: false };
  return typeof folder === "string" && folder !== "" ? { folder, bad: false } : { folder: null, bad: true };
}

function parseAuto(section: unknown): AutoBackupSettings | null {
  if (!isRecord(section)) return null;
  const { enabled, frequency, folder, keep } = section;
  if (typeof enabled !== "boolean" || !isAutoFrequency(frequency) || !isAutoKeep(keep)) return null;
  if (folder !== null && (typeof folder !== "string" || folder === "")) return null;
  if (enabled && folder === null) return null;
  return { enabled, frequency, folder: folder as string | null, keep };
}

function parse(text: string): Parsed {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return BAD_FILE;
  }
  if (!isRecord(json)) return BAD_FILE;
  const backup = parseBackup(json.backup);
  let auto: AutoBackupSettings | undefined;
  let autoBad = false;
  if (json.autoBackup !== undefined) {
    auto = parseAuto(json.autoBackup) ?? undefined;
    autoBad = auto === undefined;
  }
  const editor = parseEditor(json.editor);
  const projects = parseProjects(json.projects);
  return {
    backupFolder: backup.folder,
    backupBad: backup.bad,
    auto,
    autoBad,
    editor: editor.path,
    editorBad: editor.bad,
    projects: projects.folder,
    projectsBad: projects.bad,
    fileBad: false,
  };
}

async function load(file: string): Promise<Parsed> {
  let text: string;
  try {
    text = await fs.promises.readFile(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") {
      return {
        backupFolder: null,
        backupBad: false,
        auto: undefined,
        autoBad: false,
        editor: null,
        editorBad: false,
        projects: null,
        projectsBad: false,
        fileBad: false,
      };
    }
    return BAD_FILE;
  }
  return parse(text);
}

export function createSettingsStore(file: string): SettingsStore {
  let chain: Promise<unknown> = Promise.resolve();

  async function read(): Promise<Settings> {
    const p = await load(file);
    const notices: string[] = [];
    if (p.backupBad || p.fileBad) notices.push(SETTINGS_NOTICE);
    if (p.autoBad) notices.push(AUTO_NOTICE);
    if (p.editorBad) notices.push(EDITOR_NOTICE);
    if (p.projectsBad) notices.push(PROJECTS_NOTICE);
    return {
      backupFolder: p.backupBad || p.fileBad ? null : p.backupFolder,
      autoBackup: p.auto ?? autoDefaults(),
      editor: p.fileBad ? null : p.editor,
      projectsFolder: p.projectsBad || p.fileBad ? null : p.projects,
      notice: notices.length > 0 ? notices.join(" ") : null,
    };
  }

  async function write(
    change: (current: Parsed) => {
      backupFolder: string | null;
      auto: AutoBackupSettings | undefined;
      editor: string | null;
      projects: string | null;
    },
  ) {
    const next = change(await load(file));
    const body: Record<string, unknown> = { version: 1 };
    if (next.backupFolder !== null) body.backup = { folder: next.backupFolder };
    if (next.auto !== undefined) body.autoBackup = next.auto;
    if (next.editor !== null) body.editor = { path: next.editor };
    if (next.projects !== null) body.projects = { folder: next.projects };
    await writeFileAtomic(file, `${JSON.stringify(body, null, 2)}\n`);
  }

  const enqueue = (change: Parameters<typeof write>[0]) => {
    const run = chain.then(() => write(change));
    chain = run.catch(() => {});
    return run;
  };

  // Saving one section keeps the others as they are; a section that is wrong (or a file that is not readable) is dropped.
  const keep = (current: Parsed) => ({
    backupFolder: current.fileBad || current.backupBad ? null : current.backupFolder,
    auto: current.fileBad ? undefined : current.auto,
    editor: current.fileBad ? null : current.editor,
    projects: current.fileBad || current.projectsBad ? null : current.projects,
  });
  return {
    read,
    setBackupFolder: (real) => enqueue((current) => ({ ...keep(current), backupFolder: real })),
    setAutoBackup: (auto) => enqueue((current) => ({ ...keep(current), auto })),
    setEditor: (real) => enqueue((current) => ({ ...keep(current), editor: real })),
    setProjectsFolder: (real) => enqueue((current) => ({ ...keep(current), projects: real })),
  };
}
