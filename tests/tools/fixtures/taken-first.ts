// Test preload for #128: `node --import <file URL of this file> tools/channel/relay.ts ...`. Right before the
// relay appends its own `taken` event, another listener's `taken` event for the same message is appended (what
// happens when a lock is broken as stale during PC standby). HQ_TEST_HOOK_LOG gets "other-took".
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";

if (!process.env.HQ_CHANNEL_STORE) throw new Error("HQ_CHANNEL_STORE is not set");
const store = path.resolve(process.env.HQ_CHANNEL_STORE);
const append = fs.appendFileSync;

fs.appendFileSync = ((file: fs.PathOrFileDescriptor, data: string, options?: fs.WriteFileOptions) => {
  if (typeof file === "string" && path.resolve(file) === store) {
    const own = data
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { type: string; id: string })
      .find((e) => e.type === "taken");
    if (own) {
      const other = { type: "taken", id: own.id, by: "listener-other", at: new Date().toISOString() };
      append(store, `${JSON.stringify(other)}\n`);
      if (process.env.HQ_TEST_HOOK_LOG) append(process.env.HQ_TEST_HOOK_LOG, "other-took\n");
    }
  }
  append(file, data, options);
}) as typeof fs.appendFileSync;

syncBuiltinESMExports();
