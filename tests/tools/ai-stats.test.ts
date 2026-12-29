// AC12: tools/ai-stats/collect.ts. Run: node --test tests/tools/ai-stats.test.ts
// The script runs from a temp copy with a temp home, so the real ledger and ~/.claude* are never touched.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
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

// Issue #108: the account key and the cost rule for local models. All folder names are invented.
interface AccountRow extends Row {
  configDir?: string;
  account?: string;
}
interface AccountMod {
  configDirs(): string[];
  scan(): Map<string, AccountRow>;
  collect(): { total: number; fresh: number };
  loadLedger(): AccountRow[];
  loadAccounts(): { labels: Map<string, string>; warning: string };
  accountOf(configDir: string | undefined, labels: Map<string, string>): string;
  withAccounts(rows: AccountRow[], labels: Map<string, string>): AccountRow[];
  isLocalModel(model: string): boolean;
}

const CLAUDE_MODEL = "claude-opus-5-5";
const LOCAL_MODEL = "qwen4-fixture-30b";
const NOTE = "weighted is 0 for local models (no cost)";
const loadAccountMod = async (): Promise<AccountMod> =>
  (await import(pathToFileURL(t.script).href)) as unknown as AccountMod;
const home = (folder: string): string => path.join(t.home, folder);

interface Session {
  project?: string;
  session?: string;
  model?: string;
  calls?: number;
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  day?: string;
  agentCalls?: number; // also write one team agent run with this many calls
}

// Writes a transcript into <dir>/projects/; calls are 10 s apart, the usage figures are per call.
function writeSession(dir: string, s: Session = {}): string {
  const { project = "demo", session = "s1", model = CLAUDE_MODEL, calls = 1, day = "2027-04-01" } = s;
  const entries = (run: string, n: number): string[] =>
    Array.from({ length: n }, (_, i) =>
      JSON.stringify({
        type: "assistant",
        timestamp: new Date(Date.parse(`${day}T10:00:00.000Z`) + i * 10_000).toISOString(),
        cwd: `/fixtures/${project}`,
        gitBranch: "1-demo",
        message: {
          id: `${session}-${run}-${i}`,
          model,
          usage: {
            input_tokens: s.input ?? 1,
            output_tokens: s.output ?? 0,
            cache_read_input_tokens: s.cacheRead ?? 0,
            cache_creation_input_tokens: s.cacheWrite ?? 0,
          },
        },
      }),
    );
  const lines = (run: string, n: number): string => `${entries(run, n).join("\n")}\n`;
  const projectDir = path.join(dir, "projects", project);
  fs.mkdirSync(projectDir, { recursive: true });
  const file = path.join(projectDir, `${session}.jsonl`);
  fs.writeFileSync(file, lines("main", calls));
  if (s.agentCalls) {
    const sub = path.join(projectDir, session, "subagents");
    fs.mkdirSync(sub, { recursive: true });
    fs.writeFileSync(path.join(sub, "agent-a1.jsonl"), lines("a1", s.agentCalls));
    fs.writeFileSync(path.join(sub, "agent-a1.meta.json"), '{"agentType":"tester"}');
  }
  return file;
}

const ledgerPath = (): string => path.join(t.root, "data", "ai-usage.json");
const readLedger = (): AccountRow[] => JSON.parse(fs.readFileSync(ledgerPath(), "utf8")) as AccountRow[];
const writeLedger = (rows: AccountRow[]): void => {
  fs.mkdirSync(path.dirname(ledgerPath()), { recursive: true });
  fs.writeFileSync(ledgerPath(), JSON.stringify(rows));
};
const writeMapping = (content: string | Record<string, string>): void => {
  const dir = path.join(t.root, "config", "local");
  fs.mkdirSync(dir, { recursive: true });
  const text = typeof content === "string" ? content : JSON.stringify({ accounts: content });
  fs.writeFileSync(path.join(dir, "accounts.json"), text);
};

function cli(args: string[], env: Record<string, string> = {}): { status: number | null; out: string; err: string } {
  const r = spawnSync(process.execPath, [t.script, ...args], {
    env: isolatedEnv(t.home, env),
    cwd: t.root,
    encoding: "utf8",
    timeout: 90_000,
  });
  return { status: r.status, out: r.stdout, err: r.stderr };
}
const lines = (text: string): string[] => text.split("\n").filter((l) => l.trim() !== "");
const report = (...args: string[]): Group[] => {
  const r = cli(["report", "--json", ...args]);
  assert.equal(r.status, 0, r.err);
  return JSON.parse(r.out) as Group[];
};
// { "<key values joined by />": calls }
const callsBy = (...args: string[]): Record<string, number> =>
  Object.fromEntries(report(...args).map((g) => [Object.values(g.group).join("/"), g.calls]));

const threeAccounts = (): void => {
  writeSession(home(".claude"), { session: "c1", calls: 1 });
  writeSession(home(".claude-personal"), { session: "p1", calls: 2, agentCalls: 3 });
  writeSession(home(".claude-local"), { session: "l1", calls: 4, model: LOCAL_MODEL });
};

describe("AC1 a local-config session is in the report and collected exactly once", () => {
  const figures = { model: LOCAL_MODEL, calls: 2, input: 11, output: 12, cacheRead: 13, cacheWrite: 14 };

  test("its model id and token figures appear, and a second collect changes nothing", () => {
    writeSession(home(".claude-local"), figures);
    assert.equal(cli(["collect"]).status, 0);
    const first = readLedger();
    assert.equal(cli(["collect"]).status, 0);
    assert.deepEqual(readLedger(), first);
    assert.equal(first.length, 1);
    const [g] = report("--by", "model");
    assert.equal(g.group.model, LOCAL_MODEL);
    assert.deepEqual([g.calls, g.input, g.output, g.cacheRead, g.cacheWrite], [2, 22, 24, 26, 28]);
  });

  test("the ledger row stores the config folder name", () => {
    writeSession(home(".claude-local"), figures);
    cli(["collect"]);
    assert.equal(readLedger()[0].configDir, ".claude-local");
  });
});

describe("AC2 report --by account", () => {
  test("one line per account with the default labels company, personal, local", () => {
    threeAccounts();
    assert.deepEqual(callsBy("--by", "account"), { company: 1, personal: 5, local: 4 });
    const table = cli(["report", "--by", "account"]).out;
    for (const label of ["company", "personal", "local"]) assert.match(table, new RegExp(`^${label}\\s`, "m"));
  });

  test("the orchestrator row and the agent rows of one session have the same account", () => {
    threeAccounts();
    assert.deepEqual(callsBy("--by", "session,role,account", "--account", "personal"), {
      "p1/orchestrator/personal": 2,
      "p1/tester/personal": 3,
    });
  });

  test("the account is the folder, not the model: a local model in the default folder is company", () => {
    writeSession(home(".claude"), { session: "night", model: LOCAL_MODEL, calls: 2 });
    writeSession(home(".claude-local"), { session: "l1", model: LOCAL_MODEL, calls: 3 });
    assert.deepEqual(callsBy("--by", "account,model", "--model", "qwen"), {
      [`company/${LOCAL_MODEL}`]: 2,
      [`local/${LOCAL_MODEL}`]: 3,
    });
  });

  test("default labels: .claude, .claude-<name>, any other folder; no folder is unknown", async () => {
    const m = await loadAccountMod();
    const none = new Map<string, string>();
    assert.deepEqual(
      [".claude", ".claude-personal", ".claude-local", ".claude-work", "custom", ".hidden", undefined, ""].map((d) =>
        m.accountOf(d, none),
      ),
      ["company", "personal", "local", "work", "custom", "hidden", "unknown", "unknown"],
    );
  });

  test("a CLAUDE_CONFIG_DIR folder outside the home is labelled by its folder name", () => {
    const dir = path.join(t.root, ".spare-config");
    writeSession(dir);
    assert.equal(cli(["collect"], { CLAUDE_CONFIG_DIR: dir }).status, 0);
    assert.equal(readLedger()[0].configDir, ".spare-config");
    assert.deepEqual(callsBy("--by", "account"), { "spare-config": 1 });
  });
});

describe("AC3 --account filter", () => {
  test("shows only that account and combines with other filters and --by keys", () => {
    threeAccounts();
    writeSession(home(".claude-local"), { session: "l2", project: "other", calls: 6, model: LOCAL_MODEL });
    assert.deepEqual(callsBy("--account", "local", "--by", "project,model"), {
      [`demo/${LOCAL_MODEL}`]: 4,
      [`other/${LOCAL_MODEL}`]: 6,
    });
    assert.deepEqual(callsBy("--account", "local", "--project", "other", "--by", "role"), { orchestrator: 6 });
    assert.deepEqual(callsBy("--account", "personal", "--role", "tester", "--by", "account"), { personal: 3 });
  });

  test("an unknown account value gives the header line only and no error", () => {
    threeAccounts();
    const r = cli(["report", "--account", "nobody", "--by", "account"]);
    assert.equal(r.status, 0);
    assert.equal(r.err, "");
    assert.equal(lines(r.out).length, 1, r.out);
    assert.match(r.out, /^account\s+runs/);
    assert.deepEqual(report("--account", "nobody"), []);
  });
});

describe("AC4 one project used from two accounts", () => {
  test("--by project sums both accounts, --by project,account shows one line each", () => {
    writeSession(home(".claude"), { session: "c1", calls: 2 });
    writeSession(home(".claude-personal"), { session: "p1", calls: 3 });
    assert.deepEqual(callsBy("--by", "project"), { demo: 5 });
    assert.deepEqual(callsBy("--by", "project,account"), { "demo/company": 2, "demo/personal": 3 });
  });
});

describe("AC5 mapping file", () => {
  test("its labels are used, unlisted folders get the default, two folders may share a label", () => {
    threeAccounts();
    writeMapping({ ".claude": "day job", ".claude-personal": "day job" });
    assert.deepEqual(callsBy("--by", "account"), { "day job": 6, local: 4 });
    assert.deepEqual(callsBy("--account", "day job", "--by", "account"), { "day job": 6 });
  });

  test("a change relabels all rows, also those whose transcripts are deleted", () => {
    threeAccounts();
    assert.equal(cli(["collect"]).status, 0);
    for (const folder of [".claude", ".claude-personal", ".claude-local"])
      fs.rmSync(path.join(home(folder), "projects"), { recursive: true });
    writeMapping({ ".claude-local": "first" });
    assert.deepEqual(callsBy("--by", "account"), { company: 1, personal: 5, first: 4 });
    writeMapping({ ".claude-local": "second" });
    assert.deepEqual(callsBy("--by", "account"), { company: 1, personal: 5, second: 4 });
    assert.ok(
      readLedger().every((r) => r.account === undefined),
      "labels are never stored",
    );
  });

  test("labels are trimmed and a leading BOM is accepted", async () => {
    writeMapping(`\uFEFF${JSON.stringify({ accounts: { ".claude": "  home office " } })}`);
    const { labels, warning } = (await loadAccountMod()).loadAccounts();
    assert.equal(warning, "");
    assert.equal(labels.get(".claude"), "home office");
  });
});

describe("AC6 missing or broken mapping file", () => {
  test("a missing file is silent", async () => {
    threeAccounts();
    const { labels, warning } = (await loadAccountMod()).loadAccounts();
    assert.deepEqual([labels.size, warning], [0, ""]);
    const r = cli(["report", "--by", "account"]);
    assert.deepEqual([r.status, r.err], [0, ""]);
    assert.match(r.out, /^company\s/m);
  });

  const broken: [string, string][] = [
    ["invalid JSON", "{ not json"],
    ["an array", "[]"],
    ["null", "null"],
    ["no accounts key", "{}"],
    ["accounts is an array", '{"accounts":["company"]}'],
  ];
  for (const [name, text] of broken) {
    test(`${name}: one warning line, default labels, exit 0, valid JSON, ledger intact`, () => {
      threeAccounts();
      writeMapping(text);
      const r = cli(["report", "--json", "--by", "account"]);
      assert.equal(r.status, 0, r.err);
      assert.equal(lines(r.err).length, 1, r.err);
      assert.ok(r.err.startsWith("config/local/accounts.json:"), r.err);
      assert.ok(!r.err.includes(t.root), "no absolute path in the warning");
      const groups = JSON.parse(r.out) as Group[];
      assert.deepEqual(groups.map((g) => g.group.account).sort(), ["company", "local", "personal"]);
      assert.equal(readLedger().length, 4);
    });
  }

  test("an unreadable file (a directory) warns once and uses the defaults", () => {
    threeAccounts();
    fs.mkdirSync(path.join(t.root, "config", "local", "accounts.json"), { recursive: true });
    const r = cli(["report", "--by", "account"]);
    assert.equal(r.status, 0, r.err);
    assert.equal(lines(r.err).length, 1, r.err);
    assert.ok(r.err.startsWith("config/local/accounts.json:"), r.err);
    assert.match(r.out, /^company\s/m);
  });

  test("empty and non-string labels fall back per folder, the good entries still count, one warning", () => {
    threeAccounts();
    writeMapping('{"accounts":{".claude":"  ",".claude-local":7,".claude-personal":"mine"}}');
    const r = cli(["report", "--json", "--by", "account"]);
    assert.equal(r.status, 0, r.err);
    assert.equal(lines(r.err).length, 1, r.err);
    assert.ok(r.err.startsWith("config/local/accounts.json:"), r.err);
    const groups = JSON.parse(r.out) as Group[];
    assert.deepEqual(groups.map((g) => g.group.account).sort(), ["company", "local", "mine"]);
  });

  test("collect --quiet prints nothing and succeeds with a broken file", () => {
    threeAccounts();
    writeMapping("{ not json");
    const r = cli(["collect", "--quiet"]);
    assert.deepEqual([r.status, r.out, r.err], [0, "", ""]);
    assert.equal(readLedger().length, 4);
  });
});

describe("AC7 ledger rows without an account", () => {
  const oldRow = (project: string, extra: Partial<AccountRow> = {}): AccountRow => ({
    key: `${project}|s1|main|${CLAUDE_MODEL}||2027-04-01|1-demo`,
    project,
    session: "s1",
    run: "main",
    role: "orchestrator",
    kind: "orchestrator",
    description: "",
    task: "1",
    branch: "1-demo",
    model: CLAUDE_MODEL,
    effort: "",
    overridden: false,
    day: "2027-04-01",
    calls: 9,
    input: 91,
    output: 92,
    cacheRead: 93,
    cacheWrite: 94,
    activeMs: 120_000,
    firstTs: "2027-04-01T10:00:00.000Z",
    lastTs: "2027-04-01T10:02:00.000Z",
    ...extra,
  });

  test("a row with a transcript gets its account; one without keeps its numbers and is unknown", () => {
    writeSession(home(".claude-personal"), { calls: 2 });
    writeLedger([oldRow("demo"), oldRow("gone")]);
    const r = cli(["collect"]);
    assert.equal(r.status, 0, r.err);
    const rows = readLedger();
    assert.equal(rows.length, 2);
    const demo = rows.find((x) => x.project === "demo");
    assert.deepEqual([demo?.configDir, demo?.calls], [".claude-personal", 2]);
    assert.deepEqual(
      rows.find((x) => x.project === "gone"),
      oldRow("gone"),
    );
    assert.deepEqual(callsBy("--by", "project,account"), { "demo/personal": 2, "gone/unknown": 9 });
    assert.deepEqual(callsBy("--account", "unknown", "--by", "project"), { gone: 9 });
  });

  test("the mapping file cannot give unknown rows an account", () => {
    writeLedger([oldRow("gone"), oldRow("empty", { configDir: "" })]);
    writeMapping({ "": "company", ".claude": "company", unknown: "company" });
    assert.deepEqual(callsBy("--by", "account"), { unknown: 18 });
  });

  test("withAccounts adds the account, drops the folder field and leaves its input alone", async () => {
    const m = await loadAccountMod();
    const rows = [oldRow("demo", { configDir: ".claude-local" }), oldRow("gone")];
    const out = m.withAccounts(rows, new Map());
    assert.deepEqual(
      out.map((r) => [r.account, "configDir" in r, r.calls]),
      [
        ["local", false, 9],
        ["unknown", false, 9],
      ],
    );
    assert.deepEqual([rows[0].configDir, "account" in rows[0]], [".claude-local", false]);
  });
});

describe("AC8 missing and empty config folders", () => {
  test("no projects folder, projects as a file, and an empty projects folder add nothing", async () => {
    fs.mkdirSync(home(".claude-noprojects"));
    fs.mkdirSync(home(".claude-fileprojects"));
    fs.writeFileSync(path.join(home(".claude-fileprojects"), "projects"), "not a folder");
    fs.writeFileSync(home(".claude-afile"), "not a folder");
    fs.mkdirSync(path.join(home(".claude-empty"), "projects"), { recursive: true });
    const m = await loadAccountMod();
    assert.equal(m.scan().size, 0);
    assert.deepEqual(m.configDirs(), [home(".claude-empty")]);
  });

  test("CLAUDE_CONFIG_DIR without a usable projects folder is skipped", async () => {
    const noProjects = path.join(t.root, "bare");
    const fileProjects = path.join(t.root, "filed");
    fs.mkdirSync(noProjects);
    fs.mkdirSync(fileProjects);
    fs.writeFileSync(path.join(fileProjects, "projects"), "not a folder");
    const m = await loadAccountMod();
    for (const dir of [noProjects, fileProjects, path.join(t.root, "missing")]) {
      restore();
      restore = isolateHome(t.home, dir);
      assert.deepEqual(m.configDirs(), [], path.basename(dir));
      assert.equal(m.scan().size, 0);
    }
  });

  test("with no config folder at all, report prints the header line only", () => {
    const r = cli(["report", "--by", "account"]);
    assert.deepEqual([r.status, r.err], [0, ""]);
    assert.equal(lines(r.out).length, 1, r.out);
    assert.match(r.out, /^account\s+runs/);
  });
});

describe("AC9 a folder reached through CLAUDE_CONFIG_DIR and the home scan counts once", () => {
  const once = async (configDir: string): Promise<void> => {
    writeSession(home(".claude"), { calls: 3 });
    restore();
    restore = isolateHome(t.home, configDir);
    const m = await loadAccountMod();
    assert.equal(m.configDirs().length, 1, m.configDirs().join(", "));
    m.collect();
    const rows = m.loadLedger();
    assert.deepEqual(
      rows.map((r) => [r.calls, r.configDir]),
      [[3, ".claude"]],
    );
  };
  const windowsOnly = { skip: process.platform !== "win32" };

  test("the same path", () => once(home(".claude")));
  test("with a trailing separator", () => once(home(".claude") + path.sep));
  test("in other letter case", windowsOnly, () => once(home(".claude").toUpperCase()));
  test("through a directory link", () => {
    const link = path.join(t.root, "linked-config");
    fs.mkdirSync(home(".claude"), { recursive: true });
    fs.symlinkSync(home(".claude"), link, "junction");
    return once(link);
  });

  test("home folders come first, sorted by name, then CLAUDE_CONFIG_DIR", async () => {
    for (const name of [".claude-zeta", ".claude", ".claude-alpha"]) writeSession(home(name));
    const extra = path.join(t.root, "aaa");
    writeSession(extra);
    restore();
    restore = isolateHome(t.home, extra);
    assert.deepEqual((await loadAccountMod()).configDirs(), [
      home(".claude"),
      home(".claude-alpha"),
      home(".claude-zeta"),
      extra,
    ]);
  });
});

describe("AC10 the same session in two config folders is counted once", () => {
  const winner = async (): Promise<[number, number, string | undefined][]> => {
    const m = await loadAccountMod();
    assert.equal(m.collect().total, 1);
    assert.equal(m.collect().total, 1);
    return m.loadLedger().map((r) => [r.calls, r.input, r.configDir]);
  };

  for (const [more, less] of [
    [".claude", ".claude-personal"],
    [".claude-personal", ".claude"],
  ]) {
    test(`the copy with the most calls wins whole, not summed (${more} has more)`, async () => {
      writeSession(home(more), { calls: 3, input: 1 });
      writeSession(home(less), { calls: 1, input: 500 });
      assert.deepEqual(await winner(), [[3, 3, more]]);
    });
  }

  for (const [first, second] of [
    [".claude", ".claude-personal"],
    [".claude-local", ".claude-personal"],
    [".claude-Zed", ".claude-amy"],
  ]) {
    test(`identical copies: the folder name that sorts first wins (${first} before ${second})`, async () => {
      writeSession(home(second), { calls: 2 });
      writeSession(home(first), { calls: 2 });
      assert.deepEqual(await winner(), [[2, 2, first]]);
    });
  }

  test("a copied and continued session with an agent run stays under one account", async () => {
    writeSession(home(".claude"), { calls: 2 });
    writeSession(home(".claude-personal"), { calls: 2, agentCalls: 3 });
    const m = await loadAccountMod();
    assert.deepEqual(m.collect(), { total: 2, fresh: 2 });
    assert.deepEqual(
      m
        .loadLedger()
        .map((r) => `${r.run} ${r.calls} ${r.configDir}`)
        .sort(),
      ["a1 3 .claude-personal", "main 2 .claude-personal"],
    );
  });

  // One transcript in `.claude`, and a ledger row for the same key edited to the given calls and folder.
  const against = async (ledgerCalls: number, ledgerDir: string | undefined, scanCalls: number) => {
    writeSession(home(".claude"), { calls: scanCalls });
    const m = await loadAccountMod();
    m.collect();
    const [row] = m.loadLedger();
    writeLedger([{ ...row, calls: ledgerCalls, configDir: ledgerDir }]);
    m.collect();
    return m.loadLedger().map((r) => [r.calls, r.configDir]);
  };

  test("an old ledger row is replaced by the transcript, even with more calls", async () => {
    assert.deepEqual(await against(999, undefined, 2), [[2, ".claude"]]);
  });
  test("a stale row of a folder that still has the key is replaced", async () => {
    assert.deepEqual(await against(999, ".claude", 2), [[2, ".claude"]]);
  });
  test("a row whose folder lost the key stays when it has more calls", async () => {
    assert.deepEqual(await against(5, ".claude-personal", 2), [[5, ".claude-personal"]]);
  });
  test("a row whose folder lost the key is replaced by a copy with more calls", async () => {
    assert.deepEqual(await against(5, ".claude-personal", 7), [[7, ".claude"]]);
  });
  test("a row whose folder lost the key stays on a tie", async () => {
    assert.deepEqual(await against(2, ".claude-personal", 2), [[2, ".claude-personal"]]);
  });

  test("the ledger row's own folder still has the key: the scan winner replaces it", async () => {
    writeSession(home(".claude"), { calls: 3 });
    writeSession(home(".claude-personal"), { calls: 2 });
    const m = await loadAccountMod();
    m.collect();
    const [row] = m.loadLedger();
    writeLedger([{ ...row, calls: 999, configDir: ".claude-personal" }]);
    m.collect();
    assert.deepEqual(
      m.loadLedger().map((r) => [r.calls, r.configDir]),
      [[3, ".claude"]],
    );
  });

  test("cleaning up the winning copy does not move the row to the other account", async () => {
    writeSession(home(".claude"), { calls: 1 });
    const file = writeSession(home(".claude-personal"), { calls: 4 });
    const m = await loadAccountMod();
    m.collect();
    fs.rmSync(file);
    m.collect();
    assert.deepEqual(
      m.loadLedger().map((r) => [r.calls, r.configDir]),
      [[4, ".claude-personal"]],
    );
  });
});

describe("AC11 local models cost nothing", () => {
  const usage = { calls: 2, input: 10, output: 20, cacheRead: 30, cacheWrite: 40 };
  const mixed = (): void => {
    writeSession(home(".claude"), { ...usage, session: "c1" });
    writeSession(home(".claude-local"), { ...usage, session: "l1", model: LOCAL_MODEL });
  };

  test("a model id without claude is local", async () => {
    const m = await loadAccountMod();
    assert.deepEqual(
      [LOCAL_MODEL, "some-other-model", CLAUDE_MODEL, "vendor.claude-x"].map((id) => m.isLocalModel(id)),
      [true, true, false, false],
    );
  });

  test("a local row keeps every figure and weighted is 0", () => {
    mixed();
    const [g] = report("--account", "local", "--by", "model");
    assert.deepEqual(
      [g.calls, g.input, g.output, g.cacheRead, g.cacheWrite, g.total, g.weighted, g.activeMin],
      [2, 20, 40, 60, 80, 200, 0, 0.2],
    );
  });

  test("in a mixed group weighted counts only the Claude rows", () => {
    mixed();
    const [g] = report("--by", "project");
    assert.deepEqual([g.calls, g.input, g.output, g.total], [4, 40, 80, 400]);
    assert.equal(g.weighted, 2 * (10 + 40 * 1.25 + 30 * 0.1 + 20 * 5));
  });

  test("groups with equal weighted are sorted by total, descending", () => {
    writeSession(home(".claude-local"), { project: "small", session: "a", model: LOCAL_MODEL, day: "2027-04-01" });
    writeSession(home(".claude-local"), {
      project: "large",
      session: "b",
      model: LOCAL_MODEL,
      input: 100,
      day: "2027-04-02",
    });
    assert.deepEqual(
      report("--by", "project").map((g) => g.group.project),
      ["large", "small"],
    );
  });

  test("the table ends with the note when a shown row is a local model", () => {
    mixed();
    for (const by of ["project", "role", "account"]) {
      const out = lines(cli(["report", "--by", by]).out);
      assert.equal(out.at(-1), NOTE, `--by ${by}`);
    }
  });

  test("no note without a shown local row, and none with --json", () => {
    mixed();
    for (const args of [
      ["--account", "company"],
      ["--model", "opus"],
      ["--project", "nothing"],
    ]) {
      const r = cli(["report", ...args]);
      assert.equal(r.status, 0, r.err);
      assert.ok(!r.out.includes(NOTE), args.join(" "));
    }
    const json = cli(["report", "--json"]);
    assert.ok(!`${json.out}${json.err}`.includes(NOTE));
    assert.ok(Array.isArray(JSON.parse(json.out)));
  });
});

describe("AC12 usage text and document list the account key", () => {
  test("the usage text shows the --account filter and the account group key", () => {
    const out = cli([]).out;
    assert.match(out, /--account\b/);
    assert.match(out, /--by:.*\baccount\b/);
    assert.match(out, /gitignored/, "the whole header comment is printed");
    assert.doesNotMatch(out, /^import /m);
  });

  test("docs/ai-statistics.md names the filter, the mapping file, unknown and local models", () => {
    const doc = fs.readFileSync(path.join(REPO, "docs", "ai-statistics.md"), "utf8");
    for (const text of [/--account\b/, /config\/local\/accounts\.json/, /\bunknown\b/, /local model/i, /\bcompany\b/])
      assert.match(doc, text);
  });
});

describe("AC13 large transcript set", () => {
  test("5000 sessions in three folders: report --by account within 60 s", { timeout: 240_000 }, () => {
    const folders = [".claude", ".claude-personal", ".claude-local"];
    for (let i = 0; i < 5000; i++)
      writeSession(home(folders[i % 3]), { project: `p${i % 30}`, session: `s${i}`, calls: 2 });
    const t0 = performance.now();
    const r = cli(["report", "--json", "--by", "account"]);
    const ms = performance.now() - t0;
    assert.equal(r.status, 0, r.err);
    assert.ok(ms < 60_000, `report took ${ms} ms`);
    const groups = JSON.parse(r.out) as Group[];
    assert.deepEqual(Object.fromEntries(groups.map((g) => [g.group.account, g.runs])), {
      company: 1667,
      personal: 1667,
      local: 1666,
    });
  });
});

describe("AC14 no folder paths in output or ledger", () => {
  test("reports print labels only, never folder names or paths", () => {
    threeAccounts();
    for (const args of [
      ["--by", "account"],
      ["--by", "configDir"],
      ["--by", "configDir", "--json"],
      ["--by", "account,project", "--json"],
    ]) {
      const r = cli(["report", ...args]);
      assert.equal(r.status, 0, r.err);
      assert.ok(!r.out.includes(".claude"), `${args.join(" ")}: ${r.out}`);
      assert.ok(!r.out.includes(path.basename(t.root)), args.join(" "));
    }
  });

  test("the ledger stores folder names, never paths", () => {
    threeAccounts();
    cli(["collect"]);
    assert.deepEqual([...new Set(readLedger().map((r) => r.configDir))].sort(), [
      ".claude",
      ".claude-local",
      ".claude-personal",
    ]);
  });
});
