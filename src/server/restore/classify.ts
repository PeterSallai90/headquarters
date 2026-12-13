// Pure rules of restore (ADR 0008): no file system, no git. Easy to test.
import type { RestoreMarker, RestoreRefusal } from "../../shared/api.ts";
import { normalizeRelative } from "../project-path.ts";

export type PathRefusal = { refused: "bad-path" };

/**
 * The segments of a manifest path, or a refusal. A path is accepted only when it is already in its clean form
 * (what normalizeRelative returns joined with "/"), so "a/../b", "a\\b", "./a" and "C:x" never pass, and a
 * ".git" segment (in any case) is refused: Headquarters never writes into git's own folder.
 */
export function canonicalPath(p: string): string[] | PathRefusal {
  if (typeof p !== "string" || p === "") return { refused: "bad-path" };
  let segments: string[];
  try {
    segments = normalizeRelative(p);
  } catch {
    return { refused: "bad-path" };
  }
  if (segments.length === 0 || segments.join("/") !== p) return { refused: "bad-path" };
  if (segments.some((s) => s.toLowerCase() === ".git")) return { refused: "bad-path" };
  return segments;
}

const key = (p: string) => p.normalize("NFC").toLowerCase();

/** The paths that share their name with another path, apart from upper and lower case. */
export function findDuplicates(paths: readonly string[]): string[] {
  const groups = new Map<string, Set<string>>();
  const counts = new Map<string, number>();
  for (const p of paths) {
    const k = key(p);
    counts.set(k, (counts.get(k) ?? 0) + 1);
    const set = groups.get(k) ?? new Set<string>();
    set.add(p);
    groups.set(k, set);
  }
  const out: string[] = [];
  for (const [k, set] of groups) if ((counts.get(k) ?? 0) > 1) out.push(...set);
  return out;
}
/** The comparison key findDuplicates uses. */
export const duplicateKey = key;

export interface TargetFacts {
  /** What lstat of the project file said. */
  target: "missing" | "file" | "folder-or-other" | "link" | "unreadable";
  sizeEqual: boolean;
  /** Only read when the sizes are equal. */
  contentEqual: boolean;
}

/** The marker and the reason of an ignored entry whose path and git state are already accepted. */
export function classifyTarget(f: TargetFacts): { marker: RestoreMarker; reason: RestoreRefusal | null } {
  switch (f.target) {
    case "missing":
      return { marker: "new", reason: null };
    case "link":
      return { marker: "refused", reason: "link" };
    case "folder-or-other":
      return { marker: "refused", reason: "not-a-file" };
    case "unreadable":
      return { marker: "refused", reason: "unreadable-in-project" };
    case "file":
      return f.sizeEqual && f.contentEqual
        ? { marker: "identical", reason: null }
        : { marker: "overwrite", reason: null };
  }
}

/** Plain-language reasons shown in the review (fixed texts, never the manifest's own words). */
export const REFUSAL_TEXT: Record<RestoreRefusal, string> = {
  "bad-path": "The path is not allowed.",
  duplicate: "Another file in the backup has the same name apart from upper and lower case.",
  "not-ignored": "Git no longer ignores this file, so it is not restored here.",
  link: "The path goes through a link, which is never followed.",
  "not-a-file": "A folder or another kind of item is in the way.",
  "unreadable-in-project": "The file in the project cannot be read.",
};
export const UNREADABLE_TEXT = "The file is missing or damaged in the backup.";
export const IN_GIT_TEXT = "In git: restore with git (git checkout or clone).";
export const NOT_IN_GIT_TEXT = "Not in git: copy by hand from the backup.";
