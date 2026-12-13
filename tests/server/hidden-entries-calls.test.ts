// #73 review: the (blocking) hidden check is asked only for folders and links, never for plain files.
// Run: node --test tests/server/hidden-entries-calls.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { listFolders } from "../../src/server/folders.ts";

test("the check is never called for plain files", async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "hq-calls-"));
  fs.mkdirSync(path.join(d, "a"));
  fs.mkdirSync(path.join(d, "b"));
  for (let i = 0; i < 20; i++) fs.writeFileSync(path.join(d, `file${i}.txt`), "x");
  const seen: string[] = [];
  const r = await listFolders(d, {
    hidden: (abs: string) => {
      seen.push(path.basename(abs));
      return false;
    },
  });
  assert.deepEqual(r.ok && r.folders, ["a", "b"]);
  assert.deepEqual(seen.sort(), ["a", "b"]);
});
