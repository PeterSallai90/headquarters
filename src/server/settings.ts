// The settings file (ADR 0007): config/local/settings.json, written by Headquarters with a temp file
// and a rename. The project registry stays read-only (ADR 0003 rule 4).
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const SETTINGS_NOTICE = "The settings file could not be read; the backup folder is not set.";

export interface Settings {
  backupFolder: string | null;
  notice: string | null;
}
export interface SettingsStore {
  /** Never throws. */
  read(): Promise<Settings>;
  setBackupFolder(real: string): Promise<void>;
}

const RETRY_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function parse(text: string): string | null | undefined {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof json !== "object" || json === null || Array.isArray(json)) return undefined;
  const backup = (json as Record<string, unknown>).backup;
  if (backup === undefined) return null;
  if (typeof backup !== "object" || backup === null || Array.isArray(backup)) return undefined;
  const folder = (backup as Record<string, unknown>).folder;
  if (folder === undefined || folder === null) return null;
  return typeof folder === "string" && folder !== "" ? folder : undefined;
}

export function createSettingsStore(file: string): SettingsStore {
  let chain: Promise<unknown> = Promise.resolve();

  async function read(): Promise<Settings> {
    let text: string;
    try {
      text = await fs.promises.readFile(file, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return { backupFolder: null, notice: null };
      return { backupFolder: null, notice: SETTINGS_NOTICE };
    }
    const folder = parse(text);
    if (folder === undefined) return { backupFolder: null, notice: SETTINGS_NOTICE };
    return { backupFolder: folder, notice: null };
  }

  async function write(real: string): Promise<void> {
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${crypto.randomUUID()}`;
    try {
      const handle = await fs.promises.open(tmp, "wx");
      try {
        await handle.writeFile(`${JSON.stringify({ version: 1, backup: { folder: real } }, null, 2)}\n`, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
      for (let attempt = 0; ; attempt++) {
        try {
          await fs.promises.rename(tmp, file);
          return;
        } catch (e) {
          const code = (e as NodeJS.ErrnoException).code ?? "";
          if (attempt >= 3 || !RETRY_CODES.has(code)) throw e;
          await sleep(100);
        }
      }
    } catch (e) {
      await fs.promises.unlink(tmp).catch(() => {});
      throw e;
    }
  }

  return {
    read,
    setBackupFolder(real) {
      const run = chain.then(() => write(real));
      chain = run.catch(() => {});
      return run;
    },
  };
}
