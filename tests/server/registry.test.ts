// #4 AC1,3-9,12,13: project registry. Run: node --test tests/server/registry.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createRegistry, jsonErrorPlace, parseRegistry, type RegistryState } from "../../src/server/registry.ts";
import { root } from "../helpers/net.ts";

const W = { platform: "win32" as const };

function proj(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "alpha",
    name: "Alpha",
    folder: "X:\\proj\\alpha",
    repo: "some-owner/alpha",
    defaultBranch: "develop",
    run: { url: "https://example.com/" },
    translations: "po",
    ...over,
  };
}
function parse(v: unknown, opts: object = W) {
  return parseRegistry(typeof v === "string" ? v : JSON.stringify(v), opts as never) as unknown as {
    ok: boolean;
    reason?: string;
    message: string;
    issues?: { project?: string; field?: string; message: string }[];
    projects?: unknown[];
    warnings?: { project?: string; field?: string; message: string }[];
  };
}
function tmp(): string {
  return fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "hq-reg-")));
}
function mkProject(base: string, id: string): Record<string, unknown> {
  const folder = path.join(base, id);
  fs.mkdirSync(folder, { recursive: true });
  return proj({ id, name: id, folder });
}

test("AC1 the example file is valid, has two projects and no warnings", () => {
  const text = fs.readFileSync(path.join(root, "config", "projects.example.json"), "utf8");
  const r = parse(text);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.projects?.length, 2);
  assert.deepEqual(r.warnings, []);
});

test("AC1 no folder in the example file exists on disk", () => {
  const list = JSON.parse(fs.readFileSync(path.join(root, "config", "projects.example.json"), "utf8"));
  for (const p of list) assert.equal(fs.existsSync(p.folder), false);
});

const bad: [string, Record<string, unknown>, string, string][] = [
  ["id with capitals", proj({ id: "Alpha" }), "project 1", "id"],
  ["id with leading hyphen", proj({ id: "-a" }), "project 1", "id"],
  ["id with double hyphen", proj({ id: "a--b" }), "project 1", "id"],
  [
    "id missing",
    (() => {
      const p = proj();
      delete p.id;
      return p;
    })(),
    "project 1",
    "id",
  ],
  ["id wrong type", proj({ id: 5 }), "project 1", "id"],
  ["name empty", proj({ name: "  " }), "alpha", "name"],
  ["name wrong type", proj({ name: 3 }), "alpha", "name"],
  ["folder relative", proj({ folder: "proj\\alpha" }), "alpha", "folder"],
  ["folder drive root", proj({ folder: "X:\\" }), "alpha", "folder"],
  ["folder drive root with slash", proj({ folder: "X:/" }), "alpha", "folder"],
  ["folder drive root with dot", proj({ folder: "X:/." }), "alpha", "folder"],
  ["folder that climbs to the drive root", proj({ folder: "X:/a/.." }), "alpha", "folder"],
  ["folder that climbs to the drive root, backslashes", proj({ folder: "X:\\a\\.." }), "alpha", "folder"],
  ["folder UNC", proj({ folder: "\\\\server\\share\\a" }), "alpha", "folder"],
  [
    "folder missing",
    (() => {
      const p = proj();
      delete p.folder;
      return p;
    })(),
    "alpha",
    "folder",
  ],
  ["repo a/b/c", proj({ repo: "a/b/c" }), "alpha", "repo"],
  ["repo no slash", proj({ repo: "owner" }), "alpha", "repo"],
  ["defaultBranch option-like", proj({ defaultBranch: "-x" }), "alpha", "defaultBranch"],
  ["defaultBranch double dot", proj({ defaultBranch: "a..b" }), "alpha", "defaultBranch"],
  ["defaultBranch .lock", proj({ defaultBranch: "x.lock" }), "alpha", "defaultBranch"],
  ["run with both keys", proj({ run: { url: "https://a.b/", command: ["x"] } }), "alpha", "run"],
  ["run with neither key", proj({ run: {} }), "alpha", "run"],
  ["run file: url", proj({ run: { url: "file:///x" } }), "alpha", "run"],
  ["run empty command", proj({ run: { command: [] } }), "alpha", "run"],
  ["opens Window", proj({ run: { command: ["x"], opens: "Window" } }), "alpha", "run"],
  ["opens empty", proj({ run: { command: ["x"], opens: "" } }), "alpha", "run"],
  ["opens number", proj({ run: { command: ["x"], opens: 1 } }), "alpha", "run"],
  ["opens null", proj({ run: { command: ["x"], opens: null } }), "alpha", "run"],
  ["opens with url", proj({ run: { url: "https://a.b/", opens: "web" } }), "alpha", "run"],
  ["opens window with url", proj({ run: { url: "https://a.b/", opens: "window" } }), "alpha", "run"],
  // #96: a missing run is valid now (see registry-writer.test.ts); "run": null stays an error.
  ["run null", proj({ run: null }), "alpha", "run"],
  ["translations unknown", proj({ translations: "xliff" }), "alpha", "translations"],
  [
    "translations missing",
    (() => {
      const p = proj();
      delete p.translations;
      return p;
    })(),
    "alpha",
    "translations",
  ],
];
for (const [name, p, label, field] of bad) {
  test(`AC3/AC7 ${name} is reported with project and field`, () => {
    const r = parse([p]);
    assert.equal(r.ok, false);
    assert.equal(r.reason, "invalid-projects");
    assert.ok(
      r.issues?.some((i) => i.project === label && i.field === field),
      JSON.stringify(r.issues),
    );
    assert.equal(r.projects, undefined);
  });
}

test("AC3 every allowed translations value and both run forms are accepted", () => {
  const list = [
    proj({ id: "a", translations: "json-ink", folder: "X:\\p\\a" }),
    proj({ id: "b", translations: "po", folder: "X:\\p\\b", run: { command: ["npm", "run", "dev"] } }),
    proj({ id: "c", translations: "none", folder: "X:\\p\\c" }),
  ];
  const r = parse(list);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.projects?.length, 3);
});

test("AC7 duplicate id is reported", () => {
  const r = parse([proj({ folder: "X:\\p\\a" }), proj({ folder: "X:\\p\\b" })]);
  assert.equal(r.ok, false);
  assert.ok(r.issues?.some((i) => i.field === "id"));
});

test("AC7 all problems are reported together and nothing is used", () => {
  const r = parse([proj({ id: "one", repo: "bad" }), proj({ id: "two", folder: "rel", translations: "zzz" })]);
  assert.equal(r.ok, false);
  assert.ok((r.issues?.length ?? 0) >= 3);
  const fields = r.issues?.map((i) => `${i.project}:${i.field}`);
  assert.ok(fields?.includes("one:repo"));
  assert.ok(fields?.includes("two:folder"));
  assert.ok(fields?.includes("two:translations"));
  assert.equal(r.projects, undefined);
});

test("AC7 a list element that is not an object is reported by position", () => {
  const r = parse([proj(), 5]);
  assert.equal(r.ok, false);
  assert.ok(r.issues?.some((i) => /project 2/.test(i.message) || i.project === "project 2"));
});

test("AC6 not JSON names the file and gives a position", () => {
  const r = parse("[ {");
  assert.equal(r.ok, false);
  assert.equal(r.reason, "invalid-json");
  assert.match(r.message, /config\/local\/projects\.json/);
  assert.match(r.message, /position|line/i);
});

test("AC6 a JSON error never repeats text from the file", () => {
  const secret = "SECRET-FOLDER-TEXT";
  for (const t of [`Q:/${secret}/x`, `tru ${secret}`, `{"folder":${secret}}`, `["${secret}`, `[1] ${secret}`]) {
    const r = parse(t);
    assert.equal(r.reason, "invalid-json", t);
    assert.ok(!r.message.includes("SECRET") && !r.message.includes("Q:"), r.message);
    assert.match(r.message, /position|line|the exact place could not be found/i);
  }
});

test("AC6 empty and whitespace-only text", () => {
  for (const t of ["", "  \n\t "]) {
    const r = parse(t);
    assert.equal(r.ok, false);
    assert.equal(r.reason, "empty");
    assert.match(r.message, /config\/local\/projects\.json/);
  }
});

test("AC6 an object, a string or null is not a list", () => {
  for (const t of ["{}", '"x"', "null", "5"]) {
    const r = parse(t);
    assert.equal(r.ok, false, t);
    assert.equal(r.reason, "not-a-list");
    assert.match(r.message, /config\/local\/projects\.json/);
  }
});

test("AC6 a leading BOM is accepted", () => {
  const r = parse(`\uFEFF${JSON.stringify([proj()])}`);
  assert.equal(r.ok, true, JSON.stringify(r));
});

test("AC9 an empty list is valid with the message No projects registered yet.", () => {
  const r = parse("[]");
  assert.equal(r.ok, true);
  assert.equal(r.projects?.length, 0);
  assert.equal(r.message, "No projects registered yet.");
});

test("AC13 an unknown field is a warning naming project and field, not an error", () => {
  const r = parse([proj({ colour: "red" })]);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.warnings?.length, 1);
  assert.match(r.warnings?.[0].message ?? "", /alpha/);
  assert.match(r.warnings?.[0].message ?? "", /colour/);
});

test("AC13 a __proto__ key does not pollute and is ignored", () => {
  const r = parse(`[${JSON.stringify(proj()).slice(0, -1)},"__proto__":{"x":1}}]`);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(({} as Record<string, unknown>).x, undefined);
  assert.equal(Object.hasOwn((r.projects?.[0] ?? {}) as object, "x"), false);
});

test("AC3 same folder in two projects is a warning, not an error", () => {
  const r = parse([proj({ id: "a" }), proj({ id: "b" })]);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok((r.warnings?.length ?? 0) >= 1);
});

// File based
async function load(file: string): Promise<RegistryState> {
  return createRegistry(file).reload();
}

test("AC4 a valid file returns the projects in file order", async () => {
  const base = tmp();
  const file = path.join(base, "projects.json");
  fs.writeFileSync(file, JSON.stringify([mkProject(base, "zeta"), mkProject(base, "alpha")]));
  const s = await load(file);
  assert.equal(s.ok, true, JSON.stringify(s));
  if (s.ok) {
    assert.deepEqual(
      s.projects.map((p) => p.id),
      ["zeta", "alpha"],
    );
    assert.equal(s.projects[0].folderState.found, true);
    assert.equal(s.message, "2 projects registered.");
  }
});

test("AC5 a missing file gives the plain-language message and no throw", async () => {
  const s = await load(path.join(tmp(), "nope.json"));
  assert.equal(s.ok, false);
  if (!s.ok) {
    assert.equal(s.reason, "missing");
    assert.equal(
      s.message,
      "No project list found; copy config/projects.example.json to config/local/projects.json and edit it.",
    );
    assert.doesNotMatch(s.message, /\bat .*\(|\.ts:\d+/);
  }
});

test("AC6 an empty file and an invalid file give errors from loadRegistry", async () => {
  const base = tmp();
  const file = path.join(base, "p.json");
  fs.writeFileSync(file, "");
  let s = await load(file);
  assert.ok(!s.ok && s.reason === "empty");
  fs.writeFileSync(file, "{oops");
  s = await load(file);
  assert.ok(!s.ok && s.reason === "invalid-json");
});

test("AC6 a folder instead of a file is unreadable, not a crash", async () => {
  const s = await load(tmp());
  assert.ok(!s.ok && s.reason === "unreadable");
});

test("AC6 a file over 1 MiB is too large", async () => {
  const file = path.join(tmp(), "p.json");
  fs.writeFileSync(file, `[${" ".repeat(1024 * 1024 + 10)}]`);
  const s = await load(file);
  assert.ok(!s.ok && s.reason === "too-large");
});

test("AC8 a missing folder marks only that project and refuses path resolving", async () => {
  const base = tmp();
  const good = mkProject(base, "good");
  const gone = proj({ id: "gone", name: "Gone", folder: path.join(base, "does-not-exist") });
  const file = path.join(base, "p.json");
  fs.writeFileSync(file, JSON.stringify([gone, good]));
  const reg = createRegistry(file);
  const s = await reg.reload();
  assert.equal(s.ok, true, JSON.stringify(s));
  if (s.ok) {
    const g = s.projects.find((p) => p.id === "gone");
    const o = s.projects.find((p) => p.id === "good");
    assert.equal(g?.folderState.found, false);
    if (g && !g.folderState.found) {
      assert.match(g.folderState.message, /folder not found/i);
      assert.ok(!g.folderState.message.includes(base));
    }
    assert.equal(o?.folderState.found, true);
  }
  await assert.rejects(
    reg.resolveInProject("gone", "a.txt"),
    (e: { reason?: string }) => e.reason === "folder-not-found",
  );
  const ok = await reg.resolveInProject("good", "a.txt");
  assert.equal(ok, path.join(fs.realpathSync.native(path.join(base, "good")), "a.txt"));
});

test("AC8 messages never contain absolute paths of the file or folders", async () => {
  const base = tmp();
  const file = path.join(base, "p.json");
  fs.writeFileSync(file, "[ {");
  const s = await load(file);
  assert.ok(!s.ok);
  assert.ok(!JSON.stringify(s).includes(base));
});

test("AC12 a re-read after a fix replaces an earlier error and back", async () => {
  const base = tmp();
  const file = path.join(base, "p.json");
  const reg = createRegistry(file);
  assert.equal(reg.state().ok, false); // not read yet
  fs.writeFileSync(file, "nonsense");
  assert.equal((await reg.reload()).ok, false);
  fs.writeFileSync(file, JSON.stringify([mkProject(base, "a")]));
  assert.equal((await reg.reload()).ok, true);
  assert.equal(reg.state().ok, true);
  fs.writeFileSync(file, "[");
  assert.equal((await reg.reload()).ok, false);
  assert.equal(reg.state().ok, false);
});

test("AC12 concurrent reloads share one read", async () => {
  const base = tmp();
  const file = path.join(base, "p.json");
  fs.writeFileSync(file, "[]");
  const reg = createRegistry(file);
  const a = reg.reload();
  const b = reg.reload();
  assert.equal(a, b);
  await a;
});

test("AC12 100 projects load in under 100 ms, without writing the file", async () => {
  const base = tmp();
  const list = Array.from({ length: 100 }, (_, i) => mkProject(base, `p${i}`));
  const file = path.join(base, "p.json");
  fs.writeFileSync(file, JSON.stringify(list));
  fs.chmodSync(file, 0o444);
  const before = fs.readFileSync(file, "utf8");
  const mtime = fs.statSync(file).mtimeMs;
  const reg = createRegistry(file);
  await reg.reload();
  const times: number[] = [];
  for (let i = 0; i < 3; i++) {
    const t = performance.now();
    const s = await reg.reload();
    times.push(performance.now() - t);
    assert.equal(s.ok, true);
  }
  times.sort((x, y) => x - y);
  assert.ok(times[1] < 100, `median ${times[1]} ms`);
  assert.equal(fs.readFileSync(file, "utf8"), before);
  assert.equal(fs.statSync(file).mtimeMs, mtime);
});

const NEUTRAL = /the exact place could not be found; check for a missing quote, comma or bracket/;

test("#24 no position from the parser gives a neutral sentence, no location claim", () => {
  const msg = jsonErrorPlace(new SyntaxError("Unexpected token b MARKER-XYZ"));
  assert.match(msg, NEUTRAL);
  assert.ok(!/position unknown|start of the file|MARKER/.test(msg), msg);
});

test("#24 position-bearing errors keep their wording", () => {
  assert.equal(jsonErrorPlace(new SyntaxError("x at position 7")), " at position 7");
  assert.equal(
    jsonErrorPlace(new SyntaxError("x at position 7 (line 2 column 3)")),
    " at position 7 (line 2, column 3)",
  );
});

test("#24 inputs without a position never say 'start of the file' and never leak text", () => {
  for (const t of ['{"a":b}', "tru", '{"a":MARKER-XYZ}']) {
    const r = parse(t);
    assert.equal(r.reason, "invalid-json", t);
    assert.ok(!/position unknown|start of the file|MARKER/.test(r.message), r.message);
    assert.match(r.message, /config\/local\/projects\.json/);
    assert.match(r.message, /position|line|the exact place could not be found/);
  }
});

test("#24 a 5000-line broken file gives one short message", () => {
  const r = parse(`[\n${'{"a": 1},\n'.repeat(5000)}MARKER-XYZ`);
  assert.equal(r.reason, "invalid-json");
  assert.ok(r.message.length < 300 && !r.message.includes("MARKER") && !r.message.includes("\n"));
});

// Addendum 1 of #48, AC-W1: run.opens.
function runOf(r: ReturnType<typeof parse>): Record<string, unknown> {
  return ((r.projects ?? [])[0] as { run: Record<string, unknown> }).run;
}
test("AC-W1 opens window and opens web are accepted with a command", () => {
  for (const opens of ["window", "web"]) {
    const r = parse([proj({ run: { command: ["godot", "--path", "game"], opens } })]);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(runOf(r), { command: ["godot", "--path", "game"], opens });
  }
});
test("AC-W1 absent opens becomes web in the parsed project; url projects get no opens", () => {
  const r = parse([proj({ run: { command: ["npm", "run", "dev"] } })]);
  assert.equal(r.ok, true);
  assert.deepEqual(runOf(r), { command: ["npm", "run", "dev"], opens: "web" });
  const u = parse([proj()]);
  assert.deepEqual(runOf(u), { url: "https://example.com/" });
});
test("AC-W1 the error sentences are exact", () => {
  const only = parse([proj({ run: { url: "https://a.b/", opens: "window" } })]);
  assert.ok(only.issues?.some((i) => i.field === "run" && i.message.includes('"opens" only goes with "command".')));
  for (const opens of ["Window", "", 1, null]) {
    const r = parse([proj({ run: { command: ["x"], opens } })]);
    assert.ok(
      r.issues?.some((i) => i.field === "run" && i.message.includes('"opens" must be "web" or "window".')),
      JSON.stringify([opens, r.issues]),
    );
  }
});
