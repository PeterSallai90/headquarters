// Folder browser (#71): drives and folder names only. Never file names, sizes or contents.
import fs from "node:fs";
import path from "node:path";
import { type HiddenCheck, loadHiddenCheck } from "./win-attributes.ts";

export interface DriveEntry {
  path: string;
  available: boolean;
}
export type ListFoldersResult = { ok: true; folders: string[]; truncated: boolean } | { ok: false; message: string };

const DRIVE_TIMEOUT_MS = 2000;
const READ_TIMEOUT_MS = 5000;
export const MAX_FOLDERS = 2000;

function race<T>(p: Promise<T>, ms: number): Promise<{ timeout: true } | { timeout: false; value: T }> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<{ timeout: true }>((resolve) => {
    timer = setTimeout(() => resolve({ timeout: true }), ms);
  });
  return Promise.race([p.then((value) => ({ timeout: false as const, value })), timeout]).finally(() =>
    clearTimeout(timer),
  );
}

// One probe per drive letter at a time: a hung network drive holds a thread of the libuv pool (4 threads).
const inFlight = new Map<string, Promise<"yes" | "no" | "absent">>();

function probe(drive: string, stat: (p: string) => Promise<unknown>): Promise<"yes" | "no" | "absent"> {
  const running = inFlight.get(drive);
  if (running) return running;
  const p = stat(drive).then(
    () => "yes" as const,
    (e: unknown) => ((e as NodeJS.ErrnoException)?.code === "ENOENT" ? ("absent" as const) : ("no" as const)),
  );
  inFlight.set(drive, p);
  const clear = () => {
    if (inFlight.get(drive) === p) inFlight.delete(drive);
  };
  p.then(clear, clear);
  return p;
}

export async function listDrives(
  opts: { stat?: (p: string) => Promise<unknown>; platform?: NodeJS.Platform } = {},
): Promise<DriveEntry[]> {
  if ((opts.platform ?? process.platform) !== "win32") return [{ path: "/", available: true }];
  const stat = opts.stat ?? ((p: string) => fs.promises.stat(p));
  const letters = Array.from({ length: 26 }, (_, i) => String.fromCharCode(65 + i));
  const results = await Promise.all(
    letters.map(async (l) => {
      const drive = `${l}:\\`;
      const r = await race(probe(drive, stat), DRIVE_TIMEOUT_MS);
      const state = r.timeout ? "no" : r.value;
      return state === "absent" ? null : { path: drive, available: state === "yes" };
    }),
  );
  return results.filter((d): d is DriveEntry => d !== null);
}

const collator = new Intl.Collator(undefined, { sensitivity: "base" });

let defaultCheck: Promise<HiddenCheck | null> | undefined;

/** opts.hidden replaces the Windows check (tests). Entries that are Hidden and System are left out. */
export async function listFolders(abs: string, opts: { hidden?: HiddenCheck } = {}): Promise<ListFoldersResult> {
  const fail = { ok: false, message: "This folder cannot be read." } as const;
  try {
    // One 5-second limit covers the whole read, including following links (OneDrive placeholders are
    // reparse points that Node reports as links, not as folders).
    const r = await race(
      fs.promises.stat(abs).then(async (st) => {
        if (!st.isDirectory()) return null;
        const entries = await fs.promises.readdir(abs, { withFileTypes: true });
        if (!opts.hidden) defaultCheck ??= loadHiddenCheck();
        const hidden = opts.hidden ?? (await defaultCheck);
        const isHidden = (name: string): boolean => {
          try {
            return hidden?.(path.join(abs, name)) === true;
          } catch {
            return false;
          }
        };
        const kept = await Promise.all(
          entries.map(async (d) => {
            // The check is a blocking call: ask it only for folders and links, never for plain files.
            if (d.isDirectory()) return isHidden(d.name) ? null : d.name;
            if (!d.isSymbolicLink()) return null;
            if (isHidden(d.name)) return null;
            try {
              return (await fs.promises.stat(path.join(abs, d.name))).isDirectory() ? d.name : null;
            } catch {
              return null; // broken link or unreadable target
            }
          }),
        );
        return kept.filter((n): n is string => n !== null);
      }),
      READ_TIMEOUT_MS,
    );
    if (!r.timeout && r.value === null) return fail;
    if (r.timeout) return { ok: false, message: "This folder is not answering." };
    const names = (r.value ?? []).sort((a, b) => collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0));
    return { ok: true, folders: names.slice(0, MAX_FOLDERS), truncated: names.length > MAX_FOLDERS };
  } catch {
    return fail;
  }
}

/** The folder above, or null at a root (the page then goes back to the drive list). */
export function parentOf(abs: string): string | null {
  return path.parse(abs).root === abs ? null : path.dirname(abs);
}
