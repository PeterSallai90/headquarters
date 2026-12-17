// The discovery service (ADR 0013): "Find projects" (scan) and "Add selected" (add). It reads other projects
// read-only and writes only through the registry writer. Reviews are kept in memory; the page sends ids only.
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { AddAnswer, ProjectsFolderAnswer, RunOpens, ScanAnswer } from "../../shared/api.ts";
import { REGISTRY_LABEL } from "../config.ts";
import type { GhRunner } from "../github/gh.ts";
import type { Project, Registry } from "../registry.ts";
import type { RegistryWriter } from "../registry-writer.ts";
import type { SettingsStore } from "../settings.ts";
import type { HiddenCheck } from "../win-attributes.ts";
import { classify, type Recognition, type RegistryEntryInfo } from "./classify.ts";
import { resolveProjectsFolder } from "./projects-folder.ts";
import { createReviewStore, type ReviewRow } from "./reviews.ts";
import { DEADLINE_MS, scanProjectsFolder } from "./scan.ts";

export interface DiscoverService {
  /** The projects folder as Settings shows it (the only place the path is shown, ADR 0007 rule 27). */
  projectsFolder(): Promise<ProjectsFolderAnswer>;
  /** Never rejects. One scan at a time: a second caller gets the result of the one that runs. */
  scan(): Promise<ScanAnswer>;
  /** Never rejects. */
  add(reviewId: string, rowIds: string[]): Promise<AddAnswer>;
}

export interface DiscoverDeps {
  registry: Registry;
  settings: SettingsStore;
  git: GhRunner;
  /** The Hidden/System check; null means "none". When omitted, `loadHidden` is asked once, at the first scan. */
  hidden?: HiddenCheck | null;
  loadHidden?: () => Promise<HiddenCheck | null>;
  writer: RegistryWriter;
  now: () => Date;
  /** The folder that holds Headquarters' own folder (production: path.dirname(ROOT)). */
  defaultFolder: string;
  /** Overrides the 30 second limit of a scan. */
  scanDeadlineMs?: number;
}

const realpath = promisify(fs.realpath.native);
const EXPIRED = "The list is out of date; click Find projects again.";
const FIX = `Fix ${REGISTRY_LABEL} first`;

export function createDiscoverService(deps: DiscoverDeps): DiscoverService {
  const reviews = createReviewStore(deps.now);
  let inflight: Promise<ScanAnswer> | undefined;
  let loaded: Promise<HiddenCheck | null> | undefined;
  const hiddenCheck = (): Promise<HiddenCheck | null> | HiddenCheck | null => {
    if (deps.hidden !== undefined) return deps.hidden;
    if (!deps.loadHidden) return null;
    loaded ??= deps.loadHidden();
    return loaded;
  };

  async function doScan(): Promise<ScanAnswer> {
    const folder = await resolveProjectsFolder(deps.settings, deps.defaultFolder);
    if (folder.real === null) {
      return {
        ok: false,
        code: "folder-not-found",
        message: "Projects folder not found",
        hint: "Choose the folder in Settings.",
      };
    }
    const state = await deps.registry.reload();
    if (!state.ok && state.reason !== "missing") return { ok: false, code: "registry-invalid", message: FIX };
    const entries: RegistryEntryInfo[] = [];
    if (state.ok) {
      for (const p of state.projects) {
        let real = path.resolve(p.folder);
        try {
          real = await realpath(p.folder);
        } catch {
          // a missing folder: the registered value is compared
        }
        entries.push({ id: p.id, name: p.name, repo: p.repo, realFolder: real });
      }
    }
    let found: Awaited<ReturnType<typeof scanProjectsFolder>>;
    try {
      found = await scanProjectsFolder({ git: deps.git, hidden: await hiddenCheck() }, folder.real, {
        deadlineMs: deps.scanDeadlineMs ?? DEADLINE_MS,
      });
    } catch (e) {
      console.error(`Project scan failed (${(e as NodeJS.ErrnoException)?.code ?? "error"})`);
      return { ok: false, code: "unreadable", message: "The projects folder could not be read" };
    }
    const rows = classify(found.recognitions, entries);
    const stored: ReviewRow[] = rows.map((row, i) => ({
      row,
      entry: row.group === "addable" ? toEntry(found.recognitions[i] as Recognition, row.id as string) : null,
    }));
    const reviewId = reviews.put(stored);
    const count = (g: string) => rows.filter((r) => r.group === g).length;
    console.log(
      `Project scan: ${found.examined} folders, ${count("addable")} can be added, ${count("registered")} registered, ${count("refused")} cannot be added`,
    );
    return {
      ok: true,
      reviewId,
      rows,
      examined: found.examined,
      truncated: found.truncated,
      notEntered: found.notEntered,
    };
  }

  function scan(): Promise<ScanAnswer> {
    if (!inflight) {
      inflight = doScan()
        .catch((): ScanAnswer => ({ ok: false, code: "unreadable", message: "The projects folder could not be read" }))
        .finally(() => {
          inflight = undefined;
        });
    }
    return inflight;
  }

  async function add(reviewId: string, rowIds: string[]): Promise<AddAnswer> {
    const review = reviews.get(reviewId);
    if (!review) return { ok: false, code: "review-expired", message: EXPIRED };
    const skipped: { name: string; note: string }[] = [];
    const chosen: { name: string; entry: Project }[] = [];
    for (const rowId of rowIds) {
      const item = review.rows.get(rowId);
      if (!item) {
        skipped.push({ name: "Unknown row", note: "Not in the list" });
      } else if (item.row.group !== "addable" || !item.entry) {
        skipped.push({
          name: item.row.folderName,
          note: item.row.group === "registered" ? "Already registered" : "Cannot be added",
        });
      } else {
        chosen.push({ name: item.row.name ?? item.row.folderName, entry: item.entry });
      }
    }
    if (chosen.length === 0) return { ok: true, added: [], skipped };
    const result = await deps.writer.append(chosen.map((c) => c.entry));
    if (!result.ok) {
      return { ok: false, code: result.code, message: result.code === "registry-invalid" ? FIX : result.message };
    }
    const nameOf = new Map(chosen.map((c) => [c.entry, c.name]));
    for (const s of result.skipped) skipped.push({ name: nameOf.get(s.entry) ?? s.entry.name, note: s.note });
    return { ok: true, added: result.added.map((p) => ({ name: p.name, id: p.id })), skipped };
  }

  return {
    projectsFolder: async () => {
      const f = await resolveProjectsFolder(deps.settings, deps.defaultFolder);
      return { path: f.path, isDefault: f.isDefault, found: f.found };
    },
    scan,
    add,
  };
}

/** The registry entry of an addable row: built field by field from what the scan found, with the real folder. */
function toEntry(rec: Recognition, id: string): Project {
  if (!rec.ok) throw new Error("not recognised");
  const base = {
    id,
    name: rec.name,
    folder: rec.realFolder,
    repo: rec.repo,
    defaultBranch: rec.defaultBranch,
    translations: rec.translations,
  };
  if (rec.run === null) return base;
  const opens: RunOpens = rec.run.opens;
  return { ...base, run: { command: [...rec.run.words], opens } };
}
