// The published phone app (#117, ADR 0014 rules 36 to 41): what the publish script writes and the relay reads.
// The folder holds app.json and <sha256>.apk. node: modules and files in tools/ only (D9).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { refuseInsideRepo } from "./outside-repo.ts";

export const APP_ID = "app.headquarters.mobile";
export const APP_FILE = "app.json";
export const MAX_APK_BYTES = 209_715_200; // 200 MB
export const MAX_VERSION_CODE = 2_100_000_000; // Android's limit
export const VERSION_NAME_RE = /^(\d{1,4})\.(\d{1,4})\.(\d{1,4})$/;
const MAX_JSON_BYTES = 4096;
const SHA_RE = /^[0-9a-f]{64}$/;

/** What the relay sends about the published app. */
export interface PublishedApp {
  applicationId: string;
  versionCode: number;
  versionName: string;
  size: number;
  sha256: string;
}

export type Published = { app: PublishedApp; apk: fs.promises.FileHandle } | "none" | "broken";

export const defaultAppFolder = (): string => path.join(os.homedir(), ".headquarters", "channel", "app");

/** Throws when the folder is the repository or inside it, also through a link. */
export function refuseAppFolderInsideRepo(folder: string): void {
  refuseInsideRepo(path.join(folder, APP_FILE), "app folder");
}

export const isWholeNumber = (v: unknown, max: number): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= max;

/** The checked content of app.json, or null. Other fields are dropped. */
function parseApp(value: unknown): PublishedApp | null {
  if (typeof value !== "object" || value === null) return null;
  const { v, applicationId, versionCode, versionName, size, sha256 } = value as Record<string, unknown>;
  if (v !== 1 || applicationId !== APP_ID) return null;
  if (!isWholeNumber(versionCode, MAX_VERSION_CODE) || !isWholeNumber(size, MAX_APK_BYTES)) return null;
  if (typeof versionName !== "string" || !VERSION_NAME_RE.test(versionName)) return null;
  if (typeof sha256 !== "string" || !SHA_RE.test(sha256)) return null;
  return { applicationId, versionCode, versionName, size, sha256 };
}

async function readApp(file: string): Promise<PublishedApp | "none" | "broken"> {
  let handle: fs.promises.FileHandle;
  try {
    handle = await fs.promises.open(file, "r");
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR" ? "none" : "broken";
  }
  try {
    if (!(await handle.stat()).isFile()) return "broken";
    const buffer = Buffer.alloc(MAX_JSON_BYTES + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    if (length > MAX_JSON_BYTES) return "broken";
    const text = new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, length));
    return parseApp(JSON.parse(text)) ?? "broken";
  } catch {
    return "broken";
  } finally {
    await handle.close().catch(() => {});
  }
}

/** The published app with its APK opened and checked through one handle, which the caller closes. */
export async function openPublished(folder: string): Promise<Published> {
  const app = await readApp(path.join(folder, APP_FILE));
  if (typeof app === "string") return app;
  let apk: fs.promises.FileHandle | undefined;
  try {
    // The file name is the checked hash: nothing else can reach the path.
    apk = await fs.promises.open(path.join(folder, `${app.sha256}.apk`), "r");
    const st = await apk.stat();
    if (st.isFile() && st.size === app.size) return { app, apk };
  } catch {
    // missing or unreadable
  }
  await apk?.close().catch(() => {});
  return "broken";
}
