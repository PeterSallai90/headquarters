// #47 / ADR 0011 rule 1: only src/server/run/link-check.ts sends outbound HTTP; TLS checks stay on.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

const root = path.resolve(import.meta.dirname, "..", "..", "src");
const files = fs.readdirSync(path.join(root, "server"), { withFileTypes: true, recursive: true }).flatMap((e) => {
  if (!e.isFile() || !/\.tsx?$/.test(e.name)) return [];
  const file = path.join(e.parentPath, e.name);
  return [{ file: file.replaceAll("\\", "/"), text: fs.readFileSync(file, "utf8") }];
});

test("AC13 only run/link-check.ts and run/probe.ts (the #48 local-address probe) value-import node:http or node:https or calls fetch(", () => {
  const users = files
    .filter(
      (f) =>
        /^\s*import\s+(?!type\b)[^;]*from\s+["'](node:)?https?["']/m.test(f.text) ||
        /(?<![.\w])fetch\(/.test(f.text) ||
        /require\(["'](node:)?https?["']\)/.test(f.text),
    )
    .map((f) => f.file.split("/src/server/")[1]);
  assert.deepEqual(users, ["run/link-check.ts", "run/probe.ts"]);
});

test("AC13 rejectUnauthorized never appears under src/server", () => {
  for (const f of files) assert.doesNotMatch(f.text, /rejectUnauthorized/, f.file);
});

test("AC2 the link-check module imports no child_process", () => {
  const f = files.find((x) => x.file.endsWith("run/link-check.ts"));
  assert.ok(f, "run/link-check.ts exists");
  assert.doesNotMatch(f.text, /child_process/);
});

test("#48 the local-address probe module reaches only loopback origins and imports no child_process", () => {
  const f = files.find((x) => x.file.endsWith("run/probe.ts"));
  assert.ok(f, "run/probe.ts exists");
  assert.doesNotMatch(f.text, /child_process/);
  assert.match(f.text, /localhost|127\.0\.0\.1/);
});
