// Matching for the fixed lists in src/shared/backup-rules.ts. Hand-written: no glob dependency, and not
// path.matchesGlob, whose dot-file and case rules are not the ones wanted here.
import { ALWAYS_INCLUDED, EXCLUSIONS, type Exclusion, type IncludeCategory } from "../../shared/backup-rules.ts";

const compiled = new Map<string, RegExp>();

/** One segment pattern: "*" is any characters, the rest is literal; ignores case. */
function segmentRegex(pattern: string): RegExp {
  let re = compiled.get(pattern);
  if (!re) {
    const source = pattern
      .split("*")
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
      .join("[^/]*");
    re = new RegExp(`^${source}$`, "i");
    compiled.set(pattern, re);
  }
  return re;
}

function matchFrom(segments: readonly string[], i: number, pats: readonly string[], j: number): boolean {
  if (j === pats.length) return i === segments.length;
  const pat = pats[j] as string;
  if (pat === "**") {
    // As the last segment it stands for the contents of a folder: at least one segment.
    const from = j === pats.length - 1 ? i + 1 : i;
    for (let k = from; k <= segments.length; k++) if (matchFrom(segments, k, pats, j + 1)) return true;
    return false;
  }
  const seg = segments[i];
  if (seg === undefined || !segmentRegex(pat).test(seg)) return false;
  return matchFrom(segments, i + 1, pats, j + 1);
}

export function matchesPattern(segments: readonly string[], pattern: string): boolean {
  return matchFrom(segments, 0, pattern.split("/"), 0);
}

/** The category of the first always-included pattern that matches, or null. */
export function includedBy(segments: readonly string[]): IncludeCategory | null {
  for (const e of ALWAYS_INCLUDED) if (matchesPattern(segments, e.pattern)) return e.category;
  return null;
}

const lower = (s: string) => s.toLowerCase();

/** The exclusion rule that applies to this path, or null. isDir says whether the last segment is a folder. */
export function excludedBy(segments: readonly string[], isDir: boolean): Exclusion | null {
  const low = segments.map(lower);
  const folders = isDir ? low : low.slice(0, -1);
  for (const e of EXCLUSIONS) {
    if (e.kind === "folder") {
      if (folders.includes(lower(e.pattern))) return e;
    } else if (e.kind === "root-folder") {
      const want = e.pattern.split("/").map(lower);
      const starts = want.every((w, i) => low[i] === w);
      if (starts && (isDir || low.length > want.length)) return e;
    } else if (!isDir) {
      const last = segments[segments.length - 1];
      if (last !== undefined && segmentRegex(e.pattern).test(last)) return e;
    }
  }
  return null;
}
