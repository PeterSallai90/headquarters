// #4 AC2 and AC11: the real registry is never committed. Run: node --test tests/repo/registry-seed.test.ts
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { root } from "../helpers/net.ts";

test("AC2 config/local/projects.json is gitignored and nothing under config/local is tracked", () => {
  const r = spawnSync("git", ["check-ignore", "-q", "config/local/projects.json"], { cwd: root });
  assert.equal(r.status, 0);
  const tracked = execFileSync("git", ["ls-files", "config/local"], { cwd: root, encoding: "utf8" });
  assert.equal(tracked.trim(), "");
});

test("AC1 the example file is tracked", () => {
  const tracked = execFileSync("git", ["ls-files", "config/projects.example.json"], { cwd: root, encoding: "utf8" });
  assert.equal(tracked.trim(), "config/projects.example.json");
});

const local = path.join(root, "config", "local", "projects.json");
test("AC11 no tracked file contains a folder path from the local registry", {
  skip: !fs.existsSync(local) && "no local registry (CI)",
}, () => {
  let list: unknown;
  try {
    list = JSON.parse(fs.readFileSync(local, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return;
  }
  if (!Array.isArray(list)) return;
  const files = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" })
    .split("\0")
    .filter((f) => f && !/\.(png|jpe?g|gif|ico|woff2?|zip)$/i.test(f) && fs.existsSync(path.join(root, f)));
  const hits: string[] = [];
  for (const [i, p] of list.entries()) {
    const folder = (p as { folder?: unknown })?.folder;
    if (typeof folder !== "string" || folder.length < 4) continue;
    const spellings = [
      folder,
      folder.replaceAll("\\", "/"),
      folder.replaceAll("\\", "\\\\"),
      folder.replaceAll("/", "\\"),
    ].map((s) => s.toLowerCase());
    for (const f of files) {
      const text = fs.readFileSync(path.join(root, f), "utf8").toLowerCase();
      if (spellings.some((s) => text.includes(s))) hits.push(`${f} (project ${(p as { id?: string }).id ?? i + 1})`);
    }
  }
  assert.deepEqual(hits, []);
});

test("AC14 package.json runtime dependencies are unchanged", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  assert.deepEqual(Object.keys(pkg.dependencies).sort(), ["@hono/node-server", "hono", "react", "react-dom"]);
});
