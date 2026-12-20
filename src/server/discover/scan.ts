// The scan of the projects folder (ADR 0013 rules 2 and 7): one listing, at most 200 direct subfolders, 8 at a time,
// 30 seconds in all. Links, junctions, hidden and system folders and fixed names are not entered.
import fs from "node:fs";
import path from "node:path";
import { cleanSegment } from "../project-path.ts";
import type { HiddenCheck } from "../win-attributes.ts";
import type { Recognition } from "./classify.ts";
import { type RecognizeDeps, recognizeFolder } from "./recognize.ts";

export const MAX_FOLDERS = 200;
export const POOL = 8;
export const DEADLINE_MS = 30_000;
const SKIP = new Set(["node_modules", "$recycle.bin", "system volume information", "bower_components", "vendor"]);

export interface ScanDeps extends RecognizeDeps {
  hidden?: HiddenCheck | null;
}
export interface ScanResult {
  recognitions: Recognition[];
  examined: number;
  truncated: boolean;
  notEntered: number;
}

const byName = (a: string, b: string) => {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  return x < y ? -1 : x > y ? 1 : a < b ? -1 : a > b ? 1 : 0;
};

/** The direct subfolders that may be examined, sorted by name. Rejects when the folder cannot be listed. */
export async function listCandidates(deps: ScanDeps, realRoot: string): Promise<string[]> {
  const entries = await fs.promises.readdir(realRoot, { withFileTypes: true });
  const names = entries
    .map((e) => e.name)
    .filter((n) => !n.startsWith(".") && !SKIP.has(n.toLowerCase()) && cleanSegment(n) !== null)
    .sort(byName);
  const keep: string[] = [];
  for (let i = 0; i < names.length; i += 32) {
    const chunk = names.slice(i, i + 32);
    const checked = await Promise.all(
      chunk.map(async (n) => {
        try {
          const abs = path.join(realRoot, n);
          const st = await fs.promises.lstat(abs);
          if (!st.isDirectory() || st.isSymbolicLink()) return false;
          return !deps.hidden?.(abs);
        } catch {
          return false;
        }
      }),
    );
    chunk.forEach((n, k) => {
      if (checked[k]) keep.push(n);
    });
  }
  return keep;
}

export async function scanProjectsFolder(
  deps: ScanDeps,
  realRoot: string,
  opts: { deadlineMs?: number } = {},
): Promise<ScanResult> {
  const names = await listCandidates(deps, realRoot);
  const chosen = names.slice(0, MAX_FOLDERS);
  const results: (Recognition | undefined)[] = new Array(chosen.length).fill(undefined);
  let expired = false;
  let next = 0;
  const worker = async () => {
    while (!expired) {
      const i = next++;
      if (i >= chosen.length) return;
      const name = chosen[i] as string;
      try {
        results[i] = await recognizeFolder(deps, path.join(realRoot, name), name);
      } catch {
        results[i] = { ok: false, folderName: name, realFolder: path.join(realRoot, name), reason: "unreadable" };
      }
    }
  };
  const pool = Promise.all(Array.from({ length: Math.min(POOL, chosen.length) }, worker));
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      expired = true;
      resolve();
    }, opts.deadlineMs ?? DEADLINE_MS);
  });
  try {
    await Promise.race([pool, deadline]);
  } finally {
    clearTimeout(timer);
  }
  const recognitions = chosen.map(
    (name, i): Recognition =>
      results[i] ?? {
        ok: false,
        folderName: name,
        realFolder: path.join(realRoot, name),
        reason: "unreadable",
        timedOut: true,
      },
  );
  return {
    recognitions,
    examined: chosen.length,
    truncated: names.length > MAX_FOLDERS,
    notEntered: Math.max(0, names.length - MAX_FOLDERS),
  };
}
