// Test preload for #129: `node --import <file URL of this file> tools/channel/relay.ts ...`. Makes chosen fs
// calls on the channel store fail, or changes the store in the middle of a cleanup. Without any of the
// variables below it changes nothing; it only logs.
//   HQ_TEST_HOOK_LOG               file that gets one line per observed event
//   HQ_TEST_RENAME_FAILS           "always" or a number: that many renames ONTO the store throw
//   HQ_TEST_RENAME_CODE            their error code (default EPERM)
//   HQ_TEST_CHANGE_ON_RENAME_FAIL  "1": the first failing rename also appends HQ_TEST_APPEND_LINE to the store
//   HQ_TEST_CHANGE_AFTER_TMP       "append" (append HQ_TEST_APPEND_LINE) or "touch" (only the mtime): the store
//                                  changes right after the temporary file is written
//   HQ_TEST_TMP_WRITE_FAILS        "1": writing the temporary file stops half way with ENOSPC
//   HQ_TEST_READ_FAILS             a number: that many reads of the store throw HQ_TEST_READ_CODE (default EPERM)
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";

const env = process.env;
if (!env.HQ_CHANNEL_STORE) throw new Error("HQ_CHANNEL_STORE is not set");
const store = path.resolve(env.HQ_CHANNEL_STORE);
const real = {
  rename: fs.renameSync,
  write: fs.writeFileSync,
  read: fs.readFileSync,
  append: fs.appendFileSync,
  utimes: fs.utimesSync,
};

const log = (what: string) => {
  if (env.HQ_TEST_HOOK_LOG) real.append(env.HQ_TEST_HOOK_LOG, `${what}\n`);
};
const isStore = (p: unknown) => typeof p === "string" && path.resolve(p) === store;
const isTmp = (p: unknown) =>
  typeof p === "string" && path.basename(p).startsWith(`.${path.basename(store)}.`) && p.endsWith(".tmp");
const fail = (code: string) => Object.assign(new Error(`${code}: injected by the test`), { code });
const appendLine = () => real.append(store, `${env.HQ_TEST_APPEND_LINE}\n`);

let renameFails = env.HQ_TEST_RENAME_FAILS === "always" ? Infinity : Number(env.HQ_TEST_RENAME_FAILS ?? 0);
let changeOnFail = env.HQ_TEST_CHANGE_ON_RENAME_FAIL === "1";
let readFails = Number(env.HQ_TEST_READ_FAILS ?? 0);

fs.renameSync = (from, to) => {
  if (isStore(to)) {
    if (renameFails > 0) {
      renameFails -= 1;
      log("rename-failed");
      if (changeOnFail) {
        changeOnFail = false;
        appendLine();
      }
      throw fail(env.HQ_TEST_RENAME_CODE ?? "EPERM");
    }
    real.rename(from, to);
    log("renamed");
    return;
  }
  real.rename(from, to);
};

fs.writeFileSync = ((file: fs.PathOrFileDescriptor, data: string, options?: fs.WriteFileOptions) => {
  if (isTmp(file)) {
    if (env.HQ_TEST_TMP_WRITE_FAILS === "1") {
      real.write(file, data.slice(0, Math.floor(data.length / 2)), options);
      log("tmp-failed");
      throw fail("ENOSPC");
    }
    real.write(file, data, options);
    log("tmp-written");
    if (env.HQ_TEST_CHANGE_AFTER_TMP === "append") appendLine();
    if (env.HQ_TEST_CHANGE_AFTER_TMP === "touch") {
      const other = new Date(Date.now() - 3_600_000);
      real.utimes(store, other, other);
    }
    return;
  }
  real.write(file, data, options);
}) as typeof fs.writeFileSync;

fs.readFileSync = ((file: fs.PathOrFileDescriptor, options?: unknown) => {
  if (isStore(file) && readFails > 0) {
    readFails -= 1;
    log("read-failed");
    throw fail(env.HQ_TEST_READ_CODE ?? "EPERM");
  }
  return real.read(file, options as never);
}) as typeof fs.readFileSync;

syncBuiltinESMExports();
