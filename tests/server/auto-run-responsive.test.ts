// #130 AC 5/6 (T3): an automatic run does not block the event loop, shown without a clock: the loop gets a
// turn between the copy steps and requests are answered while files are still being copied.
// Run: node --test tests/server/auto-run-responsive.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { realCopyFs } from "../../src/server/backup/copy.ts";
import { aharness, enableAuto, FIXTURE, get, type Json, makeRepo, settle } from "../helpers/auto-app.ts";

test("#130 AC5 requests are answered between the copy steps of an automatic run", async () => {
  const ignored: Record<string, string> = {};
  for (let i = 0; i < 200; i++) ignored[`previews/f${i}.png`] = `data ${i}`;
  let created = 0;
  const h = aharness({
    fs: {
      ...realCopyFs,
      open: (p, flags) => {
        if (flags === "wx") created++;
        return realCopyFs.open(p, flags);
      },
    },
    makeProject: (f) => makeRepo(f, { gitignore: FIXTURE.gitignore, tracked: { "CLAUDE.md": "x" }, ignored }),
  });
  await enableAuto(h);

  // How many files were started between two turns of the event loop, at most.
  let seen = 0;
  let largestStep = 0;
  let watching = true;
  const turn = () => {
    largestStep = Math.max(largestStep, created - seen);
    seen = created;
    if (watching) setImmediate(turn);
  };
  setImmediate(turn);

  assert.equal(((await h.service.startAuto(["story"])) as Json).ok, true);
  const answeredAt = new Set<number>();
  while (h.service.isRunActive()) {
    assert.equal((await get(h, "/api/projects")).status, 200);
    answeredAt.add(created);
  }
  watching = false;
  await settle(h);

  // 202 files and the manifest.
  assert.equal(created, 203);
  assert.ok(largestStep <= 1, `${largestStep} files were copied without a turn of the event loop`);
  const during = [...answeredAt].filter((n) => n > 0 && n < created);
  assert.ok(during.length >= 3, `answers during the copy: ${during.length}`);
});
