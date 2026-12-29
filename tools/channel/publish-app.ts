// Publishes the built phone app for the relay (#117, ADR 0014 rules 36 to 38): the APK under its hash and
// app.json, in the app folder outside the repository. The only writer of that folder. Starts no other program.
// Run: node tools/channel/publish-app.ts --help   (node: modules and files in tools/ only, D9)
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  APP_FILE,
  APP_ID,
  defaultAppFolder,
  isWholeNumber,
  MAX_APK_BYTES,
  MAX_VERSION_CODE,
  openPublished,
  refuseAppFolderInsideRepo,
  VERSION_NAME_RE,
} from "./app-release.ts";

const HELP = `Publish the phone app for the channel relay

Publish: node tools/channel/publish-app.ts [--build <folder>]
Help:    node tools/channel/publish-app.ts --help

--build <folder>  where Gradle put the app, default phone-app/app/build/outputs/apk/debug of this repository.
                  Two files are read there: output-metadata.json and app-debug.apk. The CI build is refused.
HQ_RELAY_APP      folder the app is published to, default <home>/.headquarters/channel/app (never in the
                  repository). The relay needs the same value.
`;

const APK_NAME = "app-debug.apk";
const INFO_NAME = "output-metadata.json";
const ZIP_START = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const CHUNK = 1 << 20;
const RENAME_ATTEMPTS = 20;
const RENAME_PAUSE_MS = 100;

const NO_BUILD = "no built app found. Build it first: in phone-app, run gradlew.bat assembleDebug";
const BAD_INFO = "the build information is not valid. Build the app again";
const BAD_APK = "the built file is not a usable APK";
export const NOT_WRITTEN = "the app could not be published. The version published before is unchanged";

/** A fixed text without a path. */
export class Refused extends Error {}
/** With onlyHigher: the published version is the same or higher. */
export class NotHigher extends Refused {}

interface Version {
  versionCode: number;
  versionName: string;
}

const isMissing = (e: unknown): boolean => ["ENOENT", "ENOTDIR"].includes((e as NodeJS.ErrnoException).code ?? "");

async function readInfo(file: string): Promise<Version> {
  let info: Record<string, unknown>;
  try {
    info = JSON.parse(await fs.promises.readFile(file, "utf8")) as Record<string, unknown>;
  } catch (e) {
    throw new Refused(isMissing(e) ? NO_BUILD : BAD_INFO);
  }
  if (typeof info !== "object" || info === null) throw new Refused(BAD_INFO);
  if (info.applicationId === `${APP_ID}.ci`)
    throw new Refused("this is the CI build. It can never update the app. Build without -PciBuild");
  if (info.applicationId !== APP_ID) throw new Refused("this build is not Headquarters mobile");
  const elements = info.elements;
  if (!Array.isArray(elements) || elements.length !== 1) throw new Refused(BAD_INFO);
  const { versionCode, versionName, outputFile } = (elements[0] ?? {}) as Record<string, unknown>;
  // the name in the file is only compared, never opened
  if (outputFile !== APK_NAME || typeof versionName !== "string") throw new Refused(BAD_INFO);
  const parts = VERSION_NAME_RE.exec(versionName);
  if (!parts || !isWholeNumber(versionCode, MAX_VERSION_CODE)) throw new Refused(BAD_INFO);
  if (versionCode !== Number(parts[1]) * 1_000_000 + Number(parts[2]) * 10_000 + Number(parts[3]))
    throw new Refused(BAD_INFO);
  return { versionCode, versionName };
}

async function openApk(file: string): Promise<fs.promises.FileHandle> {
  let handle: fs.promises.FileHandle;
  try {
    handle = await fs.promises.open(file, "r");
  } catch (e) {
    throw new Refused(isMissing(e) ? NO_BUILD : BAD_APK);
  }
  try {
    const st = await handle.stat();
    const start = Buffer.alloc(ZIP_START.length);
    if (!st.isFile() || st.size < 1 || st.size > MAX_APK_BYTES) throw new Refused(BAD_APK);
    await handle.read(start, 0, start.length, 0);
    if (!start.equals(ZIP_START)) throw new Refused(BAD_APK);
    return handle;
  } catch (e) {
    await handle.close().catch(() => {});
    throw e instanceof Refused ? e : new Refused(BAD_APK);
  }
}

/** Writes all of [data]: one write call may take only a part. */
async function writeAll(to: fs.promises.FileHandle, data: Buffer): Promise<void> {
  for (let done = 0; done < data.length; ) done += (await to.write(data, done, data.length - done)).bytesWritten;
}

/** Copies the open APK to [target] and flushes it; size and hash are of the copied bytes. */
async function copy(from: fs.promises.FileHandle, target: string): Promise<{ size: number; sha256: string }> {
  const hash = crypto.createHash("sha256");
  const buffer = Buffer.alloc(CHUNK);
  let size = 0;
  const to = await fs.promises.open(target, "wx");
  try {
    for (;;) {
      const { bytesRead } = await from.read(buffer, 0, buffer.length, size);
      if (bytesRead === 0) break;
      size += bytesRead;
      if (size > MAX_APK_BYTES) throw new Refused(BAD_APK);
      const part = buffer.subarray(0, bytesRead);
      hash.update(part);
      await writeAll(to, part);
    }
    await to.sync();
  } finally {
    await to.close();
  }
  return { size, sha256: hash.digest("hex") };
}

async function sameHash(file: string, sha256: string): Promise<boolean> {
  try {
    const hash = crypto.createHash("sha256");
    for await (const part of fs.createReadStream(file)) hash.update(part as Buffer);
    return hash.digest("hex") === sha256;
  } catch {
    return false;
  }
}

/** On Windows a file that is being read or scanned cannot be replaced for a moment. */
async function replace(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fs.promises.rename(from, to);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (attempt >= RENAME_ATTEMPTS || (code !== "EPERM" && code !== "EBUSY")) throw e;
      await sleep(RENAME_PAUSE_MS);
    }
  }
}

const remove = (file: string): Promise<void> => fs.promises.unlink(file).catch(() => {});

async function write(apk: fs.promises.FileHandle, version: Version, folder: string): Promise<number> {
  await fs.promises.mkdir(folder, { recursive: true });
  const temp = (): string => path.join(folder, `${crypto.randomUUID()}.tmp`);
  const apkTemp = temp();
  const infoTemp = temp();
  let added: string | undefined; // an APK this run put there, removed again if app.json cannot name it
  try {
    const { size, sha256 } = await copy(apk, apkTemp);
    const target = path.join(folder, `${sha256}.apk`);
    const there = fs.existsSync(target);
    if (!there || !(await sameHash(target, sha256))) {
      await replace(apkTemp, target);
      if (!there) added = target;
    }
    const info = { v: 1, applicationId: APP_ID, ...version, size, sha256, published: new Date().toISOString() };
    await fs.promises.writeFile(infoTemp, `${JSON.stringify(info)}\n`, { flag: "wx", flush: true });
    await replace(infoTemp, path.join(folder, APP_FILE));
    added = undefined;
    for (const name of await fs.promises.readdir(folder).catch(() => [])) {
      const old = /^[0-9a-f]{64}\.apk$/.test(name) && name !== `${sha256}.apk`;
      if (old || name.endsWith(".tmp")) await remove(path.join(folder, name));
    }
    return size;
  } finally {
    await remove(apkTemp);
    await remove(infoTemp);
    if (added) await remove(added);
  }
}

/** Refuses a version that is not higher than the published one; nothing usable published refuses nothing. */
async function refuseNotHigher(version: Version, folder: string): Promise<void> {
  const published = await openPublished(folder);
  if (typeof published === "string") return;
  await published.apk.close().catch(() => {});
  if (version.versionCode <= published.app.versionCode)
    throw new NotHigher("the published version is the same or higher");
}

/**
 * Publishes what is in [build] to [folder] and returns the line to print. With onlyHigher (the automatic
 * publish, #215) only a version higher than the published one is written.
 */
export async function publish(build: string, folder: string, options: { onlyHigher?: boolean } = {}): Promise<string> {
  const apkFile = path.join(build, APK_NAME);
  if (!fs.existsSync(apkFile)) throw new Refused(NO_BUILD);
  const version = await readInfo(path.join(build, INFO_NAME));
  const apk = await openApk(apkFile);
  try {
    try {
      refuseAppFolderInsideRepo(folder);
    } catch {
      throw new Refused("the app folder must be outside the repository");
    }
    if (options.onlyHigher) await refuseNotHigher(version, folder);
    let size: number;
    try {
      size = await write(apk, version, folder);
    } catch (e) {
      throw e instanceof Refused ? e : new Refused(NOT_WRITTEN);
    }
    return (
      `Published version ${version.versionName} (version code ${version.versionCode}, ` +
      `${(size / 1_048_576).toFixed(1)} MB). On the phone: PCs, "Check for update".`
    );
  } finally {
    await apk.close().catch(() => {});
  }
}

function fail(text: string): void {
  process.stderr.write(`error: ${text}\n`);
  process.exitCode = 1;
}

async function main(argv: string[]): Promise<void> {
  let build = path.resolve(import.meta.dirname, "..", "..", "phone-app", "app", "build", "outputs", "apk", "debug");
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === "--help" || t === "-h" || t === "help") {
      process.stdout.write(HELP);
      return;
    }
    if (t !== "--build") return fail("unknown option. Run with --help for usage");
    i += 1;
    if (!argv[i]) return fail("--build needs a folder. Run with --help for usage");
    build = argv[i];
  }
  const folder = process.env.HQ_RELAY_APP;
  if (folder === "") return fail("HQ_RELAY_APP is set but empty");
  try {
    process.stdout.write(`${await publish(build, folder ?? defaultAppFolder())}\n`);
  } catch (e) {
    fail(e instanceof Refused ? e.message : NOT_WRITTEN);
  }
}

if (import.meta.main) await main(process.argv.slice(2));
