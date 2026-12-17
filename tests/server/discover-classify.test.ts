// #96 AC6, AC7, AC8, AC18: classify() is a pure function (ADR 0013 rule 6).
// Run: node --test tests/server/discover-classify.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { classify } from "../../src/server/discover/classify.ts";

const rec = (folderName: string, over: Record<string, unknown> = {}) => ({
  folderName,
  realFolder: `/p/${folderName}`,
  ok: true,
  name: folderName,
  id: folderName,
  repo: `o/${folderName}`,
  defaultBranch: "main",
  stack: "node",
  aiTeam: false,
  run: { words: ["npm", "run", "dev"], opens: "web" },
  translations: "none",
  ...over,
});
const run = (recs: unknown[], reg: unknown[] = []) => classify(recs as never, reg as never) as any[];
const byName = (rows: any[], n: string) => rows.find((r) => r.folderName === n);

test("AC6 a recognised folder is addable and ticked, with its suggestion", () => {
  const [r] = run([rec("alpha")]);
  assert.equal(r.group, "addable");
  assert.equal(r.ticked, true);
  assert.equal(r.id, "alpha");
  assert.equal(r.repo, "o/alpha");
});
test("AC6 each refusal gives its reason and group refused, never ticked", () => {
  for (const reason of ["not-git", "no-github-remote", "bad-id", "unreadable"]) {
    const [r] = run([{ folderName: "x", realFolder: "/p/x", ok: false, reason }]);
    assert.equal(r.group, "refused", reason);
    assert.equal(r.reason, reason);
    assert.ok(r.reasonText.length > 3);
    assert.equal(r.ticked, false);
  }
  const texts = ["not-git", "no-github-remote", "bad-id", "unreadable"].map(
    (reason) => run([{ folderName: "x", realFolder: "/p/x", ok: false, reason }])[0].reasonText,
  );
  assert.match(texts[1], /No GitHub remote/);
  assert.equal(new Set(texts).size, 4);
});
test("AC7 same real folder as a registry entry: already registered, not ticked, entry name in the note", () => {
  const rows = run([rec("alpha")], [{ id: "a", name: "Registered A", repo: "z/z", realFolder: "/p/alpha" }]);
  assert.equal(rows[0].group, "registered");
  assert.equal(rows[0].ticked, false);
  assert.match(rows[0].note, /Registered A/);
});
test("AC7 same repo in a different case: already registered", () => {
  const rows = run([rec("alpha", { repo: "O/Alpha" })], [{ id: "a", name: "A", repo: "o/alpha", realFolder: "/q/a" }]);
  assert.equal(rows[0].group, "registered");
});
test("AC8 two folders with the same repo: the second is unticked with 'same repo as <name>'", () => {
  const rows = run([rec("one", { repo: "o/same", name: "First" }), rec("two", { repo: "O/SAME" })]);
  assert.equal(byName(rows, "one").ticked, true);
  assert.equal(byName(rows, "two").group, "addable");
  assert.equal(byName(rows, "two").ticked, false);
  assert.equal(byName(rows, "two").note, "same repo as First");
});
test("AC8 a slug clash gets -2 and -3, also against ids already in the registry", () => {
  const rows = run(
    [
      rec("a1", { id: "app", repo: "o/1" }),
      rec("a2", { id: "app", repo: "o/2" }),
      rec("a3", { id: "app", repo: "o/3" }),
    ],
    [{ id: "app", name: "Old", repo: "z/z", realFolder: "/q/old" }],
  );
  assert.deepEqual(rows.map((r) => r.id).sort(), ["app-2", "app-3", "app-4"]);
  assert.ok(rows.every((r) => r.ticked));
});
test("AC18 no run suggestion: still addable and ticked, run is null, note 'no way to run set'", () => {
  const [r] = run([rec("plain", { run: null, stack: "unknown" })]);
  assert.equal(r.group, "addable");
  assert.equal(r.ticked, true);
  assert.equal(r.run, null);
  assert.match(r.note, /no way to run set/);
});
test("AC13 no folders: no rows", () => assert.deepEqual(run([]), []));
test("AC6 row ids are r1..rN, unique, and rows carry no absolute path", () => {
  const rows = run([rec("a"), rec("b"), { folderName: "c", realFolder: "/p/c", ok: false, reason: "not-git" }]);
  assert.deepEqual(rows.map((r) => r.rowId).sort(), ["r1", "r2", "r3"]);
  assert.ok(!JSON.stringify(rows).includes("/p/"));
});
