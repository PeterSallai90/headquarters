import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { StartupError } from "./errors.ts";

/** The server only ever listens on this address. It is a constant, never read from the environment. */
export const HOST = "127.0.0.1";
export const DEFAULT_PORT = 5190;

/** Project root: the same folder whether this runs from src/server or dist/src/server (ADR 0021 rule 2). */
const twoUp = resolve(import.meta.dirname, "..", "..");
export const ROOT = existsSync(join(twoUp, "package.json")) ? twoUp : resolve(twoUp, "..");
export const UI_DIST = join(ROOT, "dist", "ui");
export const UI_SRC = join(ROOT, "src", "ui");

/** Reads HQ_PORT (whole number 1 to 65535); the default applies when it is not set. */
export function readPort(env: NodeJS.ProcessEnv): number {
  const raw = env.HQ_PORT;
  if (raw === undefined) return DEFAULT_PORT;
  const port = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new StartupError("HQ_PORT must be a whole number from 1 to 65535.");
  }
  return port;
}

/** The owner's local project list (gitignored) and the labels used in messages instead of real paths. */
export const REGISTRY_FILE = join(ROOT, "config", "local", "projects.json");
export const REGISTRY_LABEL = "config/local/projects.json";
export const EXAMPLE_LABEL = "config/projects.example.json";

/** The owner's local settings (gitignored with the rest of config/local). The path never reaches the page. */
export const SETTINGS_FILE = join(ROOT, "config", "local", "settings.json");

/** Local log of GitHub writes (gitignored: data/ is ignored). The path never reaches the page or a message. */
export const WRITE_LOG_FILE = join(ROOT, "data", "github-writes.jsonl");

/** Local log of backup runs (gitignored: data/ is ignored). No file names, paths or contents. */
export const BACKUP_LOG_FILE = join(ROOT, "data", "backups.jsonl");

/** Local log of restores (gitignored: data/ is ignored). Relative paths from the manifest only; no contents. */
export const RESTORE_LOG_FILE = join(ROOT, "data", "restores.jsonl");
