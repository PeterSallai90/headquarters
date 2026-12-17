// Project registry (ADR 0003): which projects Headquarters manages, read from one local file.
// Plain JSON plus a hand-written validator; no dependency. This file only reads the registry; the one writer
// (appending projects the owner confirmed, ADR 0003 addendum for #96) is registry-writer.ts.
import fs from "node:fs";
import path from "node:path";
import type { RegistryStatus, RunOpens } from "../shared/api.ts";
import { EXAMPLE_LABEL, REGISTRY_LABEL } from "./config.ts";
import { isInside, PathRefusedError, resolveInRoot } from "./project-path.ts";

export const TRANSLATION_FORMATS = ["json-ink", "po", "none"] as const;
export type TranslationFormat = (typeof TRANSLATION_FORMATS)[number];
export type RunSpec = { url: string } | { command: string[]; opens: RunOpens };
export interface Project {
  id: string;
  name: string;
  folder: string;
  repo: string;
  defaultBranch: string;
  /** Optional (#96): a project without it shows "No way to run set" and nothing is ever started for it. */
  run?: RunSpec;
  translations: TranslationFormat;
}
export type FolderState = { found: true } | { found: false; message: string };
export interface RegisteredProject extends Project {
  folderState: FolderState;
}
export interface RegistryIssue {
  project?: string;
  field?: string;
  message: string;
}
export type FailureReason =
  | "missing"
  | "unreadable"
  | "too-large"
  | "empty"
  | "invalid-json"
  | "not-a-list"
  | "invalid-projects";
export type RegistryFailure = { ok: false; reason: FailureReason; message: string; issues: RegistryIssue[] };
export type RegistryState =
  | { ok: true; projects: RegisteredProject[]; warnings: RegistryIssue[]; message: string }
  | RegistryFailure;
export type ParseResult =
  | { ok: true; projects: Project[]; warnings: RegistryIssue[]; message: string }
  | RegistryFailure;

export interface RegistryOptions {
  platform?: NodeJS.Platform;
  label?: string;
}
export interface Registry {
  /** Never rejects; concurrent calls share one read. */
  reload(): Promise<RegistryState>;
  /** The last result (before the first reload: not ok, "not read yet"). */
  state(): RegistryState;
  resolveInProject(projectId: string, relativePath: string): Promise<string>;
}

const MAX_BYTES = 1024 * 1024;
const ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/;
export const BRANCH_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are exactly what is refused
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const KNOWN = new Set(["id", "name", "folder", "repo", "defaultBranch", "run", "translations"]);

/** True for an id the registry could hold (shape and length). */
export function isProjectId(s: string): boolean {
  return s.length <= 64 && ID_RE.test(s);
}

/** True for an owner/name repo the registry accepts. */
export function isRepo(s: string): boolean {
  return REPO_RE.test(s) && !s.endsWith("/.") && !s.endsWith("/..");
}

/** The first id of the form base, base-2, base-3 ... that is not in `taken` (at most 64 characters). */
export function freeProjectId(base: string, taken: Set<string>): string {
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const id = `${base.slice(0, 64 - suffix.length).replace(/-+$/, "")}${suffix}`;
    if (!taken.has(id)) return id;
  }
}

function countMessage(n: number): string {
  if (n === 0) return "No projects registered yet.";
  return n === 1 ? "1 project registered." : `${n} projects registered.`;
}

function fail(reason: FailureReason, message: string, issues: RegistryIssue[] = []): RegistryFailure {
  return { ok: false, reason, message, issues };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function pathApiFor(platform: NodeJS.Platform) {
  return platform === "win32" ? path.win32 : path.posix;
}

function validateFolder(value: unknown, platform: NodeJS.Platform): string | undefined {
  if (typeof value !== "string" || value === "") return "must be a full path written as text.";
  if (CONTROL_RE.test(value)) return "must not contain control characters.";
  const api = pathApiFor(platform);
  if (platform === "win32") {
    if (!/^[A-Za-z]:[\\/]/.test(value)) return "use a full path with a drive letter, for example C:\\Projects\\name.";
  } else if (!value.startsWith("/")) {
    return "use a full path that starts with /.";
  }
  const n = api.normalize(value);
  if (api.parse(n).root === n) return "must be a project folder, not a whole drive.";
  return undefined;
}

function validateRun(value: unknown): { run: RunSpec } | { error: string } {
  if (!isRecord(value)) return { error: 'must be written as { "url": "..." } or { "command": ["..."] }.' };
  const hasUrl = Object.hasOwn(value, "url");
  const hasCommand = Object.hasOwn(value, "command");
  if (hasUrl === hasCommand) return { error: 'needs exactly one of "url" or "command".' };
  if (hasUrl) {
    if (Object.hasOwn(value, "opens")) return { error: '"opens" only goes with "command".' };
    const url = value.url;
    if (typeof url !== "string") return { error: '"url" must be text.' };
    try {
      const u = new URL(url);
      if (u.protocol !== "http:" && u.protocol !== "https:")
        return { error: '"url" must start with http:// or https://.' };
    } catch {
      return { error: '"url" is not a valid web address.' };
    }
    return { run: { url } };
  }
  const command = value.command;
  if (
    !Array.isArray(command) ||
    command.length === 0 ||
    !command.every((x) => typeof x === "string" && x !== "" && !x.includes("\0"))
  ) {
    return { error: '"command" must be a non-empty list of words, for example ["npm", "run", "dev"].' };
  }
  let opens: RunOpens = "web";
  if (Object.hasOwn(value, "opens")) {
    if (value.opens !== "web" && value.opens !== "window") return { error: '"opens" must be "web" or "window".' };
    opens = value.opens;
  }
  return { run: { command: [...(command as string[])], opens } };
}

/** True for a branch name the registry accepts. */
export function isBranch(b: string): boolean {
  return (
    BRANCH_RE.test(b) &&
    !b.includes("..") &&
    !b.includes("//") &&
    !b.includes("/.") &&
    !b.endsWith("/") &&
    !b.endsWith(".") &&
    !b.endsWith(".lock")
  );
}

/**
 * Where JSON.parse stopped, in plain words. V8's own message can quote a piece of the file (for
 * example a folder path), so only the position is taken from it, never its text.
 */
export function jsonErrorPlace(e: unknown): string {
  const m = e instanceof Error ? /at position (\d+)(?: \(line (\d+) column (\d+)\))?/.exec(e.message) : null;
  if (!m) return " (the exact place could not be found; check for a missing quote, comma or bracket)";
  return m[2] ? ` at position ${m[1]} (line ${m[2]}, column ${m[3]})` : ` at position ${m[1]}`;
}

/** Pure: parses and validates the text of the registry file. No file system access. */
export function parseRegistry(text: string, opts: RegistryOptions = {}): ParseResult {
  const label = opts.label ?? REGISTRY_LABEL;
  const platform = opts.platform ?? process.platform;
  const body = text.replace(/^\uFEFF/, "");
  if (body.trim() === "") {
    return fail("empty", `${label} is empty. Copy ${EXAMPLE_LABEL} to ${label} and edit it.`);
  }
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch (e) {
    return fail("invalid-json", `${label} is not valid JSON${jsonErrorPlace(e)}.`);
  }
  if (!Array.isArray(data)) {
    return fail("not-a-list", `${label} must hold a list of projects between [ and ].`);
  }

  const issues: RegistryIssue[] = [];
  const warnings: RegistryIssue[] = [];
  const projects: Project[] = [];
  const seenIds = new Set<string>();

  data.forEach((raw: unknown, index: number) => {
    const position = `project ${index + 1}`;
    if (!isRecord(raw)) {
      issues.push({ project: position, message: "must be an object with the project's fields." });
      return;
    }
    const label1 = typeof raw.id === "string" && raw.id.length <= 64 && ID_RE.test(raw.id) ? raw.id : position;
    const bad = (field: string, message: string) => issues.push({ project: label1, field, message });
    const before = issues.length;

    let id = "";
    if (label1 === position) {
      bad("id", "must be lowercase letters, digits and single hyphens, at most 64 characters.");
    } else if (seenIds.has(label1)) {
      bad("id", "is used more than once; every project needs its own id.");
    } else {
      id = label1;
      seenIds.add(id);
    }

    let name = "";
    if (typeof raw.name !== "string" || raw.name.trim() === "" || raw.name.length > 100 || CONTROL_RE.test(raw.name)) {
      bad("name", "must be a display name of 1 to 100 characters.");
    } else {
      name = raw.name;
    }

    let folder = "";
    const folderProblem = validateFolder(raw.folder, platform);
    if (folderProblem) bad("folder", folderProblem);
    else folder = raw.folder as string;

    let repo = "";
    if (typeof raw.repo !== "string" || !isRepo(raw.repo)) {
      bad("repo", "must look like owner/name.");
    } else {
      repo = raw.repo;
    }

    let defaultBranch = "";
    if (typeof raw.defaultBranch !== "string" || !isBranch(raw.defaultBranch)) {
      bad("defaultBranch", "must be a branch name such as main or develop.");
    } else {
      defaultBranch = raw.defaultBranch;
    }

    let run: RunSpec | undefined;
    if (Object.hasOwn(raw, "run")) {
      const r = validateRun(raw.run);
      if ("error" in r) bad("run", r.error);
      else run = r.run;
    }

    let translations: TranslationFormat = "none";
    if (
      typeof raw.translations !== "string" ||
      !(TRANSLATION_FORMATS as readonly string[]).includes(raw.translations)
    ) {
      bad("translations", `must be one of: ${TRANSLATION_FORMATS.join(", ")}.`);
    } else {
      translations = raw.translations as TranslationFormat;
    }

    for (const key of Object.keys(raw)) {
      if (!KNOWN.has(key)) {
        warnings.push({
          project: label1,
          field: key.slice(0, 50),
          message: `Project "${label1}": unknown field "${key.slice(0, 50)}" is ignored.`,
        });
      }
    }
    if (issues.length === before) {
      projects.push(
        run === undefined
          ? { id, name, folder, repo, defaultBranch, translations }
          : { id, name, folder, repo, defaultBranch, run, translations },
      );
    }
  });

  if (issues.length > 0) {
    const n = issues.length;
    return fail(
      "invalid-projects",
      `${label} has ${n === 1 ? "1 problem" : `${n} problems`}; no project is used until ${n === 1 ? "it is" : "they are"} fixed.`,
      issues,
    );
  }

  const api = pathApiFor(platform);
  for (let a = 0; a < projects.length; a++) {
    for (let b = a + 1; b < projects.length; b++) {
      const pa = projects[a];
      const pb = projects[b];
      if (isInside(pa.folder, pb.folder, api) || isInside(pb.folder, pa.folder, api)) {
        warnings.push({
          project: pb.id,
          field: "folder",
          message: `Projects "${pa.id}" and "${pb.id}" use the same folder or one is inside the other.`,
        });
      }
    }
  }
  return { ok: true, projects, warnings, message: countMessage(projects.length) };
}

async function checkFolder(p: Project, label: string): Promise<RegisteredProject> {
  try {
    const st = await fs.promises.stat(p.folder);
    if (st.isDirectory()) return { ...p, folderState: { found: true } };
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code !== "ENOENT" && code !== "ENOTDIR") {
      return {
        ...p,
        folderState: {
          found: false,
          message: `The folder of project "${p.id}" cannot be opened. Check "folder" in ${label}.`,
        },
      };
    }
  }
  return {
    ...p,
    folderState: { found: false, message: `Folder not found for project "${p.id}". Check "folder" in ${label}.` },
  };
}

/** Reads the file (read-only), validates it and checks that each project folder exists. Never throws. */
export async function loadRegistry(file: string, opts: RegistryOptions = {}): Promise<RegistryState> {
  const label = opts.label ?? REGISTRY_LABEL;
  try {
    let size: number;
    try {
      const st = await fs.promises.stat(file);
      if (!st.isFile()) return fail("unreadable", `${label} could not be read: it is not a file.`);
      size = st.size;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") {
        return fail("missing", `No project list found; copy ${EXAMPLE_LABEL} to ${label} and edit it.`);
      }
      return fail(
        "unreadable",
        `${label} could not be read (${(e as NodeJS.ErrnoException).code ?? "unknown error"}).`,
      );
    }
    if (size > MAX_BYTES) return fail("too-large", `${label} is too large (over 1 MB) to be a project list.`);
    let text: string;
    try {
      text = await fs.promises.readFile(file, "utf8");
    } catch (e) {
      return fail(
        "unreadable",
        `${label} could not be read (${(e as NodeJS.ErrnoException).code ?? "unknown error"}).`,
      );
    }
    const parsed = parseRegistry(text, opts);
    if (!parsed.ok) return parsed;
    const projects = await Promise.all(parsed.projects.map((p) => checkFolder(p, label)));
    return { ok: true, projects, warnings: parsed.warnings, message: parsed.message };
  } catch {
    return fail("unreadable", `${label} could not be read.`);
  }
}

export function createRegistry(file: string, opts: RegistryOptions = {}): Registry {
  let current: RegistryState = fail("unreadable", "The project list has not been read yet.");
  let inflight: Promise<RegistryState> | undefined;

  function reload(): Promise<RegistryState> {
    if (!inflight) {
      inflight = loadRegistry(file, opts)
        .then((s) => {
          current = s;
          return s;
        })
        .finally(() => {
          inflight = undefined;
        });
    }
    return inflight;
  }

  async function resolveInProject(projectId: string, relativePath: string): Promise<string> {
    const label = opts.label ?? REGISTRY_LABEL;
    const s = current;
    if (!s.ok) {
      throw new PathRefusedError("registry-invalid", `The project list has errors; fix ${label} first.`);
    }
    const project = s.projects.find((p) => p.id === projectId);
    if (!project) {
      throw new PathRefusedError("unknown-project", `Unknown project "${String(projectId).slice(0, 64)}".`);
    }
    if (!project.folderState.found) throw new PathRefusedError("folder-not-found", project.folderState.message);
    return resolveInRoot(project.folder, relativePath);
  }

  return { reload, state: () => current, resolveInProject };
}

function issueLine(i: RegistryIssue): string {
  const who = i.project
    ? i.project.startsWith("project ")
      ? `Project ${i.project.slice(8)}`
      : `Project "${i.project}"`
    : "";
  const field = i.field ? ` (${i.field})` : "";
  return who ? `${who}${field}: ${i.message}` : i.message;
}

/** The answer of GET /api/registry: plain text only, no local paths. */
export function toStatus(s: RegistryState): RegistryStatus {
  if (!s.ok) {
    const canAdd = s.reason === "missing";
    return { ok: false, message: s.message, problems: s.issues.map(issueLine), notices: [], projectCount: 0, canAdd };
  }
  const notices = s.warnings.map((w) => w.message);
  for (const p of s.projects) if (!p.folderState.found) notices.push(p.folderState.message);
  return { ok: true, message: s.message, problems: [], notices, projectCount: s.projects.length, canAdd: true };
}
