// AC13: tools/night-guard/night-guard.ts. Run: node --test tests/tools/night-guard.test.ts
// Only a temp copy is imported (the module runs main() on import); dates use the local-time
// constructor, so results do not depend on the time zone.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import { pathToFileURL } from "node:url";
import { isolatedEnv, makeTempRoot, type TempRoot } from "./helpers/temp-root.ts";

interface Mod {
  check(now: Date, s: Settings): { stage: string; message: string };
  isWorkday(d: Date, s: Settings): boolean;
  publicHolidays(year: number, country: string): Set<string>;
  loadSettings(): Settings;
}
type Settings = Record<string, unknown> & {
  shutdown: string;
  plan: string;
  wrapUp: string;
  stop: string;
  country: string;
  extraHolidays: string[];
  extraWorkdays: string[];
};

let t: TempRoot;
let m: Mod;
let defaults: Settings;

before(async () => {
  t = makeTempRoot("night-guard");
  const log = console.log;
  console.log = () => {}; // the import runs main() once and prints a status line
  try {
    m = (await import(pathToFileURL(t.script).href)) as Mod;
  } finally {
    console.log = log;
  }
  defaults = m.loadSettings();
});
after(() => t.cleanup());

const configFile = (): string => path.join(t.root, "config", "local", "night-guard.json");
const writeConfig = (text: string): void => {
  fs.mkdirSync(path.dirname(configFile()), { recursive: true });
  fs.writeFileSync(configFile(), text);
};
afterEach(() => fs.rmSync(path.join(t.root, "config"), { recursive: true, force: true }));

// y, month (1-12), day, hour, minute -> local time
const at = (y: number, mo: number, d: number, h = 0, mi = 0): Date => new Date(y, mo - 1, d, h, mi);
const stageAt = (d: Date, s: Settings = defaults): string => m.check(d, s).stage;
const iso = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

describe("stages on a night before a work day (Mon 2027-03-08)", () => {
  test("defaults", () => {
    assert.deepEqual(
      [defaults.plan, defaults.wrapUp, defaults.stop, defaults.shutdown, defaults.country],
      ["22:00", "23:15", "23:40", "23:55", "HU"],
    );
  });
  test("before 22:00 there is no message", () => {
    assert.deepEqual(m.check(at(2027, 3, 8, 21, 59), defaults), { stage: "none", message: "" });
    assert.equal(stageAt(at(2027, 3, 8, 9, 0)), "none");
  });
  test("22:00 plans: message names the guard, tomorrow, shutdown and wrap-up time", () => {
    const r = m.check(at(2027, 3, 8, 22, 0), defaults);
    assert.equal(r.stage, "plan");
    for (const part of ["Night guard 22:00", "Tomorrow (2027-03-09)", "23:55", "before 23:15", "115 min to shutdown"])
      assert.ok(r.message.includes(part), `missing "${part}" in: ${r.message}`);
  });
  test("22:59 still plans, 23:14 still plans", () => {
    assert.equal(stageAt(at(2027, 3, 8, 22, 59)), "plan");
    assert.equal(stageAt(at(2027, 3, 8, 23, 14)), "plan");
  });
  test("23:15 wraps up", () => {
    const r = m.check(at(2027, 3, 8, 23, 15), defaults);
    assert.equal(r.stage, "wrapUp");
    assert.ok(r.message.includes("Wrap up") && r.message.includes("23:40") && r.message.includes("40 min to shutdown"));
  });
  test("23:40 stops", () => {
    const r = m.check(at(2027, 3, 8, 23, 40), defaults);
    assert.equal(r.stage, "stop");
    assert.ok(r.message.includes("Stop now") && r.message.includes("15 min to shutdown"));
  });
  test("23:59 is still stop", () => {
    assert.equal(stageAt(at(2027, 3, 8, 23, 59)), "stop");
  });
  test("after midnight (Tue 2027-03-09 00:30) is late and 'Today' is the work day", () => {
    const r = m.check(at(2027, 3, 9, 0, 30), defaults);
    assert.equal(r.stage, "late");
    assert.ok(r.message.includes("Night guard 00:30") && r.message.includes("Today (2027-03-09)"));
    assert.ok(r.message.includes("go to sleep"));
  });
  test("00:00 and 04:59 are late, 05:00 is a normal morning", () => {
    assert.equal(stageAt(at(2027, 3, 9, 0, 0)), "late");
    assert.equal(stageAt(at(2027, 3, 9, 4, 59)), "late");
    assert.equal(stageAt(at(2027, 3, 9, 5, 0)), "none");
  });
  test("after midnight before a day off is silent (Sat 2027-03-06 00:30)", () => {
    assert.equal(stageAt(at(2027, 3, 6, 0, 30)), "none");
  });
  test("Sunday night after midnight (Mon 2027-03-08 00:30) is late", () => {
    assert.equal(stageAt(at(2027, 3, 8, 0, 30)), "late");
  });
});

describe("weekdays and weekends", () => {
  test("Mon..Thu 22:30 plan", () => {
    for (const d of [8, 9, 10, 11]) assert.equal(stageAt(at(2027, 3, d, 22, 30)), "plan", `2027-03-${d}`);
  });
  test("Friday 22:30 is silent", () => assert.equal(stageAt(at(2027, 3, 5, 22, 30)), "none"));
  test("Saturday 22:30 is silent", () => assert.equal(stageAt(at(2027, 3, 6, 22, 30)), "none"));
  test("Sunday 22:30 plans", () => assert.equal(stageAt(at(2027, 3, 7, 22, 30)), "plan"));
  test("isWorkday for a normal week", () => {
    const flags = [8, 9, 10, 11, 12, 13, 14].map((d) => m.isWorkday(at(2027, 3, d), defaults));
    // Mon..Fri work (Fri 12th), Sat/Sun off, so 5 true then 2 false; 14th is Sunday
    assert.deepEqual(flags, [true, true, true, true, true, false, false]);
  });
});

describe("Hungarian public holidays", () => {
  test("publicHolidays(2027) has the fixed days and the Easter-based ones", () => {
    const h = m.publicHolidays(2027, "HU");
    for (const d of ["01-01", "03-15", "05-01", "08-20", "10-23", "11-01", "12-24", "12-25", "12-26"])
      assert.ok(h.has(`2027-${d}`), d);
    assert.ok(h.has("2027-03-26"), "Good Friday");
    assert.ok(h.has("2027-03-29"), "Easter Monday");
    assert.ok(h.has("2027-05-17"), "Whit Monday");
    assert.equal(h.size, 12);
  });
  test("Easter-based days in other years", () => {
    const cases: [number, string[]][] = [
      [2025, ["2025-04-18", "2025-04-21", "2025-06-09"]],
      [2026, ["2026-04-03", "2026-04-06", "2026-05-25"]],
      [2028, ["2028-04-14", "2028-04-17", "2028-06-05"]],
    ];
    for (const [y, days] of cases) {
      const h = m.publicHolidays(y, "HU");
      for (const d of days) assert.ok(h.has(d), `${y}: ${d}`);
    }
  });
  test("an unknown country has no public holidays", () => {
    assert.equal(m.publicHolidays(2027, "XX").size, 0);
  });
  test("isWorkday is false on weekday holidays and true on ordinary days around them", () => {
    for (const [y, mo, d] of [
      [2027, 1, 1],
      [2027, 3, 15],
      [2027, 3, 26],
      [2027, 3, 29],
      [2027, 5, 17],
      [2027, 8, 20],
      [2027, 11, 1],
      [2027, 12, 24],
      [2026, 12, 24],
      [2026, 12, 25],
      [2026, 4, 3],
      [2026, 4, 6],
      [2026, 5, 25],
    ])
      assert.equal(m.isWorkday(at(y, mo, d), defaults), false, `${y}-${mo}-${d}`);
    for (const [y, mo, d] of [
      [2027, 3, 25],
      [2027, 3, 30],
      [2027, 5, 18],
      [2027, 12, 27],
    ])
      assert.equal(m.isWorkday(at(y, mo, d), defaults), true, `${y}-${mo}-${d}`);
  });
  test("Thu 2026-12-31 22:30: next day 2027-01-01 is a holiday, silent", () => {
    assert.equal(stageAt(at(2026, 12, 31, 22, 30)), "none");
  });
  test("Sun 2027-03-14 22:30: Monday 03-15 is a holiday, silent", () => {
    assert.equal(stageAt(at(2027, 3, 14, 22, 30)), "none");
  });
  test("Sun 2027-03-28 22:30: Easter Monday, silent", () => {
    assert.equal(stageAt(at(2027, 3, 28, 22, 30)), "none");
  });
  test("Thu 2027-08-19 22:30: next day 08-20 is a holiday, silent", () => {
    assert.equal(stageAt(at(2027, 8, 19, 22, 30)), "none");
  });
  test("Dec 23 to 25 2027 are silent, Sun 2027-12-26 plans (Mon 27th is a work day)", () => {
    for (const d of [23, 24, 25]) assert.equal(stageAt(at(2027, 12, d, 22, 30)), "none", `12-${d}`);
    assert.equal(stageAt(at(2027, 12, 26, 22, 30)), "plan");
  });
  test("Thursday before Good Friday and Whit Sunday night are silent", () => {
    assert.equal(stageAt(at(2027, 3, 25, 22, 30)), "none"); // Good Friday 03-26
    assert.equal(stageAt(at(2027, 5, 16, 22, 30)), "none"); // Whit Monday 05-17
  });
  test("after midnight on a holiday is silent (Mon 2027-03-15 00:30)", () => {
    assert.equal(stageAt(at(2027, 3, 15, 0, 30)), "none");
  });
  test("country other than HU: Sunday before the Hungarian holiday plans", () => {
    assert.equal(stageAt(at(2027, 3, 14, 22, 30), { ...defaults, country: "XX" }), "plan");
  });
});

describe("settings file", () => {
  test("missing file gives the defaults", () => {
    assert.deepEqual(m.loadSettings(), defaults);
  });
  test("invalid JSON gives the defaults without crashing", () => {
    writeConfig("{ not json");
    assert.deepEqual(m.loadSettings(), defaults);
    assert.equal(stageAt(at(2027, 3, 8, 22, 30), m.loadSettings()), "plan");
  });
  test("an invalid HH:MM value falls back to its default, valid ones are kept", () => {
    writeConfig(JSON.stringify({ shutdown: "soon", plan: "25:00", wrapUp: "23:5", stop: "23:30" }));
    const s = m.loadSettings();
    assert.equal(s.shutdown, defaults.shutdown);
    assert.equal(s.plan, defaults.plan);
    assert.equal(s.wrapUp, defaults.wrapUp);
    assert.equal(s.stop, "23:30");
    assert.doesNotMatch(m.check(at(2027, 3, 8, 23, 50), s).message, /NaN/);
  });
  test("an empty file gives the defaults", () => {
    writeConfig("");
    assert.deepEqual(m.loadSettings(), defaults);
  });
  test("extraWorkdays: Saturday 2027-01-09 is a work day, Friday night plans", () => {
    writeConfig(JSON.stringify({ extraWorkdays: ["2027-01-09"] }));
    const r = m.check(at(2027, 1, 8, 22, 30), m.loadSettings());
    assert.equal(r.stage, "plan");
    assert.ok(r.message.includes("Tomorrow (2027-01-09)"));
    assert.equal(m.isWorkday(at(2027, 1, 9), m.loadSettings()), true);
    // without the config it is silent again (read on every call)
    fs.rmSync(configFile());
    assert.equal(stageAt(at(2027, 1, 8, 22, 30), m.loadSettings()), "none");
  });
  test("extraHolidays: bridge day Tue 2027-03-09 makes Monday night silent", () => {
    writeConfig(JSON.stringify({ extraHolidays: ["2027-03-09"] }));
    assert.equal(stageAt(at(2027, 3, 8, 22, 30), m.loadSettings()), "none");
    assert.equal(m.isWorkday(at(2027, 3, 9), m.loadSettings()), false);
  });
  test("extraWorkdays wins over a public holiday", () => {
    writeConfig(JSON.stringify({ extraWorkdays: ["2027-03-15"] }));
    assert.equal(stageAt(at(2027, 3, 14, 22, 30), m.loadSettings()), "plan");
  });
  test("custom times are respected", () => {
    writeConfig(JSON.stringify({ plan: "21:00", wrapUp: "22:00", stop: "22:30", shutdown: "23:00" }));
    const s = m.loadSettings();
    const r = m.check(at(2027, 3, 8, 21, 0), s);
    assert.equal(r.stage, "plan");
    assert.ok(r.message.includes("120 min to shutdown") && r.message.includes("before 22:00"));
    assert.equal(stageAt(at(2027, 3, 8, 22, 0), s), "wrapUp");
    assert.equal(stageAt(at(2027, 3, 8, 22, 30), s), "stop");
    assert.equal(stageAt(at(2027, 3, 8, 20, 59), s), "none");
  });
  test("a wrong type (extraHolidays: null) does not crash check", () => {
    writeConfig('{"extraHolidays": null}');
    assert.doesNotThrow(() => m.check(at(2027, 3, 8, 22, 30), m.loadSettings()));
    assert.equal(stageAt(at(2027, 3, 8, 22, 30), m.loadSettings()), "plan");
  });
  test("a wrong type (extraWorkdays: 5) does not crash check", () => {
    writeConfig('{"extraWorkdays": 5}');
    assert.doesNotThrow(() => m.check(at(2027, 3, 8, 22, 30), m.loadSettings()));
  });
  test("a JSON array or null as the whole file gives the defaults", () => {
    writeConfig("null");
    assert.equal(stageAt(at(2027, 3, 8, 22, 30), m.loadSettings()), "plan");
    writeConfig("[1,2]");
    assert.equal(stageAt(at(2027, 3, 8, 22, 30), m.loadSettings()), "plan");
  });
});

describe("hook output and stage-change throttling (CLI of a temp copy)", () => {
  let c: TempRoot;
  beforeEach(() => {
    c = makeTempRoot("night-guard");
  });
  afterEach(() => c.cleanup());

  const run = (event: string, now: string): string =>
    execFileSync(process.execPath, [c.script, event], {
      env: isolatedEnv(c.home, { NIGHT_GUARD_NOW: now }),
      cwd: c.root,
      encoding: "utf8",
    });
  const stateFile = (): string => path.join(c.root, ".claude", "state", "night-guard.json");

  test("status prints the message, or 'no reminder now'", () => {
    assert.ok(run("status", "2027-03-08T22:30").startsWith("Night guard 22:30"));
    assert.equal(run("status", "2027-03-08T12:00").trim(), "Night guard: no reminder now.");
    assert.equal(run("status", "2027-03-05T22:30").trim(), "Night guard: no reminder now.");
  });
  test("SessionStart prints the hook JSON with the message", () => {
    const out = JSON.parse(run("SessionStart", "2027-03-08T22:30")) as {
      systemMessage: string;
      hookSpecificOutput: { hookEventName: string; additionalContext: string };
    };
    assert.ok(out.systemMessage.startsWith("Night guard 22:30"));
    assert.equal(out.hookSpecificOutput.hookEventName, "SessionStart");
    assert.equal(out.hookSpecificOutput.additionalContext, out.systemMessage);
  });
  test("no output and no state file when there is nothing to say", () => {
    assert.equal(run("UserPromptSubmit", "2027-03-08T21:00"), "");
    assert.equal(run("PostToolUse", "2027-03-05T22:30"), "");
    assert.equal(fs.existsSync(stateFile()), false);
  });
  test("PostToolUse speaks once per stage and day", () => {
    assert.ok(run("PostToolUse", "2027-03-08T22:10").includes("Night guard 22:10"));
    assert.deepEqual(JSON.parse(fs.readFileSync(stateFile(), "utf8")), { key: "2027-03-08|plan" });
    assert.equal(run("PostToolUse", "2027-03-08T22:40"), "", "same stage again stays silent");
    assert.ok(run("PostToolUse", "2027-03-08T23:16").includes("Wrap up"), "stage change speaks");
    assert.equal(run("PostToolUse", "2027-03-08T23:20"), "");
    assert.ok(run("PostToolUse", "2027-03-08T23:41").includes("Stop now"));
    assert.ok(run("PostToolUse", "2027-03-09T00:30").includes("past the owner's bedtime"));
    assert.equal(run("PostToolUse", "2027-03-09T00:40"), "");
  });
  test("PostToolUse speaks again on the next evening in the same stage", () => {
    assert.notEqual(run("PostToolUse", "2027-03-08T22:10"), "");
    assert.notEqual(run("PostToolUse", "2027-03-09T22:10"), "");
  });
  test("UserPromptSubmit always speaks and records the stage, so PostToolUse stays quiet after it", () => {
    assert.notEqual(run("UserPromptSubmit", "2027-03-08T22:10"), "");
    assert.notEqual(run("UserPromptSubmit", "2027-03-08T22:11"), "");
    assert.equal(run("PostToolUse", "2027-03-08T22:12"), "");
  });
  test("a corrupt state file does not break the hook", () => {
    fs.mkdirSync(path.dirname(stateFile()), { recursive: true });
    fs.writeFileSync(stateFile(), "not json");
    assert.notEqual(run("PostToolUse", "2027-03-08T22:10"), "");
  });
  test("the CLI honours extraWorkdays from the temp config", () => {
    fs.mkdirSync(path.join(c.root, "config", "local"), { recursive: true });
    fs.writeFileSync(path.join(c.root, "config", "local", "night-guard.json"), '{"extraWorkdays":["2027-01-09"]}');
    assert.ok(run("status", "2027-01-08T22:30").includes("Tomorrow (2027-01-09)"));
  });
  test("iso helper sanity (local dates)", () => {
    assert.equal(iso(at(2027, 3, 8)), "2027-03-08");
  });
});
