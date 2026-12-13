// #45 AC7: a folder with 10,000 entries is shown in pages of 500, sorted before paging, fast.
// Run: node --test tests/server/files-large.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { before, test } from "node:test";
import { filesFixture, files as get, type Listing, listing, q } from "../helpers/files-app.ts";

const pad = (i: number) => String(i).padStart(5, "0");
// Folders "Dir-00000"/"dir-00001"..., files "File-...txt"/"file-...txt": same letters, mixed case; the number decides.
const folderName = (i: number) => `${i % 2 ? "dir" : "Dir"}-${pad(i)}`;
const fileName = (i: number) => `${i % 2 ? "file" : "File"}-${pad(i)}.txt`;
const expected = [
  ...Array.from({ length: 1000 }, (_, i) => folderName(i)),
  ...Array.from({ length: 9000 }, (_, i) => fileName(i)),
];

let f: ReturnType<typeof filesFixture>;
before(
  () => {
    f = filesFixture((root) => {
      const big = path.join(root, "big");
      fs.mkdirSync(big);
      for (let i = 0; i < 1000; i++) fs.mkdirSync(path.join(big, folderName(i)));
      for (let i = 0; i < 9000; i++) fs.writeFileSync(path.join(big, fileName(i)), "");
    });
  },
  { timeout: 300_000 },
);

test("AC7 page 1 of 10,000 entries has 500 rows, folders first, and appears within 2 seconds", async () => {
  const t0 = performance.now();
  const res = await get(f, q({ path: "big" }));
  const ms = performance.now() - t0;
  assert.equal(res.status, 200);
  const l = (await res.json()) as Listing;
  assert.ok(ms < 2000, `first page took ${Math.round(ms)} ms`);
  assert.equal(l.total, 10000);
  assert.equal(l.pageCount, 20);
  assert.equal(l.pageSize, 500);
  assert.equal(l.page, 1);
  assert.deepEqual(
    l.rows.map((r) => r.name),
    expected.slice(0, 500),
  );
  assert.ok(l.rows.every((r) => r.type === "Folder"));
});

test("AC7 sorting is applied to the whole folder before paging (page 2, 3 and the last page)", async () => {
  for (const page of [2, 3, 20]) {
    const l = await listing(f, q({ path: "big", page: String(page) }));
    assert.equal(l.page, page);
    assert.equal(l.rows.length, 500);
    assert.deepEqual(
      l.rows.map((r) => r.name),
      expected.slice((page - 1) * 500, page * 500),
      `page ${page}`,
    );
  }
  assert.equal((await listing(f, q({ path: "big", page: "2" }))).rows[0]?.name, expected[500]);
  assert.equal((await listing(f, q({ path: "big", page: "3" }))).rows[0]?.type, "Text");
});

test("AC7 an invalid page number shows the first page, a too-large one the last page, never an error", async () => {
  for (const page of ["0", "abc", "-1", "", "1.5", "2e1", "00"]) {
    const res = await get(f, `?path=big&page=${encodeURIComponent(page)}`);
    assert.equal(res.status, 200, page);
    const l = (await res.json()) as Listing;
    assert.equal(l.page, 1, `page=${page}`);
    assert.equal(l.rows[0]?.name, expected[0]);
  }
  for (const page of ["21", "99", "999999999"]) {
    const l = await listing(f, q({ path: "big", page }));
    assert.equal(l.page, 20, `page=${page}`);
    assert.equal(l.rows.at(-1)?.name, expected.at(-1));
  }
});

test("AC7 a folder of 500 entries or less has one page; the page number is clamped to 1", async () => {
  const small = filesFixture((root) => {
    for (let i = 0; i < 500; i++) fs.writeFileSync(path.join(root, `f${pad(i)}.txt`), "");
  });
  const l = await listing(small, "?page=5");
  assert.equal(l.total, 500);
  assert.equal(l.pageCount, 1);
  assert.equal(l.page, 1);
  assert.equal(l.rows.length, 500);
  fs.writeFileSync(path.join(small.root, "f99999.txt"), "");
  const two = await listing(small, "?page=2");
  assert.equal(two.pageCount, 2);
  assert.deepEqual(
    two.rows.map((r) => r.name),
    ["f99999.txt"],
  );
});
