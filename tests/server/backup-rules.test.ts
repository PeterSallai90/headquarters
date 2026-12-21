// #63 AC 4 (exclusion wins, one pattern language) and the matcher table of the technical plan.
// Names to match: src/shared/backup-rules.ts exports EXCLUSIONS and ALWAYS_INCLUDED;
// src/server/backup/rules.ts exports matchesPattern(segments, pattern), includedBy(segments) (the category of the
// first matching ALWAYS_INCLUDED entry, or null) and excludedBy(segments, isDir) (a rule, or null).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { excludedBy, includedBy, matchesPattern } from "../../src/server/backup/rules.ts";
import { ALWAYS_INCLUDED, EXCLUSIONS } from "../../src/shared/backup-rules.ts";

const seg = (p: string) => p.split("/");

describe("always-included pattern data", () => {
  it("has the fixed patterns with a category each", () => {
    const patterns = ALWAYS_INCLUDED.map((e) => e.pattern);
    for (const p of ["**/CLAUDE.md", ".claude/**", "docs/**", ".github/**", "package.json", "tsconfig*.json"]) {
      assert.ok(patterns.includes(p), `missing ${p}`);
    }
    for (const e of ALWAYS_INCLUDED) assert.ok(["ai-team", "docs", "settings"].includes(e.category));
  });
  it("has exclusion rules with a reason text each", () => {
    assert.ok(EXCLUSIONS.length >= 10);
    for (const e of EXCLUSIONS) assert.ok(Object.values(e).some((v) => typeof v === "string" && v.length > 3));
  });
});

describe("matchesPattern", () => {
  const yes: [string, string][] = [
    [".claude/a/b.json", ".claude/**"],
    [".claude/.x", ".claude/**"],
    ["CLAUDE.md", "**/CLAUDE.md"],
    ["sub/deep/CLAUDE.md", "**/CLAUDE.md"],
    ["claude.md", "**/CLAUDE.md"],
    ["tsconfig.node.json", "tsconfig*.json"],
    ["tsconfig.json", "tsconfig*.json"],
    ["docs/a/b.md", "docs/**"],
    [".prettierrc.json", ".prettierrc*"],
    ["game/project.godot", "game/project.godot"],
    ["Docs/X.md", "docs/**"],
    ["eslint.config.js", "eslint.config.*"],
  ];
  const no: [string, string][] = [
    ["sub/.claude/a", ".claude/**"],
    ["sub/docs/x", "docs/**"],
    ["docs", "docs/**"],
    ["sub/package.json", "package.json"],
    ["a/tsconfig.json", "tsconfig*.json"],
    ["CLAUDE.md.bak", "**/CLAUDE.md"],
    ["a/b.json", "*.json"],
    ["src/game/project.godot", "game/project.godot"],
  ];
  for (const [p, pat] of yes) it(`${pat} matches ${p}`, () => assert.equal(matchesPattern(seg(p), pat), true));
  for (const [p, pat] of no) it(`${pat} does not match ${p}`, () => assert.equal(matchesPattern(seg(p), pat), false));
});

describe("includedBy", () => {
  it("returns the category or null", () => {
    assert.equal(includedBy(seg("CLAUDE.md")), "ai-team");
    assert.equal(includedBy(seg(".claude/agents/a.md")), "ai-team");
    assert.equal(includedBy(seg("docs/x.md")), "docs");
    assert.equal(includedBy(seg(".github/workflows/ci.yml")), "settings");
    assert.equal(includedBy(seg("package.json")), "settings");
    assert.equal(includedBy(seg("src/app.ts")), null);
    assert.equal(includedBy(seg("README.md")), null);
  });
});

describe("excludedBy (the exclusion list)", () => {
  it("excludes rebuildable folders, build output and clutter", () => {
    for (const p of [
      "node_modules/pkg/CLAUDE.md",
      "a/node_modules/x.js",
      "dist/x.js",
      "game/.godot/CLAUDE.md",
      "src/generated/g.ts",
      "x/test.log",
      "a.pck",
      "tool.exe",
      "Thumbs.db",
      ".DS_Store",
      "NODE_MODULES/x",
    ]) {
      assert.notEqual(excludedBy(seg(p), false), null, p);
    }
  });
  it("does not exclude ordinary files", () => {
    for (const p of ["src/app.ts", "previews/p.png", ".claude/state/s.json", "docs/x.md", "src/generated-not/a.ts"]) {
      assert.equal(excludedBy(seg(p), false), null, p);
    }
  });
  it("matches a folder entry", () => {
    assert.notEqual(excludedBy(["node_modules"], true), null);
    assert.equal(excludedBy(["previews"], true), null);
  });
});

describe("Android build caches (#122)", () => {
  it("excludes .gradle, .kotlin and .cxx at any depth, ignoring case", () => {
    for (const p of [
      ".gradle/a",
      "phone-app/.gradle/x/y",
      "phone-app/.kotlin/s",
      "a/.cxx/o",
      ".Gradle/a",
      "phone-app/app/build/x.apk",
    ]) {
      assert.notEqual(excludedBy(seg(p), false), null, p);
    }
    for (const d of [".gradle", "phone-app/.kotlin", "x/.cxx"]) assert.notEqual(excludedBy(seg(d), true), null, d);
  });
  it("does not exclude gradle.properties, the gradle wrapper folder or the signing files", () => {
    for (const p of [
      "phone-app/gradle.properties",
      "phone-app/gradle/wrapper/gradle-wrapper.properties",
      "phone-app/local.properties",
      "phone-app/signing.jks",
      "phone-app/keystore.properties",
    ]) {
      assert.equal(excludedBy(seg(p), false), null, p);
    }
  });
  it("lists the three rules with a reason", () => {
    for (const r of [".gradle/", ".kotlin/", ".cxx/"]) {
      assert.ok(
        EXCLUSIONS.some((e) => e.rule === r && e.reason.length > 3),
        r,
      );
    }
  });
});
