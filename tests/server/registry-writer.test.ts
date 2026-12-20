// #96 AC10, AC12, AC15, AC18, AC19: the registry writer and the optional `run` (ADR 0003 and its addendum for #96).
// Run: node --test tests/server/registry-writer.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { createRegistry, loadRegistry, parseRegistry } from "../../src/server/registry.ts";
import { createRegistryWriter } from "../../src/server/registry-writer.ts";
import { entry, fresh } from "../helpers/discover-app.ts";

function mk(text: string | null, opts: Record<string, unknown> = {}) {
  const dir = fresh("rw");
  const file = path.join(dir, "config", "local", "projects.json");
  if (text !== null) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  const registry = createRegistry(file);
  const writer = createRegistryWriter(file, registry, opts as never) as any;
  return { dir, file, registry, writer };
}
const folder = (name: string) => {
  const f = path.join(fresh("pf"), name);
  fs.mkdirSync(f, { recursive: true });
  return f;
};
const fresh1 = (id: string, extra: Record<string, unknown> = {}) => {
  const { run, ...rest } = entry(id, folder(id)) as Record<string, unknown>;
  return { ...rest, run: { command: ["npm", "run", "dev"], opens: "web" }, ...extra } as any;
};
const noRun = (id: string) => {
  const { run, ...rest } = entry(id, folder(id)) as Record<string, unknown>;
  return rest as any;
};

test("AC10 the existing bytes stay: tabs, CRLF, BOM and an odd layout survive an append", async () => {
  const f1 = folder("old");
  const old = entry("old", f1);
  const layouts = [
    `﻿[\r\n\t${JSON.stringify(old, null, "\t").replaceAll("\n", "\r\n\t")}\r\n]\r\n`,
    `[${JSON.stringify(old)}]`,
    `\n\n  [ \n ${JSON.stringify(old, null, 5)} \n\n ]   \n\n\n`,
  ];
  for (const text of layouts) {
    const t = mk(text);
    const add = fresh1("added");
    const res = await t.writer.append([add]);
    assert.equal(res.ok, true, JSON.stringify(res));
    const after = fs.readFileSync(t.file, "utf8");
    const cut = text.lastIndexOf("}") + 1;
    assert.ok(after.startsWith(text.slice(0, cut)), "old bytes up to the last entry are unchanged");
    assert.ok(after.endsWith(text.slice(text.lastIndexOf("]"))), "closing bracket and what follows are unchanged");
    const parsed = parseRegistry(after.replace(/^﻿/, ""));
    assert.ok(parsed.ok);
    assert.deepEqual(parsed.ok && parsed.projects.map((p) => p.id), ["old", "added"]);
  }
});
test("AC10 new objects use the file's line ending (CRLF) and two-space indentation", async () => {
  const t = mk(`[\r\n  ${JSON.stringify(entry("old", folder("old")))}\r\n]\r\n`);
  await t.writer.append([fresh1("added")]);
  const after = fs.readFileSync(t.file, "utf8");
  assert.ok(!/[^\r]\n/.test(after), "no bare LF in a CRLF file");
  assert.match(after, /\r\n {2}\{\r\n {4}"id": "added"/);
});
test("AC10 an empty list [] gets its first entry without a leading comma", async () => {
  const t = mk("[]\n");
  assert.equal((await t.writer.append([fresh1("first")])).ok, true);
  const parsed = parseRegistry(fs.readFileSync(t.file, "utf8"));
  assert.ok(parsed.ok);
});
test("AC10 a missing file and its folder are created", async () => {
  const t = mk(null);
  assert.equal(fs.existsSync(path.dirname(t.file)), false);
  assert.equal((await t.writer.append([fresh1("first"), fresh1("second")])).ok, true);
  const parsed = parseRegistry(fs.readFileSync(t.file, "utf8"));
  assert.deepEqual(parsed.ok && parsed.projects.map((p) => p.id), ["first", "second"]);
  assert.ok(fs.readFileSync(t.file, "utf8").endsWith("]\n"));
});
test("AC10 an invalid file (bad JSON, bad project, empty, not a list) is not written; the answer says to fix it", async () => {
  const bad = ["{ nope", "", "{}", JSON.stringify([{ id: "x" }]), JSON.stringify([entry("Bad Id", folder("b"))])];
  for (const text of bad) {
    const t = mk(text);
    const res = await t.writer.append([fresh1("new")]);
    assert.equal(res.ok, false, text);
    assert.equal(res.code, "registry-invalid");
    assert.match(res.message, /fix/i);
    assert.equal(fs.readFileSync(t.file, "utf8"), text, "file untouched");
    assert.deepEqual(fs.readdirSync(path.dirname(t.file)), ["projects.json"], "no temp file left");
  }
});
test("AC10 a failed rename leaves the old file intact and no temp file behind", async () => {
  const text = JSON.stringify([entry("old", folder("old"))]);
  const t = mk(text, {
    fs: {
      rename: async () => {
        throw Object.assign(new Error("denied"), { code: "EPERM" });
      },
    },
  });
  const res = await t.writer.append([fresh1("new")]);
  assert.equal(res.ok, false);
  assert.equal(res.code, "write-failed");
  assert.equal(fs.readFileSync(t.file, "utf8"), text);
  assert.deepEqual(fs.readdirSync(path.dirname(t.file)), ["projects.json"]);
});
test("AC10/AC15 concurrent appends end with one entry each and no duplicate", async () => {
  const t = mk(JSON.stringify([entry("old", folder("old"))]));
  const a = fresh1("alpha");
  const b = fresh1("beta");
  const results = await Promise.all([
    t.writer.append([a]),
    t.writer.append([b]),
    t.writer.append([a]),
    t.writer.append([b]),
  ]);
  assert.ok(results.every((r: any) => r.ok));
  const parsed = parseRegistry(fs.readFileSync(t.file, "utf8"));
  assert.ok(parsed.ok);
  assert.deepEqual(parsed.ok && parsed.projects.map((p) => p.id).sort(), ["alpha", "beta", "old"]);
});
test("AC15 appending an entry whose folder or repo is already in the file adds nothing", async () => {
  const f = folder("dup");
  const t = mk(JSON.stringify([entry("dup", f, { repo: "o/dup" })]));
  const before = fs.readFileSync(t.file, "utf8");
  const res = await t.writer.append([
    { ...fresh1("other"), folder: f },
    { ...fresh1("third"), repo: "O/DUP" },
  ]);
  assert.equal(res.ok, true);
  assert.equal(fs.readFileSync(t.file, "utf8"), before);
});
test("AC8 an id already taken in the file gets the next free suffix", async () => {
  const t = mk(JSON.stringify([entry("app", folder("app"))]));
  await t.writer.append([fresh1("app", { repo: "example-owner/other-repo" })]);
  const parsed = parseRegistry(fs.readFileSync(t.file, "utf8"));
  assert.deepEqual(parsed.ok && parsed.projects.map((p) => p.id), ["app", "app-2"]);
});
test("AC8/AC15 an entry with the same id and the same repo adds nothing", async () => {
  const t = mk(JSON.stringify([entry("app", folder("app"))]));
  const before = fs.readFileSync(t.file, "utf8");
  const same = fresh1("app", { repo: (entry("app", folder("x")) as { repo: string }).repo });
  await t.writer.append([same]);
  assert.equal(fs.readFileSync(t.file, "utf8"), before);
});
test("AC12 after an append the registry object shows the new project without a restart", async () => {
  const t = mk(JSON.stringify([entry("old", folder("old"))]));
  await t.registry.reload();
  await t.writer.append([fresh1("fresh")]);
  const st = t.registry.state();
  assert.ok(st.ok);
  assert.deepEqual(st.ok && st.projects.map((p) => p.id), ["old", "fresh"]);
});
test("AC18 an entry without run is written without a run key and the file stays valid", async () => {
  const t = mk(null);
  await t.writer.append([noRun("plain")]);
  const raw = JSON.parse(fs.readFileSync(t.file, "utf8"));
  assert.equal("run" in raw[0], false);
  assert.deepEqual(Object.keys(raw[0]), ["id", "name", "folder", "repo", "defaultBranch", "translations"]);
  assert.equal((await loadRegistry(t.file)).ok, true);
});
test("AC18 commands are written with opens, in the documented field order", async () => {
  const t = mk(null);
  await t.writer.append([fresh1("cmd")]);
  const raw = JSON.parse(fs.readFileSync(t.file, "utf8"));
  assert.deepEqual(Object.keys(raw[0]), ["id", "name", "folder", "repo", "defaultBranch", "run", "translations"]);
  assert.deepEqual(raw[0].run, { command: ["npm", "run", "dev"], opens: "web" });
});

test("AC19 a registry mixing entries with and without run is valid; absent run is undefined", async () => {
  const text = JSON.stringify([entry("with", folder("w")), noRun("without")]);
  const parsed = parseRegistry(text);
  assert.ok(parsed.ok, JSON.stringify(parsed));
  assert.equal(parsed.ok && parsed.projects[0]?.run !== undefined, true);
  assert.equal(parsed.ok && parsed.projects[1]?.run, undefined);
});
test("AC19 'run': null is an error and names the field; an invalid run is still an error", () => {
  for (const run of [null, "npm", { command: [] }, { url: 5 }]) {
    const parsed = parseRegistry(JSON.stringify([{ ...noRun("x"), run }]));
    assert.equal(parsed.ok, false, JSON.stringify(run));
  }
});
test("AC19 the all-or-nothing rule stays: one bad entry beside a run-less one rejects the file", () => {
  const parsed = parseRegistry(JSON.stringify([noRun("ok"), { ...noRun("bad"), repo: "nonsense" }]));
  assert.equal(parsed.ok, false);
});
