// Manifest v1 of a backup (ADR 0007 addendum): headquarters-backup.json beside the files/ folder,
// written last, so a backup without a valid manifest is not complete.
import type { BackupSource, SkipReason } from "../../shared/api.ts";

export const MANIFEST_NAME = "headquarters-backup.json";
export const BACKUP_ID = /^\d{4}-\d{2}-\d{2}_\d{6}$/;

export interface ManifestFile {
  path: string;
  source: BackupSource;
  size: number;
  mtime: string;
  sha256: string;
}
export interface Manifest {
  format: "headquarters-backup";
  version: 1;
  kind: "manual" | "auto";
  project: string;
  backupId: string;
  createdAt: string;
  rules: { excluded: string[]; alwaysIncluded: string[] };
  files: ManifestFile[];
  excluded: { path: string; rule: string }[];
  skipped: { path: string; reason: SkipReason }[];
  totals: {
    files: number;
    bytes: number;
    skipped: number;
    bySource: Record<BackupSource, { files: number; bytes: number }>;
  };
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isCount = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;
const SOURCES = new Set(["ignored", "tracked", "untracked"]);

/** Hand-written validator. Returns the manifest, or null when anything is missing or of the wrong type. */
export function parseManifest(text: string, expect: { project: string; backupId: string }): Manifest | null {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(json)) return null;
  if (json.format !== "headquarters-backup" || json.version !== 1) return null;
  if (json.kind !== "manual" && json.kind !== "auto") return null;
  if (json.project !== expect.project || json.backupId !== expect.backupId) return null;
  if (typeof json.createdAt !== "string" || Number.isNaN(Date.parse(json.createdAt))) return null;
  const rules = json.rules;
  if (!isRecord(rules) || !Array.isArray(rules.excluded) || !Array.isArray(rules.alwaysIncluded)) return null;
  if (!Array.isArray(json.files) || !Array.isArray(json.excluded) || !Array.isArray(json.skipped)) return null;
  for (const f of json.files) {
    if (!isRecord(f) || typeof f.path !== "string" || typeof f.sha256 !== "string" || typeof f.mtime !== "string") {
      return null;
    }
    if (!isCount(f.size) || typeof f.source !== "string" || !SOURCES.has(f.source)) return null;
  }
  const totals = json.totals;
  if (!isRecord(totals) || !isCount(totals.files) || !isCount(totals.bytes) || !isCount(totals.skipped)) return null;
  if (!isRecord(totals.bySource)) return null;
  return json as unknown as Manifest;
}
