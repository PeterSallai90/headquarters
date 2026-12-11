// Static checks for the CI files of issue #1 (owner gate, labeler, owner notification).
// Not a YAML parser: small indentation-based helpers on the raw text. GitHub itself is the real
// YAML validation (a file that does not parse never reports the required check `owner-gate`).
// Run: node --test tests/ci/workflows.test.ts

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

const root = path.resolve(import.meta.dirname, "..", "..");
const WF = ["owner-gate.yml", "labeler.yml", "notify-owner.yml"].map((f) => `.github/workflows/${f}`);
const LABELER_CFG = ".github/labeler.yml";

function read(rel: string): string {
  const p = path.join(root, rel);
  assert.ok(fs.existsSync(p), `missing file: ${rel}`);
  return fs.readFileSync(p, "utf8");
}
const indentOf = (l: string): number => l.length - l.trimStart().length;
const isCode = (l: string): boolean => l.trim() !== "" && !l.trim().startsWith("#");

/** Lines nested under `key:` found at exactly `indent` spaces (first match). */
function block(lines: string[], key: string, indent: number): string[] {
  const re = new RegExp(`^ {${indent}}['"]?${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}['"]?:`);
  const i = lines.findIndex((l) => re.test(l));
  assert.ok(i >= 0, `key not found: ${key}`);
  const out: string[] = [];
  for (let j = i + 1; j < lines.length; j++) {
    if (lines[j].trim() === "" || indentOf(lines[j]) > indent) out.push(lines[j]);
    else break;
  }
  return out;
}
/** Keys exactly one level below (at `indent` spaces). */
function childKeys(lines: string[], indent: number): string[] {
  const re = new RegExp(`^ {${indent}}['"]?([^\\s'":#]+)['"]?:`);
  return lines.map((l) => re.exec(l)?.[1]).filter((k): k is string => !!k);
}
const L = (t: string): string[] => t.split("\n");
const job = (t: string, name: string): string[] => block(block(L(t), "jobs", 0), name, 2);
const onBlock = (t: string): string[] => block(L(t), "on", 0);
const joined = (ls: string[]): string => ls.join("\n");
/** Text of every `script: |` block in the lines. */
function scripts(ls: string[]): string[] {
  const out: string[] = [];
  ls.forEach((l, i) => {
    const m = /^(\s*)(?:- )?script:\s*[|>]/.exec(l);
    if (!m) return;
    const ind = indentOf(l);
    const body: string[] = [];
    for (let j = i + 1; j < ls.length; j++) {
      if (ls[j].trim() === "" || indentOf(ls[j]) > ind) body.push(ls[j]);
      else break;
    }
    out.push(body.join("\n"));
  });
  return out;
}
function perms(jobLines: string[]): Record<string, string> {
  const r: Record<string, string> = {};
  for (const l of block(jobLines, "permissions", 4)) {
    const m = /^\s+([\w-]+):\s*(\S+)/.exec(l);
    if (m) r[m[1]] = m[2];
  }
  return r;
}

const gate = (): string => read(".github/workflows/owner-gate.yml");
const labeler = (): string => read(".github/workflows/labeler.yml");
const notify = (): string => read(".github/workflows/notify-owner.yml");

test("AC1: no workflow uses pull_request_target outside comments", () => {
  for (const f of WF) {
    for (const l of L(read(f))) assert.ok(!(isCode(l) && l.includes("pull_request_target")), `${f}: ${l}`);
  }
});

test("AC1: triggers are only the allowed ones per file", () => {
  const allowed: Record<string, string[]> = {
    "owner-gate.yml": ["pull_request"],
    "labeler.yml": ["workflow_call"],
    "notify-owner.yml": ["issues", "pull_request", "workflow_call"],
  };
  for (const f of WF) {
    const keys = childKeys(onBlock(read(f)), 2);
    const ok = allowed[path.basename(f)];
    assert.ok(keys.length > 0, `${f}: no triggers`);
    for (const k of keys) assert.ok(ok.includes(k), `${f}: trigger ${k} not allowed`);
  }
  assert.deepEqual(childKeys(onBlock(labeler()), 2), ["workflow_call"]);
});

test("AC2: owner-gate job exists, has no other name, six event types, top-level permissions {}", () => {
  const t = gate();
  assert.ok(childKeys(block(L(t), "jobs", 0), 2).includes("owner-gate"));
  const j = job(t, "owner-gate");
  assert.ok(!j.some((l) => /^ {4}name:/.test(l)), "owner-gate job must not have a name: key");
  const types = joined(block(onBlock(t), "pull_request", 2));
  for (const ty of ["opened", "synchronize", "reopened", "edited", "labeled", "unlabeled"]) {
    assert.match(types, new RegExp(`\\b${ty}\\b`));
  }
  assert.ok(
    L(t).some((l) => /^permissions:\s*\{\}\s*$/.test(l)),
    "top-level permissions: {}",
  );
});

test("AC2: every job in every workflow has its own permissions, every workflow has top-level {}", () => {
  for (const f of WF) {
    const t = read(f);
    assert.ok(
      L(t).some((l) => /^permissions:\s*\{\}\s*$/.test(l)),
      `${f}: top-level permissions: {}`,
    );
    const jobs = block(L(t), "jobs", 0);
    for (const name of childKeys(jobs, 2)) {
      assert.ok(
        job(t, name).some((l) => /^ {4}permissions:/.test(l)),
        `${f}: job ${name} lacks permissions`,
      );
    }
  }
});

test("AC3: owner-gate runs after label with always() and fails when the labeler did not succeed", () => {
  const j = job(gate(), "owner-gate");
  assert.ok(j.some((l) => /^ {4}needs:\s*\[?\s*label\s*\]?\s*$/.test(l)));
  assert.ok(j.some((l) => /^ {4}if:\s*\$?\{?\{?\s*always\(\)\s*\}?\}?\s*$/.test(l)));
  const s = scripts(j).join("\n");
  assert.match(s, /LABEL_RESULT\s*!==\s*'success'/);
  assert.match(s, /setFailed/);
  assert.match(s, /re-?run/i);
  assert.match(s, /fork/i);
});

test("AC4: gate rules, paginated live label read, label names", () => {
  const j = job(gate(), "owner-gate");
  const s = scripts(j).join("\n");
  assert.match(s, /github\.paginate\(/);
  assert.match(s, /listLabelsOnIssue/);
  assert.match(s, /per_page:\s*100/);
  assert.ok(s.includes("'owner-approved'"));
  assert.ok(s.includes("'needs:owner'"));
  assert.match(s, /===\s*'main'/);
  assert.match(s, /===\s*'develop'/);
  assert.ok(!/pull_request\.labels/.test(joined(j)), "must not use the event payload label snapshot");
  assert.ok(!/payload\.pull_request\.labels/.test(s));
});

test("AC5: concurrency group per pull request number, no cancel", () => {
  const t = gate();
  const c = joined(block(L(t), "concurrency", 0));
  assert.match(c, /group:.*github\.event\.pull_request\.number/);
  assert.match(c, /cancel-in-progress:\s*false/);
});

test("AC6: labeler config maps needs:owner to exactly the five gated paths", () => {
  const t = read(LABELER_CFG);
  const globs = L(t)
    .filter(isCode)
    .map((l) => /^\s*-\s*(?:any-glob-to-any-file:\s*)?['"]?([^'"\s]+)['"]?\s*$/.exec(l)?.[1])
    .filter((g): g is string => !!g && !g.endsWith(":"));
  assert.deepEqual(
    [...new Set(globs)].sort(),
    [".claude/**", ".github/**", "CLAUDE.md", "docs/adr/**", "docs/decisions.md"].sort(),
  );
  assert.match(t, /^['"]?needs:owner['"]?:/m);
  assert.ok(!/project\.godot|asset-licenses/.test(t), "no Cozy Aquarium paths");
});

test("AC6: sync-labels is false", () => {
  assert.match(labeler(), /sync-labels:\s*false/);
});

test("AC7: labeler workflow uses actions/labeler, exposes new-labels, notifies only for newly added needs:owner", () => {
  const t = labeler();
  assert.match(t, /uses:\s*actions\/labeler@[0-9a-f]{40} # v7\.0\.0\s*$/m);
  assert.match(t, /configuration-path:\s*\.github\/labeler\.yml/);
  assert.match(joined(block(job(t, "label"), "outputs", 4)), /new-labels:/);
  const n = joined(job(t, "notify"));
  assert.match(n, /uses:\s*\.\/\.github\/workflows\/notify-owner\.yml/);
  assert.match(n, /label:\s*['"]?needs:owner['"]?/);
  assert.ok(n.includes("contains(format(',{0},', needs.label.outputs.new-labels), ',needs:owner,')"));
  assert.match(n, /number:/);
});

test("AC7: owner-gate calls labeler.yml as job label", () => {
  assert.match(joined(job(gate(), "label")), /uses:\s*\.\/\.github\/workflows\/labeler\.yml/);
});

test("AC8: notify-owner triggers, inputs, label filter and fork skip", () => {
  const t = notify();
  const on = onBlock(t);
  assert.match(joined(block(on, "issues", 2)), /labeled/);
  assert.match(joined(block(on, "pull_request", 2)), /labeled/);
  const wc = joined(block(on, "workflow_call", 2));
  assert.match(wc, /\bnumber:/);
  assert.match(wc, /\blabel:/);
  const j = joined(job(t, "notify"));
  assert.ok(j.includes("needs:decision"));
  assert.ok(j.includes("needs:owner"));
  assert.ok(j.includes("head.repo.fork != true"));
  assert.match(j, /inputs\.label\s*\|\|\s*github\.event\.label\.name/);
});

test("AC9: one comment starting with the owner mention, login set once, minimal permissions, no secrets or checkout", () => {
  const t = notify();
  assert.equal(t.split("PeterSallai90").length - 1, 1, "owner login exactly once");
  assert.match(t, /OWNER_LOGIN:\s*PeterSallai90/);
  assert.ok(t.includes("`@${OWNER_LOGIN} "), "body starts with the mention");
  assert.equal(t.split("createComment(").length - 1, 1);
  assert.match(t, /needs:decision/);
  assert.match(t, /owner-approved/);
  assert.match(t, /IS_ISSUE:\s*\$\{\{\s*github\.event_name == 'issues'\s*\}\}/, "issue vs pull request");
  assert.ok(t.includes("this issue is waiting for you (`needs:owner`). Have a look and reply in the comments."));
  assert.ok(!/this issue[^\n]*owner-approved/.test(t), "issue text must not mention owner-approved");
  assert.ok(
    t.includes(
      "this pull request is waiting for you (`needs:owner`). Review it and add the `owner-approved` label to let it merge.",
    ),
  );
  assert.deepEqual(perms(job(t, "notify")), { issues: "write", "pull-requests": "write" });
  assert.ok(!/secrets\./.test(t));
  assert.ok(!/actions\/checkout/.test(t));
});

test("AC10: only the pinned actions and local workflows are used, no secrets", () => {
  const allowed = [
    /^actions\/github-script@[0-9a-f]{40}$/,
    /^actions\/labeler@[0-9a-f]{40}$/,
    "./.github/workflows/labeler.yml",
    "./.github/workflows/notify-owner.yml",
  ];
  let count = 0;
  for (const f of WF) {
    const t = read(f);
    assert.ok(!/secrets\./.test(t) && !/secrets:/.test(t), `${f}: secrets`);
    for (const l of L(t).filter(isCode)) {
      const m = /^\s*(?:- )?uses:\s*(\S+)(.*)$/.exec(l);
      if (m) {
        count++;
        assert.ok(
          allowed.some((a) => (typeof a === "string" ? a === m[1] : a.test(m[1]))),
          `${f}: ${m[1]}`,
        );
        const want = m[1].startsWith("actions/github-script@")
          ? " # v9.0.0"
          : m[1].startsWith("actions/labeler@")
            ? " # v7.0.0"
            : "";
        assert.equal(m[2].trimEnd(), want, `${f}: version comment for ${m[1]}`);
      }
    }
  }
  assert.ok(count >= 4, "expected the actions and calls to be present");
});

test("AC11: all four files are strict UTF-8, no BOM, LF only, no tabs, final newline", () => {
  for (const f of [...WF, LABELER_CFG]) {
    read(f);
    const buf = fs.readFileSync(path.join(root, f));
    const t = new TextDecoder("utf-8", { fatal: true }).decode(buf);
    assert.ok(!(buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf), `${f}: BOM`);
    assert.ok(!t.includes("\r"), `${f}: CR`);
    assert.ok(!t.includes("\t"), `${f}: tab`);
    assert.ok(t.endsWith("\n"), `${f}: final newline`);
  }
});

test("AC11: no e-mail addresses, local paths or tokens", () => {
  for (const f of [...WF, LABELER_CFG]) {
    const t = read(f);
    assert.ok(!/[\w.+-]+@[\w-]+\.[A-Za-z][\w.-]*/.test(t), `${f}: e-mail shape`);
    assert.ok(!/[A-Za-z]:\\/.test(t) && !t.includes("/Users/") && !t.includes("/home/"), `${f}: local path`);
    assert.ok(!/ghp_|github_pat_|gho_/.test(t), `${f}: token prefix`);
  }
});

test("AC11: no ${{ }} expression inside any script block (data goes through env)", () => {
  for (const f of WF) {
    for (const s of scripts(L(read(f)))) assert.ok(!s.includes("${{"), `${f}: expression in script`);
  }
});
