// The version rules (#98): MAJOR.MINOR.PATCH without leading zeros, nothing else.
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
