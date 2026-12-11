// AC1 and AC2: stack list, exact pins, lockfile, engines. Run: node --test tests/repo/package.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

const root = path.resolve(import.meta.dirname, "..", "..");
const RUNTIME = ["@hono/node-server", "hono", "react", "react-dom"];
const DEV = [
  "@biomejs/biome",
  "@testing-library/react",
  "@types/node",
  "@types/react",
  "@types/react-dom",
  "@vitejs/plugin-react",
  "jsdom",
  "typescript",
  "vite",
  "vitest",
];
const RUNTIME_CLOSURE = new Set([...RUNTIME, "scheduler"]);
const EXACT = /^\d+\.\d+\.\d+$/;

type Deps = Record<string, string>;
interface Pkg {
  dependencies?: Deps;
  devDependencies?: Deps;
}

/** Problems found in a package.json object; empty means fine. */
export function packageProblems(pkg: Pkg): string[] {
  const out: string[] = [];
  const dep = Object.keys(pkg.dependencies ?? {}).sort();
  const dev = Object.keys(pkg.devDependencies ?? {}).sort();
  if (JSON.stringify(dep) !== JSON.stringify(RUNTIME)) out.push(`dependencies must be exactly ${RUNTIME}, got ${dep}`);
  if (JSON.stringify(dev) !== JSON.stringify(DEV)) out.push(`devDependencies must be exactly ${DEV}, got ${dev}`);
  for (const [n, v] of [...Object.entries(pkg.dependencies ?? {}), ...Object.entries(pkg.devDependencies ?? {})]) {
    if (!EXACT.test(v)) out.push(`${n} is not pinned exactly: ${v}`);
  }
  return out;
}

function readJson(rel: string) {
  const p = path.join(root, rel);
  assert.ok(fs.existsSync(p), `missing file: ${rel}`);
  return JSON.parse(fs.readFileSync(p, "utf8"));
}

test("AC1 checker rejects a package outside the ADR 0001 list", () => {
  const good: Pkg = {
    dependencies: Object.fromEntries(RUNTIME.map((n) => [n, "1.0.0"])),
    devDependencies: Object.fromEntries(DEV.map((n) => [n, "1.0.0"])),
  };
  assert.deepEqual(packageProblems(good), []);
  const bad = { ...good, dependencies: { ...good.dependencies, lodash: "4.17.21" } };
  assert.ok(packageProblems(bad).length > 0);
});

test("AC2 checker rejects range versions", () => {
  for (const v of ["^1.2.3", "~1.2.3", "*", "latest", ">=1.0.0", "1.2"]) {
    const pkg: Pkg = {
      dependencies: Object.fromEntries(RUNTIME.map((n) => [n, n === "hono" ? v : "1.0.0"])),
      devDependencies: Object.fromEntries(DEV.map((n) => [n, "1.0.0"])),
    };
    assert.ok(
      packageProblems(pkg).some((p) => p.includes("not pinned")),
      v,
    );
  }
});

test("AC1 package.json has exactly the ADR 0001 dependencies", () => {
  assert.deepEqual(packageProblems(readJson("package.json")), []);
});

test("AC1 lockfile runtime closure is only react, react-dom, scheduler, hono, @hono/node-server", () => {
  const lock = readJson("package-lock.json");
  const names = new Set<string>();
  for (const [key, info] of Object.entries<{ dev?: boolean }>(lock.packages)) {
    if (key === "" || info.dev) continue;
    names.add(key.slice(key.lastIndexOf("node_modules/") + "node_modules/".length));
  }
  const extra = [...names].filter((n) => !RUNTIME_CLOSURE.has(n));
  assert.deepEqual(extra, [], `unexpected runtime packages in lockfile: ${extra}`);
});

test("AC2 package.json basics: private, module, engines node 26, scripts", () => {
  const pkg = readJson("package.json");
  assert.equal(pkg.private, true);
  assert.equal(pkg.type, "module");
  assert.equal(pkg.engines?.node, ">=26");
  for (const s of [
    "dev",
    "build",
    "start",
    "check",
    "lint",
    "typecheck",
    "test",
    "test:node",
    "test:ui",
    "test:build",
  ]) {
    assert.equal(typeof pkg.scripts?.[s], "string", `script missing: ${s}`);
  }
});

test("AC2 lockfile is committed, version 3 and matches package.json", () => {
  const pkg = readJson("package.json");
  const lock = readJson("package-lock.json");
  assert.equal(lock.lockfileVersion, 3);
  const rootEntry = lock.packages[""];
  assert.deepEqual(rootEntry.dependencies, pkg.dependencies);
  assert.deepEqual(rootEntry.devDependencies, pkg.devDependencies);
});

test("AC2 lockfile lists the Linux x64 binaries CI needs", () => {
  const keys = Object.keys(readJson("package-lock.json").packages);
  for (const needle of ["@biomejs/cli-linux-x64", "@rolldown/binding-linux-x64", "@typescript/typescript-linux-x64"]) {
    assert.ok(
      keys.some((k) => k.includes(needle)),
      `lockfile has no ${needle}`,
    );
  }
});

test("AC2 .npmrc and .nvmrc", () => {
  const npmrc = fs.readFileSync(path.join(root, ".npmrc"), "utf8");
  assert.match(npmrc, /^save-exact=true$/m);
  assert.equal(fs.readFileSync(path.join(root, ".nvmrc"), "utf8").trim(), "26");
});

test("AC1 tsconfig is strict", () => {
  const ts = fs.readFileSync(path.join(root, "tsconfig.json"), "utf8");
  assert.match(ts, /"strict"\s*:\s*true/);
});

test("AC11 tsconfig typechecks tools/ and tests/", () => {
  const ts = fs.readFileSync(path.join(root, "tsconfig.json"), "utf8");
  assert.match(ts, /"tools"/);
  assert.match(ts, /"tests"/);
});
