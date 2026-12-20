// Pure grouping of what the scan found (ADR 0013 rule 6): can be added, already registered, cannot be added.
// No file system access; the caller computes the real folders.
import type { ProjectStack, ScanRefusal, ScanRow } from "../../shared/api.ts";
import { isInside } from "../project-path.ts";
import { freeProjectId } from "../registry.ts";

export type Recognition =
  | {
      ok: true;
      folderName: string;
      realFolder: string;
      name: string;
      id: string;
      repo: string;
      defaultBranch: string;
      stack: ProjectStack;
      aiTeam: boolean;
      run: { words: string[]; opens: "web" | "window" } | null;
      translations: "po" | "json-ink" | "none";
    }
  | {
      ok: false;
      folderName: string;
      realFolder: string;
      reason: ScanRefusal;
      /** The scan's time limit ended before this folder was read. */
      timedOut?: boolean;
    };

/** One entry of the registry, with its folder as a real path. */
export interface RegistryEntryInfo {
  id: string;
  name: string;
  repo: string;
  realFolder: string;
}

export const REFUSAL_TEXT: Record<ScanRefusal, string> = {
  "not-git": "Not a git project",
  "no-github-remote": "No GitHub remote",
  "bad-id": "The folder name cannot be used as a project id",
  unreadable: "The folder could not be read",
};
export const TOO_LONG_TEXT = "Took too long to read";
export const NO_RUN_NOTE = "no way to run set";

/** The folder name as the page sees it: one segment, at most 80 characters. */
function shown(name: string): string {
  let out = "";
  for (const ch of name) {
    if (out.length + ch.length > 80) break;
    out += ch;
  }
  return out;
}

const sameFolder = (a: string, b: string): boolean => isInside(a, b) && isInside(b, a);

/** Rows in the order of the input; row ids are r1..rN by position. */
export function classify(recognitions: Recognition[], registryEntries: RegistryEntryInfo[]): ScanRow[] {
  const takenIds = new Set(registryEntries.map((e) => e.id));
  const firstOfRepo = new Map<string, string>();
  return recognitions.map((rec, i): ScanRow => {
    const rowId = `r${i + 1}`;
    if (!rec.ok) {
      return {
        rowId,
        folderName: shown(rec.folderName),
        group: "refused",
        reason: rec.reason,
        reasonText: rec.timedOut ? TOO_LONG_TEXT : REFUSAL_TEXT[rec.reason],
        ticked: false,
      };
    }
    const repoKey = rec.repo.toLowerCase();
    const known = registryEntries.find(
      (e) => sameFolder(e.realFolder, rec.realFolder) || e.repo.toLowerCase() === repoKey,
    );
    if (known) {
      return {
        rowId,
        folderName: shown(rec.folderName),
        group: "registered",
        note: sameFolder(known.realFolder, rec.realFolder)
          ? `registered as ${known.name}`
          : `same repo as ${known.name}`,
        ticked: false,
        name: rec.name,
        repo: rec.repo,
      };
    }
    const id = freeProjectId(rec.id, takenIds);
    takenIds.add(id);
    // One note per row: a repeated repo is the more important one.
    const first = firstOfRepo.get(repoKey);
    if (first === undefined) firstOfRepo.set(repoKey, rec.name);
    const note = first !== undefined ? `same repo as ${first}` : rec.run === null ? NO_RUN_NOTE : undefined;
    return {
      rowId,
      folderName: shown(rec.folderName),
      group: "addable",
      ...(note !== undefined ? { note } : {}),
      ticked: first === undefined,
      name: rec.name,
      id,
      repo: rec.repo,
      defaultBranch: rec.defaultBranch,
      stack: rec.stack,
      aiTeam: rec.aiTeam,
      run: rec.run,
      translations: rec.translations,
    };
  });
}
