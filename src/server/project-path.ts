// Path containment (ADR 0003): every file path that comes from the UI, GitHub or another project is
// resolved here and must lie inside a registered project folder.
import fs from "node:fs";
import path from "node:path";

export type PathRefusedReason =
  | "unknown-project"
  | "registry-invalid"
  | "folder-not-found"
  | "absolute"
  | "outside"
  | "bad-name"
  | "through-link"
  | "check-failed";

export class PathRefusedError extends Error {
  readonly reason: PathRefusedReason;
  constructor(reason: PathRefusedReason, message: string) {
    super(message);
    this.name = "PathRefusedError";
    this.reason = reason;
  }
}

type PathApi = typeof path.posix;

const BAD_CHARS = /[:<>"|?*]/;
const RESERVED = /^(con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3]|conin\$|conout\$)(\..*)?$/i;

/**
 * Lexical rules, the same on every platform. Returns the clean segments of a relative path.
 * Throws PathRefusedError for absolute paths, escapes and names Windows would treat specially.
 */
export function normalizeRelative(rel: unknown): string[] {
  if (typeof rel !== "string") throw new PathRefusedError("bad-name", "The path must be text.");
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are exactly what is refused
  if (/[\u0000-\u001f]/.test(rel)) throw new PathRefusedError("bad-name", "The path contains a control character.");
  const text = rel.replaceAll("\\", "/");
  if (text.startsWith("/") || /^[A-Za-z]:/.test(text)) {
    throw new PathRefusedError("absolute", "The path must be relative to the project folder.");
  }
  const stack: string[] = [];
  for (const seg of text.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (stack.length === 0) throw new PathRefusedError("outside", "The path leaves the project folder.");
      stack.pop();
      continue;
    }
    if (BAD_CHARS.test(seg) || seg.endsWith(".") || seg.endsWith(" ") || RESERVED.test(seg)) {
      throw new PathRefusedError("bad-name", "The path contains a name that is not allowed.");
    }
    stack.push(seg);
  }
  return stack;
}

/** True when p is root or lies below it. Never a string prefix check. */
export function isInside(root: string, p: string, pathApi: PathApi = path): boolean {
  const r = pathApi.relative(root, p);
  return r === "" || (!pathApi.isAbsolute(r) && r !== ".." && !r.startsWith(`..${pathApi.sep}`));
}

function code(e: unknown): string | undefined {
  return (e as NodeJS.ErrnoException | undefined)?.code;
}

/**
 * Resolves a relative path inside a project folder on the real file system.
 * Returns an absolute path on the real (link-free) location, even if the target does not exist yet.
 */
export async function resolveInRoot(folder: string, rel: unknown): Promise<string> {
  const segments = normalizeRelative(rel);
  let realRoot: string;
  try {
    realRoot = await fs.promises.realpath(folder);
  } catch (e) {
    if (code(e) === "ENOENT" || code(e) === "ENOTDIR") {
      throw new PathRefusedError("folder-not-found", "The project folder was not found.");
    }
    throw new PathRefusedError("check-failed", "The path could not be checked.");
  }
  let i = segments.length;
  for (;;) {
    const candidate = path.join(realRoot, ...segments.slice(0, i));
    let real: string;
    try {
      real = await fs.promises.realpath(candidate);
    } catch (e) {
      if ((code(e) === "ENOENT" || code(e) === "ENOTDIR" || code(e) === "ENAMETOOLONG") && i > 0) {
        // A link whose target is missing also ends up here; it must not be written through.
        // Walking up on ENAMETOOLONG is safe: a name over 255 characters cannot exist, so
        // nothing below it exists either; and if the whole resolved path is over the limit,
        // the OS refuses the returned path too.
        let dangling = false;
        try {
          await fs.promises.lstat(candidate);
          dangling = true;
        } catch {
          // not there at all: walk up
        }
        if (dangling) throw new PathRefusedError("through-link", "The path goes through a link out of the project.");
        i--;
        continue;
      }
      throw new PathRefusedError("check-failed", "The path could not be checked.");
    }
    if (!isInside(realRoot, real)) {
      throw new PathRefusedError("through-link", "The path goes through a link out of the project.");
    }
    if (i < segments.length) {
      // "Missing" must really be missing: the first unresolved segment may not exist.
      const next = path.join(real, segments[i] as string);
      try {
        await fs.promises.lstat(next);
        throw new PathRefusedError("check-failed", "The path could not be checked.");
      } catch (e) {
        if (e instanceof PathRefusedError) throw e;
        if (code(e) !== "ENOENT" && code(e) !== "ENOTDIR" && code(e) !== "ENAMETOOLONG") {
          throw new PathRefusedError("check-failed", "The path could not be checked.");
        }
      }
    }
    return path.join(real, ...segments.slice(i));
  }
}

/** The name itself when it is one clean path segment, otherwise null. Never throws. */
export function cleanSegment(name: string): string | null {
  try {
    const s = normalizeRelative(name);
    return s.length === 1 && s[0] === name ? name : null;
  } catch {
    return null;
  }
}
