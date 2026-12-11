// AI usage statistics collector.
//
// Reads Claude Code transcripts (every config dir found), turns them into usage rows and merges
// them into a local ledger, so the numbers survive transcript clean-up. One row per
// project, session, run (orchestrator or agent), model, effort, UTC day and git branch.
//
//   node tools/ai-stats/collect.ts collect [--quiet]       update the ledger
//   node tools/ai-stats/collect.ts report [filters] [--by k1,k2] [--json]
//     filters: --project P --role R --task T --model M --effort E --since YYYY-MM-DD --until YYYY-MM-DD
//     --by:    any of project, role, kind, task, model, effort, day, session (default: role,model,effort)
//
// The ledger (data/ai-usage.json) holds local paths and task descriptions: it is gitignored.

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface UsageRow {
  key: string;
  project: string;
  session: string;
  run: string; // "main" for the orchestrator, else the agent id
  role: string; // "orchestrator" or the agent type
  kind: "orchestrator" | "team" | "throwaway";
  description: string;
  task: string; // issue number, "" when unknown
  branch: string;
  model: string;
  effort: string;
  overridden: boolean; // launched with a model or effort other than the agent's defaults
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

const IDLE_GAP_MS = 5 * 60 * 1000; // a pause longer than this is not counted as active time
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const LEDGER = join(ROOT, "data", "ai-usage.json");

export function configDirs(): string[] {
  const dirs = new Set<string>();
  if (process.env.CLAUDE_CONFIG_DIR) dirs.add(resolve(process.env.CLAUDE_CONFIG_DIR));
  for (const name of readdirSync(homedir())) {
    if (name === ".claude" || name.startsWith(".claude-")) {
      const projects = join(homedir(), name, "projects");
      if (existsSync(projects) && statSync(projects).isDirectory()) dirs.add(join(homedir(), name));
    }
  }
  return [...dirs];
}

interface Entry {
  type?: string;
  timestamp?: string;
  cwd?: string;
  gitBranch?: string;
  effort?: string;
  message?: { id?: string; model?: string; usage?: Record<string, number> };
}

function readJsonl(file: string): Entry[] {
  const out: Entry[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as Entry);
    } catch {
      // a half-written last line of a live session is skipped
    }
  }
  return out;
}

const THROWAWAY = new Set(["general-purpose", "fork", "Explore", "Plan", "claude", "web-fetch"]);

function taskOf(description: string, branch: string): string {
  const b = /^(\d+)-/.exec(branch);
  if (b) return b[1];
  const d = /#(\d+)/.exec(description);
  return d ? d[1] : "";
}

interface RunInfo {
  project: string;
  session: string;
  run: string;
  role: string;
  kind: UsageRow["kind"];
  description: string;
  overridden: boolean;
}

function addRun(rows: Map<string, UsageRow>, entries: Entry[], info: RunInfo): void {
  // Pass 1: active time per day and the branch; pass 2: one usage per response. A response is
  // split over several transcript lines that repeat its usage; the per-field maximum is kept.
  const responses = new Map<string, Entry>();
  const activeByDay = new Map<string, number>();
  let prevTs = 0;
  let branch = "";
  entries.forEach((e, i) => {
    if (e.gitBranch) branch = e.gitBranch;
    const ts = e.timestamp ? Date.parse(e.timestamp) : NaN;
    if (!Number.isNaN(ts)) {
      const gap = prevTs === 0 ? 0 : ts - prevTs;
      if (gap > 0 && gap <= IDLE_GAP_MS) {
        const slot = `${(e.timestamp ?? "").slice(0, 10)}|${branch}`;
        activeByDay.set(slot, (activeByDay.get(slot) ?? 0) + gap);
      }
      prevTs = ts;
    }
    const m = e.message;
    if (e.type === "assistant" && m?.usage && m.model && m.model !== "<synthetic>") {
      const id = m.id ?? `line-${i}`;
      const prev = responses.get(id);
      const usage = { ...m.usage };
      if (prev) {
        // per-field maximum: the lines of one response repeat its usage, sometimes partially
        for (const [k, v] of Object.entries(prev.message!.usage!)) {
          if (typeof v === "number" && v > (usage[k] ?? 0)) usage[k] = v;
        }
      }
      // the earliest line gives the response its timestamp (and so its day)
      const timestamp =
        prev?.timestamp && (!e.timestamp || prev.timestamp <= e.timestamp) ? prev.timestamp : e.timestamp;
      responses.set(id, { ...e, timestamp, gitBranch: prev?.gitBranch ?? branch, message: { ...m, usage } });
    }
  });
  const slotOwner = new Set<string>(); // the first row of a day and branch gets its active time
  for (const e of responses.values()) {
    const m = e.message!;
    const usage = m.usage!;
    const effort = e.effort ?? "";
    const day = (e.timestamp ?? "").slice(0, 10);
    const branch = e.gitBranch ?? ""; // the orchestrator moves between tasks: split by branch
    const key = [info.project, info.session, info.run, m.model, effort, day, branch].join("|");
    let r = rows.get(key);
    if (!r) {
      r = {
        key,
        ...info,
        task: taskOf(info.description, branch),
        branch,
        model: m.model!,
        effort,
        day,
        calls: 0,
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        activeMs: 0,
        firstTs: e.timestamp ?? "",
        lastTs: e.timestamp ?? "",
      };
      rows.set(key, r);
      const slot = `${day}|${branch}`;
      if (!slotOwner.has(slot)) {
        slotOwner.add(slot);
        r.activeMs = activeByDay.get(slot) ?? 0;
      }
    }
    r.calls += 1;
    r.input += usage.input_tokens ?? 0;
    r.output += usage.output_tokens ?? 0;
    r.cacheRead += usage.cache_read_input_tokens ?? 0;
    r.cacheWrite += usage.cache_creation_input_tokens ?? 0;
    if (e.timestamp && e.timestamp > r.lastTs) r.lastTs = e.timestamp;
  }
}

export function scan(): Map<string, UsageRow> {
  const rows = new Map<string, UsageRow>();
  for (const cfg of configDirs()) {
    const projectsDir = join(cfg, "projects");
    if (!existsSync(projectsDir)) continue;
    for (const projDir of readdirSync(projectsDir)) {
      const full = join(projectsDir, projDir);
      if (!statSync(full).isDirectory()) continue;
      for (const file of readdirSync(full)) {
        if (!file.endsWith(".jsonl")) continue;
        const session = file.slice(0, -6);
        const main = readJsonl(join(full, file));
        const cwd = main.find((e) => e.cwd)?.cwd ?? projDir;
        const project = basename(cwd.replace(/\\/g, "/"));
        addRun(rows, main, {
          project,
          session,
          run: "main",
          role: "orchestrator",
          kind: "orchestrator",
          description: "",
          overridden: false,
        });
        const subDir = join(full, session, "subagents");
        if (!existsSync(subDir)) continue;
        for (const sub of readdirSync(subDir)) {
          if (!sub.endsWith(".jsonl")) continue;
          const run = sub.slice(0, -6).replace(/^agent-/, "");
          let meta: Record<string, unknown> = {};
          const metaFile = join(subDir, sub.slice(0, -6) + ".meta.json");
          if (existsSync(metaFile)) {
            try {
              meta = JSON.parse(readFileSync(metaFile, "utf8")) as Record<string, unknown>;
            } catch {
              meta = {};
            }
          }
          const role = typeof meta.agentType === "string" ? meta.agentType : "general-purpose";
          const throwaway = meta.isBuiltIn === true || THROWAWAY.has(role);
          addRun(rows, readJsonl(join(subDir, sub)), {
            project,
            session,
            run,
            role,
            kind: throwaway ? "throwaway" : "team",
            description: typeof meta.description === "string" ? meta.description : "",
            overridden: meta.launchedWithDefaults === false,
          });
        }
      }
    }
  }
  return rows;
}

export function loadLedger(): UsageRow[] {
  if (!existsSync(LEDGER)) return [];
  return JSON.parse(readFileSync(LEDGER, "utf8")) as UsageRow[];
}

export function collect(): { total: number; fresh: number } {
  const merged = new Map(loadLedger().map((r) => [r.key, r]));
  const fresh = scan();
  for (const [k, r] of fresh) merged.set(k, r); // fresh data wins; rows of deleted transcripts stay
  mkdirSync(dirname(LEDGER), { recursive: true });
  const all = [...merged.values()].sort((a, b) => a.firstTs.localeCompare(b.firstTs));
  writeFileSync(LEDGER, JSON.stringify(all, null, 1) + "\n", "utf8");
  return { total: all.length, fresh: fresh.size };
}

type Filters = Partial<Record<"project" | "role" | "task" | "model" | "effort" | "since" | "until", string>>;

export function filter(rows: UsageRow[], f: Filters): UsageRow[] {
  return rows.filter(
    (r) =>
      (!f.project || r.project === f.project) &&
      (!f.role || r.role === f.role || r.kind === f.role) &&
      (!f.task || r.task === f.task.replace("#", "")) &&
      (!f.model || r.model.includes(f.model)) &&
      (!f.effort || r.effort === f.effort) &&
      (!f.since || r.day >= f.since) &&
      (!f.until || r.day <= f.until),
  );
}

// Weighted tokens: every token type expressed in input-token cost units (Anthropic list-price
// ratios, the same for all three models). Model price differences are not included.
export const W = { cacheWrite: 1.25, cacheRead: 0.1, output: 5 };

export interface Group {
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

export function groupBy(rows: UsageRow[], keys: (keyof UsageRow)[]): Group[] {
  const map = new Map<string, Group & { runSet: Set<string> }>();
  for (const r of rows) {
    const group = Object.fromEntries(keys.map((k) => [k, String(r[k] || "-")]));
    const id = JSON.stringify(group);
    let g = map.get(id);
    if (!g) {
      g = {
        group,
        runs: 0,
        calls: 0,
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        total: 0,
        weighted: 0,
        activeMin: 0,
        runSet: new Set(),
      };
      map.set(id, g);
    }
    g.runSet.add(`${r.project}|${r.session}|${r.run}`);
    g.calls += r.calls;
    g.input += r.input;
    g.output += r.output;
    g.cacheRead += r.cacheRead;
    g.cacheWrite += r.cacheWrite;
    g.total += r.input + r.output + r.cacheRead + r.cacheWrite;
    g.weighted += Math.round(r.input + r.cacheWrite * W.cacheWrite + r.cacheRead * W.cacheRead + r.output * W.output);
    g.activeMin += r.activeMs / 60000;
  }
  return [...map.values()]
    .map(({ runSet, ...g }) => ({ ...g, runs: runSet.size, activeMin: Math.round(g.activeMin * 10) / 10 }))
    .sort((a, b) => b.weighted - a.weighted);
}

function printTable(groups: Group[], keys: string[]): void {
  const fmt = (n: number): string => n.toLocaleString("en-US");
  const head = [
    ...keys,
    "runs",
    "calls",
    "input",
    "output",
    "cache read",
    "cache write",
    "total",
    "weighted",
    "active min",
  ];
  const body = groups.map((g) => [
    ...keys.map((k) => g.group[k]),
    fmt(g.runs),
    fmt(g.calls),
    fmt(g.input),
    fmt(g.output),
    fmt(g.cacheRead),
    fmt(g.cacheWrite),
    fmt(g.total),
    fmt(g.weighted),
    g.activeMin.toFixed(1),
  ]);
  const widths = head.map((h, i) => Math.max(h.length, ...body.map((row) => row[i].length)));
  const line = (cells: string[]): string =>
    cells.map((c, i) => (i < keys.length ? c.padEnd(widths[i]) : c.padStart(widths[i]))).join("  ");
  console.log(line(head));
  for (const row of body) console.log(line(row));
}

function main(argv: string[]): void {
  const [cmd, ...rest] = argv;
  const opt = (name: string): string | undefined => {
    const i = rest.indexOf(`--${name}`);
    return i >= 0 ? rest[i + 1] : undefined;
  };
  if (cmd === "collect") {
    const { total, fresh } = collect();
    if (!rest.includes("--quiet"))
      console.log(`Ledger updated: ${fresh} rows from transcripts, ${total} rows in ${LEDGER}`);
  } else if (cmd === "report") {
    collect();
    const f: Filters = {};
    for (const k of ["project", "role", "task", "model", "effort", "since", "until"] as const) f[k] = opt(k);
    const keys = (opt("by") ?? "role,model,effort").split(",") as (keyof UsageRow)[];
    const groups = groupBy(filter(loadLedger(), f), keys);
    if (rest.includes("--json")) console.log(JSON.stringify(groups, null, 1));
    else printTable(groups, keys);
  } else {
    console.log(
      readFileSync(fileURLToPath(import.meta.url), "utf8")
        .split("\n")
        .slice(0, 12)
        .join("\n"),
    );
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
