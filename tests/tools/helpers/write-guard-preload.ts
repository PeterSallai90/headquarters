// Preload for spawned test children: NODE_OPTIONS=--import <this file>. Any write to HQ_GUARD_PATH
// is appended to the marker file HQ_GUARD_MARKER, which the test run checks afterwards.
import fs from "node:fs";
import { installWriteGuard } from "./write-guard.ts";

const guarded = process.env.HQ_GUARD_PATH;
const marker = process.env.HQ_GUARD_MARKER;
if (guarded && marker) {
  const append = fs.appendFileSync.bind(fs); // captured before the wrapping
  installWriteGuard(guarded, (op) => append(marker, `${op}\n`));
}
