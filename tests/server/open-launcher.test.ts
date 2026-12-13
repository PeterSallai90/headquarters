// #46 AC6, AC7, AC8: the launcher, its output parser and its fixed arguments. The real PowerShell is started
// only in the Windows-only test, and only for a path that does not exist. Run: node --test tests/server/open-launcher.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import * as mod from "../../src/server/open-launcher.ts";

const fixture = path.resolve(import.meta.dirname, "fixtures", "fake-open.ts");
const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "hq-launch-")));
let n = 0;
const recordFile = () => path.join(dir, `rec-${process.pid}-${n++}.jsonl`);
const records = (f: string) =>
  fs.existsSync(f)
    ? fs
        .readFileSync(f, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as { argv: string[]; stdinPath: string; cwd: string })
    : [];
const make = (mode: string, rec: string, extra: Record<string, unknown> = {}) =>
  mod.createLauncher({ platform: "win32", command: process.execPath, args: [fixture, mode, rec], ...extra } as never);

test("AC6 parseOpenOutput maps the marker line and the exit code", () => {
  const p = (out: string, code: number) => mod.parseOpenOutput(out, code).kind;
  assert.equal(p("HQ-OPEN OK\r\n", 0), "opened");
  assert.equal(p("HQ-OPEN OK\n", 1), "failed");
  assert.equal(p("HQ-OPEN WIN32 1155\n", 1), "no-app");
  assert.equal(p("HQ-OPEN WIN32 2\n", 1), "missing");
  assert.equal(p("HQ-OPEN WIN32 3\n", 1), "missing");
  assert.equal(p("HQ-OPEN WIN32 1223\n", 1), "cancelled");
  assert.equal(p("HQ-OPEN WIN32 5\n", 1), "failed");
  assert.equal(p("HQ-OPEN WIN32 abc\n", 1), "failed");
  assert.equal(p("HQ-OPEN ERROR\n", 1), "failed");
  assert.equal(p("noise\nHQ-OPEN OK\nmore\n", 0), "opened");
  assert.equal(p("HQ-OPEN OK\nHQ-OPEN OK\n", 0), "failed");
  assert.equal(p("HQ-OPEN OK\nHQ-OPEN WIN32 1155\n", 0), "failed");
  assert.equal(p("", 0), "failed");
  assert.equal(p("hello", 0), "failed");
});

test("AC6 the command is the absolute Windows PowerShell and the arguments are one frozen constant without the path", () => {
  assert.ok(Object.isFrozen(mod.OPEN_ARGS));
  assert.deepEqual(mod.OPEN_ARGS.slice(0, 5), ["-NoLogo", "-NoProfile", "-NonInteractive", "-Sta", "-EncodedCommand"]);
  assert.equal(mod.OPEN_ARGS.length, 6);
  assert.equal(typeof mod.OPEN_SCRIPT, "string");
  assert.equal(Buffer.from(mod.OPEN_ARGS[5] as string, "base64").toString("utf16le"), mod.OPEN_SCRIPT);
  assert.match(mod.OPEN_SCRIPT, /HQ-OPEN OK/);
  assert.match(mod.OPEN_SCRIPT, /HQ-OPEN WIN32/);
  assert.match(mod.OPEN_SCRIPT, /UseShellExecute/);
  assert.doesNotMatch(mod.OPEN_SCRIPT, /Verb\b/i, "default verb only");
  assert.doesNotMatch(mod.OPEN_SCRIPT, /Invoke-Expression|iex\b|cmd(\.exe)?\s+\/c/i);
});

test("AC6 the path reaches the program only on standard input, byte exact, never in the arguments", async () => {
  const names = [
    "C:\\p\\with space.png",
    'C:\\p\\quo"te.png',
    "C:\\p\\it's.png",
    "C:\\p\\a & b.png",
    "C:\\p\\a;b.png",
    "C:\\p\\100%.png",
    "C:\\p\\a^b.png",
    "C:\\p\\a,b.png",
    "C:\\p\\kép Ünnep ő 😀.png",
    "C:\\p\\$(calc).png",
    "C:\\p\\`x`.png",
  ];
  const rec = recordFile();
  const launcher = make("ok", rec);
  for (const p of names) assert.deepEqual(await launcher.open(p), { kind: "opened" });
  const got = records(rec);
  assert.equal(got.length, names.length);
  names.forEach((p, i) => {
    assert.equal(got[i]?.stdinPath, p);
    assert.deepEqual(got[i]?.argv, ["ok", rec], "argv is exactly the fixed arguments");
    assert.ok(!JSON.stringify(got[i]?.argv).includes("png"));
  });
});

test("AC6 the working folder is the Windows folder, never a project folder", {
  skip: process.platform !== "win32",
}, async () => {
  const rec = recordFile();
  await make("ok", rec).open("C:\\p\\a.png");
  const cwd = records(rec)[0]?.cwd ?? "";
  assert.equal(cwd.toLowerCase(), (process.env.SystemRoot ?? "C:\\Windows").toLowerCase());
});

test("AC7 the outcomes of the program are mapped", async () => {
  const kinds: [string, string][] = [
    ["ok", "opened"],
    ["no-app", "no-app"],
    ["missing", "missing"],
    ["cancelled", "cancelled"],
    ["error", "failed"],
    ["garbage", "failed"],
  ];
  for (const [mode, kind] of kinds) {
    assert.equal((await make(mode, recordFile()).open("C:\\p\\a.png")).kind, kind, mode);
  }
});

test("AC7 a program that hangs is stopped after timeoutMs and reported as timeout", async () => {
  const started = Date.now();
  const outcome = await make("sleep", recordFile(), { timeoutMs: 400 }).open("C:\\p\\a.png");
  assert.equal(outcome.kind, "timeout");
  assert.ok(Date.now() - started < 10_000);
});

test("AC7 a program that cannot start is failed, without details", async () => {
  const l = mod.createLauncher({
    platform: "win32",
    command: path.join(dir, "no-such-program.exe"),
    args: [],
  } as never);
  assert.deepEqual(await l.open("C:\\p\\a.png"), { kind: "failed" });
});

test("AC7 a platform other than Windows is not supported and starts nothing", async () => {
  const rec = recordFile();
  const l = mod.createLauncher({ platform: "linux", command: process.execPath, args: [fixture, "ok", rec] } as never);
  assert.equal(l.supported, false);
  assert.ok(make("ok", recordFile()).supported);
  await l.open("/tmp/a.png").catch(() => {});
  assert.equal(records(rec).length, 0);
});

test("AC8 a second open while one runs is busy and starts nothing; the first still finishes", async () => {
  const rec = recordFile();
  const l = make("slow", rec);
  const first = l.open("C:\\p\\one.png");
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(await l.open("C:\\p\\two.png"), { kind: "busy" });
  assert.deepEqual(await first, { kind: "opened" });
  assert.equal(records(rec).length, 1);
  assert.equal(records(rec)[0]?.stdinPath, "C:\\p\\one.png");
  // free again afterwards
  assert.deepEqual(await l.open("C:\\p\\three.png"), { kind: "opened" });
  assert.equal(records(rec).length, 2);
});

test("AC6 real script (Windows only): a missing file with awkward characters gives missing and starts nothing", {
  skip: process.platform !== "win32",
}, async () => {
  const l = mod.createLauncher();
  for (const name of ["a & b ; c % d ^ e , f.png", "kép 😀 (x).png", "quo'te.png", "$(calc).png"]) {
    const p = path.join(dir, "no-such-folder", name);
    assert.equal((await l.open(p)).kind, "missing", name);
  }
});
