// #121, ADR 0021 rule 3: code in src/ may import from tools/ only in src/server/, only the files on the list
// below, and each from one file. The page and src/shared never import from tools/.
// Run: node --test tests/repo/tools-boundary.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

const root = path.join(import.meta.dirname, "..", "..");

/** The import list: file under src/ -> the file under tools/ it may import. */
const ALLOWED = ["src/server/messages/store-read.ts -> tools/channel/store.ts"];

// import ... from, export ... from, import "x", import("x") and the type import("x")
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(["'`])([^"'`\n]+)\1/g;
const specifiers = (source: string): string[] => [...source.matchAll(SPECIFIER)].map((m) => m[2] as string);

const sources = (): string[] =>
  fs
    .readdirSync(path.join(root, "src"), { recursive: true, encoding: "utf8" })
    .map((f) => `src/${f.replaceAll("\\", "/")}`)
    .filter((f) => /\.(ts|tsx)$/.test(f));

test("#121 the scan sees imports, type imports, re-exports and dynamic imports", () => {
  const sample = [
    'import { a } from "one";',
    'import type { B } from "two";',
    'export * from "three";',
    'const c = await import("four");',
    'type D = import("five").D;',
    'import "six";',
  ].join("\n");
  assert.deepEqual(specifiers(sample), ["one", "two", "three", "four", "five", "six"]);
});

test("#121 only the listed imports lead from src/ to tools/", () => {
  const found: string[] = [];
  for (const file of sources()) {
    for (const spec of specifiers(fs.readFileSync(path.join(root, file), "utf8"))) {
      if (!spec.startsWith(".")) {
        assert.doesNotMatch(spec, /(^|\/)tools\//, `${file} imports ${spec}`);
        continue;
      }
      const target = path.posix.join(path.posix.dirname(file), spec);
      if (target.startsWith("tools/")) found.push(`${file} -> ${target}`);
    }
  }
  assert.deepEqual([...new Set(found)].sort(), ALLOWED);
});

test("#121 a listed tools file imports node: modules only", () => {
  for (const entry of ALLOWED) {
    const file = entry.split(" -> ")[1] as string;
    for (const spec of specifiers(fs.readFileSync(path.join(root, file), "utf8")))
      assert.match(spec, /^node:/, `${file} imports ${spec}`);
  }
});
