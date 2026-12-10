// AC15: docs/dev-setup.md matches package.json. Run: node --test tests/repo/dev-setup.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { root } from "../helpers/net.ts";

function read(rel: string): string {
  assert.ok(fs.existsSync(path.join(root, rel)), `missing file: ${rel}`);
  return fs.readFileSync(path.join(root, rel), "utf8");
}

test("AC15 every npm script named in docs/dev-setup.md exists in package.json", () => {
  const doc = read("docs/dev-setup.md");
  const scripts = JSON.parse(read("package.json")).scripts ?? {};
  const named = new Set<string>();
  for (const m of doc.matchAll(/npm run ([\w:-]+)/g)) named.add(m[1]);
  if (/npm start\b/.test(doc)) named.add("start");
  if (/npm test\b/.test(doc)) named.add("test");
  for (const s of ["dev", "check", "build"]) assert.ok(named.has(s), `doc does not mention npm run ${s}`);
  for (const n of named) assert.ok(n in scripts, `doc names script "${n}" that package.json lacks`);
});

test("AC15 docs/dev-setup.md covers Node 26, npm ci, address and port variable", () => {
  const doc = read("docs/dev-setup.md");
  assert.match(doc, /Node(\.js)? 26/);
  assert.match(doc, /npm ci/);
  assert.match(doc, /127\.0\.0\.1/);
  assert.match(doc, /HQ_PORT/);
  assert.match(doc, /nodejs\.org/);
  assert.match(doc, /in use/i);
});

test("AC15 README links to docs/dev-setup.md", () => {
  assert.match(read("README.md"), /docs\/dev-setup\.md/);
});
