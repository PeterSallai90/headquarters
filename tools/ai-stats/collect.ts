// AI usage statistics collector.
//
// Reads Claude Code transcripts (every config dir found), turns them into usage rows and merges
// them into a local ledger, so the numbers survive transcript clean-up. One row per
// project, session, run (orchestrator or agent), model, effort, UTC day and git branch.
// A row stores the name of its config folder; the account label is worked out at report time
// (default names, or config/local/accounts.json). Local models have a weighted value of 0.
//
//   node tools/ai-stats/collect.ts collect [--quiet]       update the ledger
//   node tools/ai-stats/collect.ts report [filters] [--by k1,k2] [--json]
//     filters: --project P --role R --task T --model M --effort E --account A --since YYYY-MM-DD --until YYYY-MM-DD
//     --by:    any of project, role, kind, task, model, effort, day, session, account (default: role,model,effort)
//
// The ledger (data/ai-usage.json) holds local paths and task descriptions: it is gitignored.

import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface UsageRow {
  key: string;
  configDir?: string; // config folder name, never a path; missing in rows collected before it existed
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

export type ReportRow = UsageRow & { account?: string }; // account is never stored

const IDLE_GAP_MS = 5 * 60 * 1000; // a pause longer than this is not counted as active time
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const LEDGER = join(ROOT, "data", "ai-usage.json");
const ACCOUNTS = "config/local/accounts.json";

interface ConfigFolder {
  path: string;
  name: string;
}

// The real location of a folder, so that one folder reached in two ways is counted once.
function identityOf(dir: string): { real: string; id: string } {
  let real = dir;
  try {
    real = realpathSync.native(dir);
  } catch {
    // a folder that cannot be resolved is compared by the path as given
  }
  return { real, id: process.platform === "win32" ? real.toLowerCase() : real };
}

function namesIn(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return []; // missing, unreadable or not a folder
  }
}

function hasProjects(dir: string): boolean {
  try {
    readdirSync(join(dir, "projects"));
    return true;
  } catch {
    return false;
  }
}

// Home folders first (sorted by name), then CLAUDE_CONFIG_DIR if it is another folder.
function configFolders(): ConfigFolder[] {
  const found = new Map<string, ConfigFolder>();
  const add = (path: string, homeName?: string): void => {
    if (!hasProjects(path)) return;
    const { real, id } = identityOf(path);
    if (!found.has(id)) found.set(id, { path, name: homeName ?? basename(real) });
  };
  for (const name of namesIn(homedir()).sort()) {
    if (name === ".claude" || name.startsWith(".claude-")) add(join(homedir(), name), name);
  }
  if (process.env.CLAUDE_CONFIG_DIR) add(resolve(process.env.CLAUDE_CONFIG_DIR));
  return [...found.values()];
}

export function configDirs(): string[] {
  return configFolders().map((f) => f.path);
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
      responses.set(id, {
        ...e,
        timestamp,
        gitBranch: prev?.gitBranch ?? branch,
        message: { ...m, usage },
      });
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

function scanFolder(cfg: string): Map<string, UsageRow> {
  const rows = new Map<string, UsageRow>();
  const projectsDir = join(cfg, "projects");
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
  return rows;
}

// One map per config folder name, in name order.
function scanFolders(): Map<string, Map<string, UsageRow>> {
  const folders = new Map<string, Map<string, UsageRow>>();
  for (const { path, name } of configFolders().sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const rows = folders.get(name) ?? new Map<string, UsageRow>(); // two folders may share a name
    for (const [key, row] of scanFolder(path)) {
      const prev = rows.get(key);
      if (!prev || row.calls > prev.calls) rows.set(key, { ...row, configDir: name });
    }
    folders.set(name, rows);
  }
  return folders;
}

// A session copied between folders is counted once: per key, the whole row with the most calls
// wins; then the folder with the most calls in that session; then the first folder name.
function winners(folders: Map<string, Map<string, UsageRow>>): Map<string, UsageRow> {
  const best = new Map<string, { row: UsageRow; sessionCalls: number }>();
  for (const rows of folders.values()) {
    const sessions = new Map<string, number>();
    const sessionOf = (r: UsageRow): string => `${r.project}|${r.session}`;
    for (const r of rows.values()) sessions.set(sessionOf(r), (sessions.get(sessionOf(r)) ?? 0) + r.calls);
    for (const [key, row] of rows) {
      const sessionCalls = sessions.get(sessionOf(row))!;
      const prev = best.get(key);
      if (!prev || row.calls > prev.row.calls || (row.calls === prev.row.calls && sessionCalls > prev.sessionCalls))
        best.set(key, { row, sessionCalls });
    }
  }
  return new Map([...best].map(([key, b]) => [key, b.row]));
}

export function scan(): Map<string, UsageRow> {
  return winners(scanFolders());
}

export function loadLedger(): UsageRow[] {
  if (!existsSync(LEDGER)) return [];
  return JSON.parse(readFileSync(LEDGER, "utf8")) as UsageRow[];
}

export function collect(): { total: number; fresh: number } {
  const merged = new Map(loadLedger().map((r) => [r.key, r]));
  const folders = scanFolders();
  const fresh = winners(folders);
  // Fresh data wins and rows of deleted transcripts stay. If only a copy from another folder is
  // left, it replaces the ledger row only with more calls, so clean-up never changes the account.
  for (const [k, r] of fresh) {
    const old = merged.get(k);
    if (!old?.configDir || folders.get(old.configDir)?.has(k) || r.calls > old.calls) merged.set(k, r);
  }
  mkdirSync(dirname(LEDGER), { recursive: true });
  const all = [...merged.values()].sort((a, b) => a.firstTs.localeCompare(b.firstTs));
  writeFileSync(LEDGER, JSON.stringify(all, null, 1) + "\n", "utf8");
  return { total: all.length, fresh: fresh.size };
}

// Reads the optional folder-name to account-label mapping. A problem gives one warning line
// (returned, not printed) and the default labels for what cannot be read.
export function loadAccounts(): {
  labels: Map<string, string>;
  warning: string;
} {
  const labels = new Map<string, string>();
  const fail = (why: string): { labels: Map<string, string>; warning: string } => ({
    labels,
    warning: `${ACCOUNTS}: ${why}`,
  });
  const isObject = (v: unknown): v is Record<string, unknown> =>
    typeof v === "object" && v !== null && !Array.isArray(v);
  let text: string;
  try {
    text = readFileSync(join(ROOT, ACCOUNTS), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { labels, warning: "" };
    return fail("cannot be read; default account names are used");
  }
  let data: unknown;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    return fail("not valid JSON; default account names are used");
  }
  if (!isObject(data) || !isObject(data.accounts))
    return fail('expected { "accounts": { "<folder>": "<name>" } }; default account names are used');
  let skipped = false;
  for (const [folder, label] of Object.entries(data.accounts)) {
    if (typeof label === "string" && label.trim()) labels.set(folder, label.trim());
    else skipped = true;
  }
  return skipped
    ? fail("an account name is empty or not text; the default is used for that folder")
    : { labels, warning: "" };
}

export function accountOf(configDir: string | undefined, labels: Map<string, string>): string {
  if (!configDir) return "unknown";
  const label = labels.get(configDir);
  if (label) return label;
  if (configDir === ".claude") return "company";
  if (configDir.startsWith(".claude-")) return configDir.slice(".claude-".length);
  return configDir.replace(/^\./, "");
}

export function withAccounts(rows: UsageRow[], labels: Map<string, string>): ReportRow[] {
  return rows.map(({ configDir, ...r }) => ({
    ...r,
    account: accountOf(configDir, labels),
  }));
}

type Filters = Partial<
  Record<"project" | "role" | "task" | "model" | "effort" | "account" | "since" | "until", string>
>;

export function filter(rows: ReportRow[], f: Filters): ReportRow[] {
  return rows.filter(
    (r) =>
      (!f.project || r.project === f.project) &&
      (!f.role || r.role === f.role || r.kind === f.role) &&
      (!f.task || r.task === f.task.replace("#", "")) &&
      (!f.model || r.model.includes(f.model)) &&
      (!f.effort || r.effort === f.effort) &&
      (!f.account || r.account === f.account) &&
      (!f.since || r.day >= f.since) &&
      (!f.until || r.day <= f.until),
  );
}

// A model that is not a Claude model runs locally and has no list price.
export function isLocalModel(model: string): boolean {
  return !model.includes("claude");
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

export function groupBy(rows: ReportRow[], keys: (keyof ReportRow)[]): Group[] {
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
    if (!isLocalModel(r.model))
      g.weighted += Math.round(r.input + r.cacheWrite * W.cacheWrite + r.cacheRead * W.cacheRead + r.output * W.output);
    g.activeMin += r.activeMs / 60000;
  }
  return [...map.values()]
    .map(({ runSet, ...g }) => ({
      ...g,
      runs: runSet.size,
      activeMin: Math.round(g.activeMin * 10) / 10,
    }))
    .sort((a, b) => b.weighted - a.weighted || b.total - a.total);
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
    for (const k of ["project", "role", "task", "model", "effort", "account", "since", "until"] as const) f[k] = opt(k);
    const keys = (opt("by") ?? "role,model,effort").split(",") as (keyof ReportRow)[];
    const { labels, warning } = loadAccounts();
    if (warning) console.error(warning);
    const rows = filter(withAccounts(loadLedger(), labels), f);
    const groups = groupBy(rows, keys);
    if (rest.includes("--json")) console.log(JSON.stringify(groups, null, 1));
    else {
      printTable(groups, keys);
      if (rows.some((r) => isLocalModel(r.model))) console.log("weighted is 0 for local models (no cost)");
    }
  } else {
    // the usage text is the comment block at the top of this file
    const source = readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n");
    console.log(
      source
        .slice(
          0,
          source.findIndex((l) => !l.startsWith("//")),
        )
        .join("\n"),
    );
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
