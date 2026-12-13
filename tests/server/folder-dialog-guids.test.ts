// #73: the COM identifiers in the folder dialog script must match the documented Windows values.
// Run: node --test tests/server/folder-dialog-guids.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { DIALOG_ARGS } from "../../src/server/folder-dialog.ts";

test("the script holds the exact COM GUIDs of FileOpenDialog, IFileOpenDialog and IShellItem", () => {
  const script = Buffer.from(DIALOG_ARGS[5] as string, "base64").toString("utf16le");
  const guids = [...script.matchAll(/Guid\("([0-9A-Fa-f-]{36})"\)/g)].map((m) => (m[1] as string).toUpperCase());
  assert.deepEqual(guids.sort(), [
    "43826D1E-E718-42EE-BC55-A1E261C37BFE",
    "D57C7288-D4AD-4768-BE02-9D969532D960",
    "DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7",
  ]);
});
