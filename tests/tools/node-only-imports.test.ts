// AC14: every file in tools/ imports only node: modules (or files inside tools/).
// Run: node --test tests/tools/node-only-imports.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { REPO } from "./helpers/temp-root.ts";

function listSources(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...listSources(full));
    else if (/\.(ts|js|mjs)$/.test(e.name)) out.push(full);
  }
  return out;
}

// Removes comments but keeps string, template and regex-free code intact: a scanner walks the
// text, so "/*" inside a string literal never starts a comment.
function stripComments(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    const next = text[i + 1];
    if (c === "'" || c === '"' || c === "`") {
      let j = i + 1;
      while (j < text.length && text[j] !== c) {
        if (text[j] === "\\") j++;
        else if (c !== "`" && text[j] === "\n") break;
        j++;
      }
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (c === "/" && next === "/") {
      while (i < text.length && text[i] !== "\n") i++;
    } else if (c === "/" && next === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end === -1 ? text.length : end + 2;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

// Returns one entry per forbidden import: "<relative file>: <specifier or expression>".
function findForbiddenImports(dir: string): string[] {
  const findings: string[] = [];
  const root = path.resolve(dir);
  for (const file of listSources(root)) {
    const text = stripComments(fs.readFileSync(file, "utf8"));
    const rel = path.relative(root, file).split(path.sep).join("/");
    const judge = (spec: string): void => {
      if (spec.startsWith("node:")) return;
      if (spec.startsWith(".")) {
        const target = path.resolve(path.dirname(file), spec);
        if (target === root || target.startsWith(root + path.sep)) return;
      }
      findings.push(`${rel}: ${spec}`);
    };
    for (const re of [
      /\b(?:import|export)\s+(?:type\s+)?[^;'"`]*?\bfrom\s*(['"])([^'"]+)\1/g,
      /\bimport\s*(['"])([^'"]+)\1/g,
    ])
      for (const m of text.matchAll(re)) judge(m[2]);
    for (const re of [/\bimport\s*\(\s*([^)]*?)\s*\)/g, /\brequire\s*\(\s*([^)]*?)\s*\)/g])
      for (const m of text.matchAll(re)) {
        const lit = /^(['"])([^'"]+)\1$/.exec(m[1]);
        if (lit) judge(lit[2]);
        else findings.push(`${rel}: non-literal ${m[0]}`);
      }
    if (/\bcreateRequire\b/.test(text)) findings.push(`${rel}: createRequire`);
  }
  return findings;
}

function withTools(files: Record<string, string>, fn: (dir: string) => void): void {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hq-imports-"));
  try {
    const dir = path.join(tmp, "tools");
    for (const [name, body] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      fs.writeFileSync(path.join(dir, name), body);
    }
    fn(dir);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

test("the real tools/ folder imports only node: modules", () => {
  assert.ok(listSources(path.join(REPO, "tools")).length >= 2, "tools/ has its scripts");
  assert.deepEqual(findForbiddenImports(path.join(REPO, "tools")), []);
});

test("import x from 'hono' is found", () => {
  withTools({ "bad.ts": "import x from 'hono';\nconsole.log(x);\n" }, (dir) => {
    assert.deepEqual(findForbiddenImports(dir), ["bad.ts: hono"]);
  });
});

test("each forbidden form is found", () => {
  const forms: Record<string, string> = {
    "export-from.ts": "export * from 'react';\n",
    "multi-line.ts": 'import {\n  a,\n  b,\n} from "vite";\n',
    "type-import.ts": "import type { X } from 'hono';\n",
    "bare.ts": "import 'left-pad';\n",
    "dynamic.ts": "const m = await import('vite');\n",
    "require-bare.ts": "const fs = require('fs');\n",
    "outside.ts": "const m = await import('../../src/x.ts');\n",
    "relative-outside.ts": "import { a } from '../../../src/x.ts';\n",
    "non-literal.ts": "const name = 'x';\nawait import(name);\n",
    "create-require.js": "import { createRequire } from 'node:module';\nconst r = createRequire(import.meta.url);\n",
  };
  for (const [name, body] of Object.entries(forms)) {
    withTools({ [name]: body }, (dir) => {
      const found = findForbiddenImports(dir);
      assert.ok(found.length >= 1, `${name} should be found`);
      assert.ok(found.every((f) => f.startsWith(`${name}:`)));
    });
  }
});

test("allowed forms produce no finding", () => {
  withTools(
    {
      "a.ts":
        "import { b } from './b.ts';\nimport fs from 'node:fs';\nexport { x } from \"node:path\";\nawait import('node:os');\nconst s = import.meta.url;\n",
      "b.ts": "export const b = 1;\n",
      "sub/c.ts": "import { b } from '../b.ts';\nimport { d } from './d.ts';\n",
      "sub/d.ts": "export const d = 1;\n",
    },
    (dir) => assert.deepEqual(findForbiddenImports(dir), []),
  );
});

test("imports inside comments are ignored", () => {
  withTools(
    { "c.ts": "// import x from 'hono';\n/* import y from 'react';\n   require('vite') */\nexport const ok = 1;\n" },
    (dir) => assert.deepEqual(findForbiddenImports(dir), []),
  );
});

test("a /* inside a string literal does not hide a later import", () => {
  withTools({ "s.ts": "const glob = 'src/*';\nimport x from 'hono';\nconst end = 'a */ b';\n" }, (dir) =>
    assert.deepEqual(findForbiddenImports(dir), ["s.ts: hono"]),
  );
});

test("an import inside a block comment is still ignored after a string with a slash", () => {
  withTools({ "s.ts": "const p = 'a//b';\n/* import y from 'react'; */\nexport const ok = 1;\n" }, (dir) =>
    assert.deepEqual(findForbiddenImports(dir), []),
  );
});

test("an empty tools folder has no findings", () => {
  withTools({ "readme.md": "import x from 'hono'" }, (dir) => assert.deepEqual(findForbiddenImports(dir), []));
});
