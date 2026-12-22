// Night guard: on a night before a work day, reminds the owner and Claude that the PC goes off
// at midnight, so long runs are planned to finish in time.
//
// Hook use (.claude/settings.json): node tools/night-guard/night-guard.ts <SessionStart|UserPromptSubmit|PostToolUse>
// Check by hand:                    node tools/night-guard/night-guard.ts status
// Test a time:                      NIGHT_GUARD_NOW=2026-12-08T23:20 node tools/night-guard/night-guard.ts status
//
// Settings (optional, gitignored): config/local/night-guard.json, for example
//   { "shutdown": "23:55", "plan": "22:00", "wrapUp": "23:15", "stop": "23:40",
//     "country": "HU", "extraHolidays": ["2027-01-02"], "extraWorkdays": ["2027-01-09"] }
// extraWorkdays are Saturdays made work days; extraHolidays are bridge days off.
// All times are on the same evening, before midnight.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

interface Settings {
  shutdown: string;
  plan: string;
  wrapUp: string;
  stop: string;
  country: string;
  extraHolidays: string[];
  extraWorkdays: string[];
}

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const DEFAULTS: Settings = {
  shutdown: "23:55",
  plan: "22:00",
  wrapUp: "23:15",
  stop: "23:40",
  country: "HU",
  extraHolidays: [],
  extraWorkdays: [],
};

export function loadSettings(): Settings {
  const file = join(ROOT, "config", "local", "night-guard.json");
  if (!existsSync(file)) return DEFAULTS;
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    const out: Record<string, unknown> = { ...DEFAULTS };
    for (const key of Object.keys(DEFAULTS) as (keyof Settings)[]) {
      const v = raw?.[key];
      const def = DEFAULTS[key];
      const isClock = key === "shutdown" || key === "plan" || key === "wrapUp" || key === "stop";
      if (isClock) {
        if (typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v)) out[key] = v; // else keep the default
      } else if (
        Array.isArray(def) ? Array.isArray(v) && v.every((x) => typeof x === "string") : typeof v === "string"
      ) {
        out[key] = v;
      }
    }
    return out as unknown as Settings;
  } catch {
    return DEFAULTS;
  }
}

const iso = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

function easter(year: number): Date {
  // Anonymous Gregorian algorithm
  const a = year % 19,
    b = Math.floor(year / 100),
    c = year % 100;
  const d = Math.floor(b / 4),
    e = b % 4,
    f = Math.floor((b + 8) / 25),
    g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30,
    i = Math.floor(c / 4),
    k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7,
    m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31),
    day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(year, month - 1, day);
}

export function publicHolidays(year: number, country: string): Set<string> {
  if (country !== "HU") return new Set();
  const e = easter(year);
  const shift = (days: number): string => iso(new Date(e.getFullYear(), e.getMonth(), e.getDate() + days));
  const fixed = ["01-01", "03-15", "05-01", "08-20", "10-23", "11-01", "12-24", "12-25", "12-26"];
  return new Set([...fixed.map((md) => `${year}-${md}`), shift(-2), shift(1), shift(50)]);
}

export function isWorkday(d: Date, s: Settings): boolean {
  const day = iso(d);
  if (s.extraWorkdays.includes(day)) return true;
  if (s.extraHolidays.includes(day)) return false;
  const dow = d.getDay();
  if (dow === 0 || dow === 6) return false;
  return !publicHolidays(d.getFullYear(), s.country).has(day);
}

const minutesOf = (hhmm: string): number => {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
};

export type Stage = "none" | "plan" | "wrapUp" | "stop" | "late";

export function check(now: Date, s: Settings): { stage: Stage; message: string } {
  const mins = now.getHours() * 60 + now.getMinutes();
  // Before 05:00 counts as the night that started yesterday: "tomorrow" is today.
  const afterMidnight = mins < 5 * 60;
  const nextDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() + (afterMidnight ? 0 : 1));
  if (!isWorkday(nextDay, s)) return { stage: "none", message: "" };
  const left = minutesOf(s.shutdown) - mins;
  const clock = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  const ahead = `${afterMidnight ? "Today" : "Tomorrow"} (${iso(nextDay)}) is a work day; the owner turns the PC off at ${s.shutdown}.`;
  if (afterMidnight) {
    return {
      stage: "late",
      message: `Night guard ${clock}: past the owner's bedtime. ${ahead} Do not start anything new: leave the work in a resumable state (commit or handoff note) and tell the owner to go to sleep.`,
    };
  }
  if (mins >= minutesOf(s.stop)) {
    return {
      stage: "stop",
      message: `Night guard ${clock}: ${left} min to shutdown. ${ahead} Stop now: no new runs; save the state (commit or handoff note) and give the owner a short summary of where to resume.`,
    };
  }
  if (mins >= minutesOf(s.wrapUp)) {
    return {
      stage: "wrapUp",
      message: `Night guard ${clock}: ${left} min to shutdown. ${ahead} Wrap up: finish only what ends well before ${s.stop}; start no long runs; plan the rest for tomorrow.`,
    };
  }
  if (mins >= minutesOf(s.plan)) {
    return {
      stage: "plan",
      message: `Night guard ${clock}: ${left} min to shutdown. ${ahead} Plan accordingly: only start work that finishes before ${s.wrapUp}; split longer runs and leave a resumable state.`,
    };
  }
  return { stage: "none", message: "" };
}

// elapsedMs moves a fixed test time on, for a caller that keeps running (the channel listener).
export function now(elapsedMs = 0): Date {
  const fake = process.env.NIGHT_GUARD_NOW;
  return fake ? new Date(new Date(fake).getTime() + elapsedMs) : new Date();
}

// After a tool call, speak only when the stage changes, so long runs are not flooded.
function stageChanged(stage: Stage, day: string): boolean {
  const file = join(ROOT, ".claude", "state", "night-guard.json");
  let last = "";
  try {
    last = (JSON.parse(readFileSync(file, "utf8")) as { key?: string }).key ?? "";
  } catch {
    last = "";
  }
  const key = `${day}|${stage}`;
  if (key === last) return false;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ key }) + "\n", "utf8");
  return true;
}

function main(event: string | undefined): void {
  const t = now();
  const { stage, message } = check(t, loadSettings());
  if (event === "status" || !event) {
    console.log(message || "Night guard: no reminder now.");
    return;
  }
  if (stage === "none") return;
  if (event === "PostToolUse" && !stageChanged(stage, iso(t))) return;
  if (event !== "PostToolUse") stageChanged(stage, iso(t));
  process.stdout.write(
    JSON.stringify({
      systemMessage: message,
      hookSpecificOutput: { hookEventName: event, additionalContext: message },
    }),
  );
}

// Only as the main module: the channel CLI imports the rule (#140).
if (import.meta.main) {
  try {
    main(process.argv[2]);
  } catch (e) {
    // a reminder hook must never break a session
    process.stderr.write(`night-guard: ${String(e)}\n`);
  }
}
