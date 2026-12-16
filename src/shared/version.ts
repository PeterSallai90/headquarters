// The version rules (#98): MAJOR.MINOR.PATCH without leading zeros, nothing else.
import type { VersionAnswer } from "./api.ts";

const VERSION = /^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$/;
const TAG = /^v((?:0|[1-9][0-9]{0,8})\.(?:0|[1-9][0-9]{0,8})\.(?:0|[1-9][0-9]{0,8}))$/;

export function isValidVersion(v: unknown): v is string {
  return typeof v === "string" && v.length <= 32 && VERSION.test(v);
}

export type VersionCheck = { ok: true; version: string } | { ok: false; message: string };

/** Checks the text of a package.json: the "version" field must be a valid version. */
export function checkVersionField(text: string): VersionCheck {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, message: "package.json is not valid JSON." };
  }
  if (typeof data !== "object" || data === null || Array.isArray(data))
    return { ok: false, message: "package.json must hold one JSON object." };
  const v = (data as Record<string, unknown>).version;
  if (v === undefined) return { ok: false, message: 'package.json has no "version" field.' };
  if (!isValidVersion(v))
    return {
      ok: false,
      message: `package.json "version" must look like 1.2.3 (MAJOR.MINOR.PATCH, no leading zeros, no suffix).`,
    };
  return { ok: true, version: v };
}

/** Compares two valid versions number by number: negative, 0 or positive. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** The highest version among tags of the form vX.Y.Z; every other tag is ignored. */
export function highestVersionTag(tags: readonly string[]): string | null {
  let best: string | null = null;
  for (const t of tags) {
    const m = TAG.exec(t);
    const v = m?.[1];
    if (v !== undefined && (best === null || compareVersions(v, best) > 0)) best = v;
  }
  return best;
}

export type ParsedVersion = { ok: true; version: string } | { ok: false; message: string };

/** The value of config/version="..." inside the [application] section of a Godot project file. */
export function parseGodotVersion(text: string): ParsedVersion {
  let inApplication = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("[")) {
      inApplication = line === "[application]";
      continue;
    }
    if (!inApplication) continue;
    const m = /^config\/version\s*=\s*"([^"]*)"\s*$/.exec(line);
    if (m) {
      const v = m[1] as string;
      return isValidVersion(v)
        ? { ok: true, version: v }
        : { ok: false, message: "The version in project.godot is not a number like 1.2.3" };
    }
  }
  return { ok: false, message: "project.godot has no version in its [application] section." };
}

/** The "version" string of a package.json. */
export function parsePackageVersion(text: string): ParsedVersion {
  const r = checkVersionField(text);
  if (r.ok) return r;
  if (r.message.includes("must look like"))
    return { ok: false, message: "The version in package.json is not a number like 1.2.3" };
  return r;
}

export interface VersionLines {
  released: string;
  development?: string;
  local: string;
  warnings: string[];
  notes: string[];
  problems: string[];
}

/** The wording of the version block (text only, so it never depends on colour). */
export function versionLines(a: VersionAnswer): VersionLines {
  const releasedVersion = a.released.state === "tag" ? a.released.tag.replace(/^v/, "") : null;
  const devVersion = a.development.state === "version" ? a.development.version : null;
  const lines: VersionLines = {
    released:
      a.released.state === "tag"
        ? `Released ${a.released.tag}`
        : a.released.state === "none"
          ? "No version yet"
          : "Released: unknown (GitHub not reachable)",
    local: "On this PC: unknown",
    warnings: [],
    notes: [],
    problems: [],
  };
  if (devVersion !== null && devVersion !== releasedVersion) lines.development = `In development: ${devVersion}`;
  if (a.development.state === "absent" && a.development.problem) lines.problems.push(a.development.problem);
  if (a.local.state === "unknown") {
    lines.problems.push(a.local.problem);
    return lines;
  }
  const { version, branch } = a.local;
  const branchText = branch !== null ? `branch ${branch}` : a.local.problem ? "unknown branch" : "no branch";
  lines.local = `On this PC: ${version} (${branchText})`;
  if (a.local.problem) lines.problems.push(a.local.problem);
  if (branch !== "develop" && branch !== "main") lines.notes.push("not on develop");
  const useDev = devVersion !== null && (releasedVersion === null || compareVersions(devVersion, releasedVersion) > 0);
  if (useDev) {
    if (compareVersions(version, devVersion) < 0)
      lines.warnings.push(`Your local version is older than in development ${devVersion}`);
  } else if (releasedVersion !== null && compareVersions(version, releasedVersion) < 0) {
    lines.warnings.push(`Your local version is older than released v${releasedVersion}`);
  }
  return lines;
}
