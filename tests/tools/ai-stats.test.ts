// AC12: tools/ai-stats/collect.ts. Run: node --test tests/tools/ai-stats.test.ts
// The script runs from a temp copy with a temp home, so the real ledger and ~/.claude* are never touched.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, afterEach, beforeEach, describe, test } from "node:test";
import { pathToFileURL } from "node:url";
import {
  guardMarker,
  isolatedEnv,
  isolateHome,
  makeTempRoot,
  REAL_LEDGER,
  REPO,
  type TempRoot,
} from "./helpers/temp-root.ts";
import { installWriteGuard } from "./helpers/write-guard.ts";

interface Row {
  key: string;
  project: string;
  session: string;
  run: string;
  role: string;
  kind: string;
  description: string;
  task: string;
  branch: string;
  model: string;
  effort: string;
  overridden: boolean;
  day: string;
  calls: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  activeMs: number;
  firstTs: string;
  lastTs: string;
}
interface Group {
  group: Record<string, string>;
  runs: number;
  calls: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
  weighted: number;
  activeMin: number;
}
interface Mod {
  scan(): Map<string, Row>;
  collect(): { total: number; fresh: number };
  loadLedger(): Row[];
  filter(rows: Row[], f: Record<string, string>): Row[];
  groupBy(rows: Row[], keys: (keyof Row)[]): Group[];
}

const FIXTURES = path.join(REPO, "tests", "tools", "fixtures", "ai-stats", "projects");
// A real Claude Code session hook may write the real ledger while the tests run, so the guard
// cannot compare the real file before and after. Instead every write to the real path is recorded:
// in this process by a wrapper on node:fs, in spawned children by a preload (see isolatedEnv).
const realWrites: string[] = [];
installWriteGuard(REAL_LEDGER, (op) => realWrites.push(op));

let t: TempRoot;
let restore: () => void;

after(() => {
  assert.deepEqual(realWrites, [], "the tests must never write the real data/ai-usage.json");
});
beforeEach(() => {
  t = makeTempRoot("ai-stats");
  restore = isolateHome(t.home);
});
afterEach(() => {
  const marker = guardMarker(t.home);
  if (fs.existsSync(marker)) realWrites.push(...fs.readFileSync(marker, "utf8").split("\n").filter(Boolean));
  restore();
  t.cleanup();
});

const load = async (): Promise<Mod> => (await import(pathToFileURL(t.script).href)) as Mod;
const installFixtures = (): void => {
  fs.cpSync(FIXTURES, path.join(t.home, ".claude", "projects"), { recursive: true });
};
const find = (rows: Iterable<Row>, p: Partial<Row>): Row => {
  const hit = [...rows].filter((r) => Object.entries(p).every(([k, v]) => r[k as keyof Row] === v));
  assert.equal(hit.length, 1, `expected exactly one row for ${JSON.stringify(p)}, got ${hit.length}`);
  return hit[0];
};

describe("normal session", () => {
  test("rows per role, model, effort and branch with exact sums", async () => {
    installFixtures();
    const rows = (await load()).scan();
    // 6 from sess-a (main x2 branches, t1, t2, x1, x2) + 1 from broken.jsonl; empty.jsonl gives none
    assert.equal(rows.size, 7);
    for (const r of rows.values()) assert.equal(r.project, "sample-project");

    // msg_1 is spread over two lines (second partial): per-field maximum -> in 100, out 50, cr 1000, cw 200.
    // msg_2 adds 10/20/30/40. The <synthetic> line is ignored. Totals: in 110, out 70, cr 1030, cw 240, 2 calls.
    // Active time: 60 s + 60 s, the 600 s gap is skipped, then 30 s to the synthetic line = 150 000 ms.
    const a = find(rows.values(), { run: "main", branch: "3-app-skeleton" });
    assert.deepEqual(
      [a.role, a.kind, a.model, a.effort, a.day, a.task, a.overridden],
      ["orchestrator", "orchestrator", "claude-opus-5-5", "medium", "2027-01-04", "3", false],
    );
    assert.deepEqual(
      [a.calls, a.input, a.output, a.cacheRead, a.cacheWrite, a.activeMs],
      [2, 110, 70, 1030, 240, 150000],
    );
    assert.equal(a.lastTs, "2027-01-04T10:12:00.000Z");
  });

  test("the orchestrator is split by branch", async () => {
    installFixtures();
    const rows = (await load()).scan();
    const b = find(rows.values(), { run: "main", branch: "5-other-task" });
    assert.deepEqual(
      [b.task, b.effort, b.calls, b.input, b.output, b.cacheRead, b.cacheWrite],
      ["5", "high", 1, 1, 2, 3, 4],
    );
    // 30 s (synthetic line to the user line) + 30 s (user line to the response) after the branch change
    assert.equal(b.activeMs, 60000);
  });

  test("a response spread over several lines counts once with the per-field maximum", async () => {
    installFixtures();
    const rows = (await load()).scan();
    const a = find(rows.values(), { run: "main", branch: "3-app-skeleton" });
    assert.equal(a.calls, 2); // msg_1 (two lines) + msg_2, not 3
    assert.equal(a.output, 70); // 50 + 20, not 5 + 50 + 20
    assert.equal(a.cacheRead, 1030); // the partial second line did not erase cache read
  });

  test("team agents: kind team, role, description, task from branch or description, overridden flag", async () => {
    installFixtures();
    const rows = (await load()).scan();
    const t1 = find(rows.values(), { run: "t1" });
    assert.deepEqual(
      [t1.role, t1.kind, t1.description, t1.task, t1.overridden, t1.model, t1.effort],
      ["tester", "team", "Tests for #3", "3", false, "claude-sonnet-5-5", "medium"],
    );
    assert.deepEqual(
      [t1.calls, t1.input, t1.output, t1.cacheRead, t1.cacheWrite, t1.activeMs],
      [1, 7, 8, 9, 10, 20000],
    );
    const t2 = find(rows.values(), { run: "t2" });
    assert.deepEqual([t2.role, t2.kind, t2.task, t2.overridden, t2.branch], ["developer", "team", "7", true, ""]);
  });

  test("throwaway agents: built-in flag, or no meta file (general-purpose)", async () => {
    installFixtures();
    const rows = (await load()).scan();
    const x1 = find(rows.values(), { run: "x1" });
    assert.deepEqual([x1.role, x1.kind, x1.effort, x1.task], ["Explore", "throwaway", "", ""]);
    const x2 = find(rows.values(), { run: "x2" });
    assert.deepEqual([x2.role, x2.kind, x2.overridden], ["general-purpose", "throwaway", false]);
  });
});

describe("empty, broken and missing input", () => {
  test("an empty transcript file gives no rows and no error", async () => {
    fs.mkdirSync(path.join(t.home, ".claude", "projects", "p"), { recursive: true });
    fs.writeFileSync(path.join(t.home, ".claude", "projects", "p", "e.jsonl"), "");
    assert.equal((await load()).scan().size, 0);
  });

  test("a malformed line is skipped, the other lines count", async () => {
    installFixtures();
    const rows = (await load()).scan();
    const b = find(rows.values(), { session: "broken" });
    assert.deepEqual([b.calls, b.input, b.output, b.branch, b.day], [1, 5, 6, "9-broken-case", "2027-01-05"]);
    assert.equal(b.activeMs, 10000); // 09:00:00 -> 09:00:10, the broken line has no timestamp
  });

  test("a missing transcript folder gives an empty ledger", async () => {
    const m = await load();
    assert.deepEqual(m.collect(), { total: 0, fresh: 0 });
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(t.root, "data", "ai-usage.json"), "utf8")), []);
  });

  test("CLAUDE_CONFIG_DIR pointing to a missing folder does not crash", async () => {
    restore();
    restore = isolateHome(t.home, path.join(t.root, "does-not-exist"));
    const m = await load();
    assert.doesNotThrow(() => m.scan());
    assert.equal(m.scan().size, 0);
  });

  test("CLAUDE_CONFIG_DIR and every .claude* folder of the home are read", async () => {
    const mk = (dir: string, session: string): void => {
      const p = path.join(dir, "projects", "pp");
      fs.mkdirSync(p, { recursive: true });
      const line = (id: string): string =>
        JSON.stringify({
          type: "assistant",
          timestamp: "2027-03-01T10:00:00.000Z",
          cwd: "/fixtures/multi",
          message: { id, model: "claude-opus-5-5", usage: { input_tokens: 1 } },
        });
      fs.writeFileSync(path.join(p, `${session}.jsonl`), `${line(session)}\n`);
    };
    mk(path.join(t.home, ".claude"), "s-default");
    mk(path.join(t.home, ".claude-work"), "s-work");
    mk(path.join(t.root, "custom"), "s-custom");
    restore();
    restore = isolateHome(t.home, path.join(t.root, "custom"));
    const rows = (await load()).scan();
    assert.deepEqual([...rows.values()].map((r) => r.session).sort(), ["s-custom", "s-default", "s-work"]);
  });
});

describe("large transcript", () => {
  test("6000 assistant lines are summed exactly and fast", { timeout: 30_000 }, async () => {
    const dir = path.join(t.home, ".claude", "projects", "big");
    fs.mkdirSync(dir, { recursive: true });
    const start = Date.parse("2027-02-01T00:00:00.000Z");
    const lines: string[] = [];
    for (let i = 0; i < 6000; i++) {
      lines.push(
        JSON.stringify({
          type: "assistant",
          timestamp: new Date(start + i * 1000).toISOString(),
          cwd: "/fixtures/big",
          gitBranch: "1-big",
          effort: "low",
          message: {
            id: `m${i}`,
            model: "claude-opus-5-5",
            usage: { input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 3, cache_creation_input_tokens: 4 },
          },
        }),
      );
    }
    fs.writeFileSync(path.join(dir, "big.jsonl"), `${lines.join("\n")}\n`);
    const m = await load();
    const t0 = performance.now();
    const rows = m.scan();
    const ms = performance.now() - t0;
    assert.equal(rows.size, 1);
    const r = [...rows.values()][0];
    assert.deepEqual(
      [r.calls, r.input, r.output, r.cacheRead, r.cacheWrite, r.activeMs],
      [6000, 6000, 12000, 18000, 24000, 5999000], // 5999 gaps of 1 s
    );
    assert.ok(ms < 5000, `scan took ${ms} ms`);
  });
});

describe("write guard", () => {
  test("a child with the preload records writes to the guarded stand-in path, in every fs variant", () => {
    const standIn = path.join(t.root, "stand-in.json");
    const probe = path.join(t.root, "probe.mjs");
    fs.writeFileSync(
      probe,
      [
        'import fs from "node:fs";',
        'import { writeFile } from "node:fs/promises";',
        'import { pathToFileURL } from "node:url";',
        "const p = process.argv[2];",
        'fs.writeFileSync(p, "a");',
        'fs.appendFileSync(Buffer.from(p), "b");',
        'fs.writeFileSync(pathToFileURL(p), "c");',
        'fs.closeSync(fs.openSync(p, "w"));',
        "fs.createWriteStream(p).end();",
        'await writeFile(p, "d");',
        'await new Promise((r) => fs.writeFile(p, "e", r));',
        'fs.writeFileSync(p + ".other", "not guarded");',
        'fs.readFileSync(p, "utf8");',
      ].join("\n"),
    );
    execFileSync(process.execPath, [probe, standIn], {
      env: isolatedEnv(t.home, { HQ_GUARD_PATH: standIn }),
      cwd: t.root,
    });
    const ops = fs.readFileSync(guardMarker(t.home), "utf8").split("\n").filter(Boolean);
    fs.rmSync(guardMarker(t.home)); // the stand-in writes are expected, so they do not fail the run
    for (const op of [
      "writeFileSync",
      "appendFileSync",
      "openSync",
      "createWriteStream",
      "promises.writeFile",
      "writeFile",
    ])
      assert.ok(ops.includes(op), `${op} should be recorded, got ${ops.join(",")}`);
    assert.ok(ops.filter((o) => o === "writeFileSync").length >= 2, "string and URL paths are recorded");
  });
});

describe("split responses", () => {
  test("a response crossing midnight UTC takes its first line's timestamp and day", async () => {
    const dir = path.join(t.home, ".claude", "projects", "split-project");
    fs.mkdirSync(dir, { recursive: true });
    const line = (ts: string, out: number): string =>
      JSON.stringify({
        type: "assistant",
        timestamp: ts,
        cwd: "/fixtures/split-project",
        message: { id: "msg_x", model: "claude-opus-5-5", usage: { input_tokens: 1, output_tokens: out } },
      });
    fs.writeFileSync(
      path.join(dir, "s.jsonl"),
      [line("2027-02-01T23:59:58.000Z", 1), line("2027-02-02T00:00:03.000Z", 5)].join("\n") + "\n",
    );
    const rows = [...(await load()).scan().values()].filter((r) => r.project === "split-project");
    assert.equal(rows.length, 1);
    assert.equal(rows[0].day, "2027-02-01");
    assert.equal(rows[0].firstTs, "2027-02-01T23:59:58.000Z");
    assert.equal(rows[0].output, 5);
  });
});

describe("ledger", () => {
  test("merge keeps rows of deleted transcripts and fresh data wins", async () => {
    installFixtures();
    const m = await load();
    const fresh = m.scan();
    const a = find(fresh.values(), { run: "main", branch: "3-app-skeleton" });
    const stale: Row = { ...a, calls: 999 };
    const gone: Row = {
      ...a,
      key: "gone|s|main|m|e|2026-01-01|b",
      project: "gone",
      firstTs: "2026-01-01T00:00:00.000Z",
    };
    fs.mkdirSync(path.join(t.root, "data"), { recursive: true });
    fs.writeFileSync(path.join(t.root, "data", "ai-usage.json"), JSON.stringify([stale, gone]));
    assert.deepEqual(m.collect(), { total: 8, fresh: 7 });
    const ledger = m.loadLedger();
    assert.equal(ledger.length, 8);
    assert.equal(find(ledger, { key: a.key }).calls, 2);
    assert.equal(find(ledger, { project: "gone" }).key, gone.key);
    const firsts = ledger.map((r) => r.firstTs);
    assert.deepEqual(firsts, [...firsts].sort(), "ledger is sorted by first timestamp");
  });

  test("collecting twice does not duplicate rows", async () => {
    installFixtures();
    const m = await load();
    m.collect();
    assert.deepEqual(m.collect(), { total: 7, fresh: 7 });
  });

  test("writes only into the temp root", async () => {
    installFixtures();
    (await load()).collect();
    assert.ok(fs.existsSync(path.join(t.root, "data", "ai-usage.json")));
  });
});

describe("filter and groupBy", () => {
  const rowsOf = async (): Promise<{ m: Mod; rows: Row[] }> => {
    installFixtures();
    const m = await load();
    return { m, rows: [...m.scan().values()] };
  };
  const runs = (rows: Row[]): string[] => rows.map((r) => r.run).sort();

  test("--project", async () => {
    const { m, rows } = await rowsOf();
    assert.equal(m.filter(rows, { project: "sample-project" }).length, 7);
    assert.equal(m.filter(rows, { project: "other" }).length, 0);
  });
  test("--role matches role and kind", async () => {
    const { m, rows } = await rowsOf();
    assert.deepEqual(runs(m.filter(rows, { role: "tester" })), ["t1"]);
    assert.deepEqual(runs(m.filter(rows, { role: "throwaway" })), ["x1", "x2"]);
    assert.deepEqual(runs(m.filter(rows, { role: "team" })), ["t1", "t2"]);
    assert.equal(m.filter(rows, { role: "orchestrator" }).length, 3);
  });
  test("--task with and without #", async () => {
    const { m, rows } = await rowsOf();
    assert.deepEqual(runs(m.filter(rows, { task: "#3" })), ["main", "t1"]);
    assert.deepEqual(runs(m.filter(rows, { task: "3" })), ["main", "t1"]);
    assert.deepEqual(runs(m.filter(rows, { task: "7" })), ["t2"]);
  });
  test("--model is a substring match", async () => {
    const { m, rows } = await rowsOf();
    assert.equal(m.filter(rows, { model: "haiku" }).length, 2);
    assert.equal(m.filter(rows, { model: "opus" }).length, 3);
  });
  test("--effort is an exact match", async () => {
    const { m, rows } = await rowsOf();
    assert.deepEqual(runs(m.filter(rows, { effort: "high" })), ["main", "t2"]);
    assert.equal(m.filter(rows, { effort: "hig" }).length, 0);
  });
  test("--since and --until are inclusive days", async () => {
    const { m, rows } = await rowsOf();
    assert.equal(m.filter(rows, { since: "2027-01-05" }).length, 1);
    assert.equal(m.filter(rows, { until: "2027-01-04" }).length, 6);
    assert.equal(m.filter(rows, { since: "2027-01-04", until: "2027-01-04" }).length, 6);
    assert.equal(m.filter(rows, { since: "2027-01-06" }).length, 0);
  });
  test("filters combine and an empty result groups to nothing", async () => {
    const { m, rows } = await rowsOf();
    assert.equal(m.filter(rows, { role: "tester", effort: "high" }).length, 0);
    assert.deepEqual(m.groupBy([], ["role"]), []);
  });
  test("groupBy sums, counts runs and shows - for empty values", async () => {
    const { m, rows } = await rowsOf();
    const g = m.groupBy(rows, ["role", "model", "effort"]);
    assert.equal(g.length, 6);
    const orch = g.find((x) => x.group.role === "orchestrator" && x.group.effort === "medium");
    assert.ok(orch);
    // sess-a main (110/70/1030/240) + broken (5/6/0/0), 3 calls, 2 runs; active 150 000 + 10 000 ms
    assert.deepEqual(
      [orch.runs, orch.calls, orch.input, orch.output, orch.cacheRead, orch.cacheWrite, orch.total],
      [2, 3, 115, 76, 1030, 240, 1461],
    );
    assert.equal(orch.weighted, 898); // 115 + 240*1.25 + 1030*0.1 + 76*5
    assert.equal(orch.activeMin, 2.7);
    assert.ok(g.some((x) => x.group.role === "Explore" && x.group.effort === "-"));
    assert.deepEqual(
      g.map((x) => x.weighted),
      g.map((x) => x.weighted).sort((a, b) => b - a),
      "sorted by weighted tokens, descending",
    );
  });
  test("groupBy by kind and by day", async () => {
    const { m, rows } = await rowsOf();
    const byKind = m.groupBy(rows, ["kind"]);
    assert.deepEqual(byKind.map((x) => x.group.kind).sort(), ["orchestrator", "team", "throwaway"]);
    assert.equal(byKind.find((x) => x.group.kind === "throwaway")?.calls, 2);
    assert.deepEqual(
      m
        .groupBy(rows, ["day"])
        .map((x) => x.group.day)
        .sort(),
      ["2027-01-04", "2027-01-05"],
    );
  });
});

describe("command line", () => {
  test("report --json --by role,model,effort --since 2027-01-04", () => {
    installFixtures();
    const out = execFileSync(
      process.execPath,
      [t.script, "report", "--json", "--by", "role,model,effort", "--since", "2027-01-04"],
      { env: isolatedEnv(t.home), cwd: t.root, encoding: "utf8" },
    );
    const groups = JSON.parse(out) as Group[];
    assert.equal(groups.length, 6);
    const tester = groups.find((g) => g.group.role === "tester");
    assert.deepEqual(
      [tester?.runs, tester?.calls, tester?.input, tester?.output, tester?.cacheRead, tester?.cacheWrite],
      [1, 1, 7, 8, 9, 10],
    );
    assert.deepEqual(tester?.group, { role: "tester", model: "claude-sonnet-5-5", effort: "medium" });
    assert.ok(fs.existsSync(path.join(t.root, "data", "ai-usage.json")));
  });

  test("collect --quiet prints nothing and writes the temp ledger", () => {
    installFixtures();
    const out = execFileSync(process.execPath, [t.script, "collect", "--quiet"], {
      env: isolatedEnv(t.home),
      cwd: t.root,
      encoding: "utf8",
    });
    assert.equal(out, "");
    assert.equal((JSON.parse(fs.readFileSync(path.join(t.root, "data", "ai-usage.json"), "utf8")) as Row[]).length, 7);
  });
});
