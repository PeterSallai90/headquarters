// Pure recognition rules of the project scan (ADR 0013 rule 5). Everything read from a project (the heading of its
// CLAUDE.md, its git remote, its file names) is untrusted text: it is cleaned, cut and checked here, never followed.
import type { ProjectStack, ScanRow } from "../../shared/api.ts";
import { isProjectId, isRepo } from "../registry.ts";

export const MAX_NAME = 80;
const MAX_REMOTE = 2048;
// Control characters and the bidirectional formatting characters that can reorder text on screen.
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are exactly what is removed
const UNWANTED = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/g;
const HEADING = /^ {0,3}#{1,6}(?:[ \t]+(.*))?$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const SEPARATOR = / [-\u2013\u2014] |: /;

/** At most `max` UTF-16 units, never cutting a character in two. */
function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  let out = "";
  for (const ch of text) {
    if (out.length + ch.length > max) break;
    out += ch;
  }
  return out;
}

/**
 * The display name: the first ATX heading (outside code fences) of the first 64 KiB of CLAUDE.md, cut at the first
 * " - ", " – ", " — " or ": ", cleaned and cut at 80 characters. No heading or an empty one: the folder name.
 */
export function nameFromClaudeMd(head: string, folderName: string): string {
  const fallback = cut(folderName, MAX_NAME);
  let fence: string | null = null;
  for (const line of head.split(/\r\n|\r|\n/)) {
    const f = FENCE.exec(line);
    if (f) {
      const marker = (f[1] as string)[0] as string;
      if (fence === null) fence = marker;
      else if (fence === marker) fence = null;
      continue;
    }
    if (fence !== null) continue;
    const h = HEADING.exec(line);
    if (!h) continue;
    let text = (h[1] ?? "").replace(UNWANTED, "");
    text = text.replace(/[ \t]+#+[ \t]*$/, "");
    const at = text.search(SEPARATOR);
    if (at >= 0) text = text.slice(0, at);
    const name = cut(text.trim(), MAX_NAME).trim();
    return name === "" ? fallback : name;
  }
  return fallback;
}

/** The folder name as a registry id (ADR 0013 rule 5), or null when nothing usable is left. */
export function idFromFolderName(name: string): string | null {
  const slug = name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const id = slug.slice(0, 64).replace(/-+$/, "");
  return id !== "" && isProjectId(id) ? id : null;
}

const HTTPS = /^https:\/\/(?:[^@/\s]*@)?github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i;
const SSH_URL = /^ssh:\/\/[^@/\s]+@github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i;
const SSH_SHORT = /^[^@/\s:]+@github\.com:([^/\s]+)\/([^/\s]+?)(?:\.git)?$/i;

/**
 * `owner/name` from the origin URL of a GitHub remote, otherwise null. The URL may hold a token: only the repo is
 * returned, the URL is never kept, shown or logged.
 */
export function repoFromRemote(url: string): string | null {
  if (url.length === 0 || url.length > MAX_REMOTE) return null;
  const m = HTTPS.exec(url) ?? SSH_URL.exec(url) ?? SSH_SHORT.exec(url);
  if (!m) return null;
  const repo = `${m[1]}/${m[2]}`;
  return isRepo(repo) ? repo : null;
}

/**
 * The suggested way to run, as fixed templates with relative words (ADR 0013 rule 5): no path ever appears in a
 * command, because command words reach the page.
 */
export function runSuggestion(
  stack: ProjectStack,
  scripts: { dev?: boolean; start?: boolean },
  godotDir: "." | "game" = ".",
): NonNullable<ScanRow["run"]> | null {
  if (stack === "godot") return { words: ["godot", "--path", godotDir], opens: "window" };
  if (stack === "node") {
    if (scripts.dev) return { words: ["npm", "run", "dev"], opens: "web" };
    if (scripts.start) return { words: ["npm", "run", "start"], opens: "web" };
  }
  return null;
}

/** From `git ls-files -z`: po first, then json-ink, else none. */
export function translationsFrom(lsFilesZeroSeparated: string): "po" | "json-ink" | "none" {
  const names = lsFilesZeroSeparated.split("\0").map((n) => n.toLowerCase());
  if (names.some((n) => n.endsWith(".po"))) return "po";
  if (names.some((n) => n.endsWith(".ink") || n.endsWith(".ink.json"))) return "json-ink";
  return "none";
}
