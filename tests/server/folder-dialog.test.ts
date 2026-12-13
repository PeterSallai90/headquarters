// #73 AC5, AC7, AC8, AC9, AC10: the dialog runner and its output parser. No real PowerShell is started.
// Run: node --test tests/server/folder-dialog.test.ts
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import * as mod from "../../src/server/folder-dialog.ts";

const fake = path.resolve(import.meta.dirname, "fixtures", "fake-dialog.ts");
const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");
const make = (mode: string[], extra: Record<string, unknown> = {}) =>
  mod.createFolderDialog({ platform: "win32", command: process.execPath, args: [fake, ...mode], ...extra } as never);

test("AC9 parseDialogOutput: valid OK, CANCEL and ERROR", () => {
  assert.deepEqual(mod.parseDialogOutput(`HQ-DIALOG OK ${b64("D:\\Backups")}\r\n`, 0 as never), {
    kind: "chosen",
    path: "D:\\Backups",
  });
  assert.deepEqual(mod.parseDialogOutput("HQ-DIALOG CANCEL\n", 0 as never), { kind: "cancelled" });
  assert.deepEqual(mod.parseDialogOutput("HQ-DIALOG ERROR\n", 1 as never), { kind: "failed" });
});

test("AC9 parseDialogOutput: stray lines are ignored, two marker lines, bad input are failed", () => {
  const ok = `noise\nHQ-DIALOG OK ${b64("D:\\x")}\nmore noise\n`;
  assert.deepEqual(mod.parseDialogOutput(ok, 0 as never), { kind: "chosen", path: "D:\\x" });
  assert.equal(mod.parseDialogOutput("HQ-DIALOG CANCEL\nHQ-DIALOG CANCEL\n", 0 as never).kind, "failed");
  assert.equal(mod.parseDialogOutput("", 0 as never).kind, "failed");
  assert.equal(mod.parseDialogOutput("HQ-DIALOG OK !!notbase64!!\n", 0 as never).kind, "failed");
  assert.equal(mod.parseDialogOutput("HQ-DIALOG OK \n", 0 as never).kind, "failed");
  const invalidUtf8 = Buffer.from([0xff, 0xfe, 0xfd]).toString("base64");
  assert.equal(mod.parseDialogOutput(`HQ-DIALOG OK ${invalidUtf8}\n`, 0 as never).kind, "failed");
  assert.equal(mod.parseDialogOutput(`HQ-DIALOG OK ${"A".repeat(8193)}\n`, 0 as never).kind, "failed");
  assert.equal(mod.parseDialogOutput(`HQ-DIALOG OK ${b64("D:\\x")}\n`, 3 as never).kind, "failed");
  assert.equal(mod.parseDialogOutput("HQ-DIALOG CANCEL\n", 3 as never).kind, "failed");
});

test("AC9 the command is the absolute Windows PowerShell and the arguments are the fixed constant", () => {
  const values = Object.values(mod as Record<string, unknown>);
  const command = values.find((v) => typeof v === "string" && /powershell\.exe$/i.test(v)) as string | undefined;
  assert.ok(command, "an exported constant holds the powershell.exe path");
  assert.match(command, /\\WindowsPowerShell\\v1\.0\\powershell\.exe$/i);
  assert.ok(path.win32.isAbsolute(command));
  const args = values.find((v) => Array.isArray(v) && v.includes("-EncodedCommand")) as string[] | undefined;
  assert.ok(args, "an exported constant holds the argument array");
  assert.ok(Object.isFrozen(args));
  assert.deepEqual(args.slice(0, 5), ["-NoLogo", "-NoProfile", "-NonInteractive", "-Sta", "-EncodedCommand"]);
  assert.equal(args.length, 6);
  assert.ok((args[5] as string).length < 30_000);
  const script = Buffer.from(args[5] as string, "base64").toString("utf16le");
  assert.match(script, /HQ-DIALOG OK/);
  assert.match(script, /HQ-DIALOG CANCEL/);
  assert.doesNotMatch(args.join(" "), /ExecutionPolicy/i);
});

test("AC7 on a non-Windows platform the dialog is unsupported and starts nothing", async () => {
  const d = mod.createFolderDialog({ platform: "linux", command: "definitely-not-a-command", args: [] } as never);
  assert.equal(d.supported, false);
  const r = await d.open();
  assert.notEqual(r.kind, "chosen");
  assert.equal(make(["cancel"]).supported, true);
});

test("AC3 AC4 chosen and cancelled outcomes come back from the child", async () => {
  assert.deepEqual(await make(["ok", b64("D:\\Backups")]).open(), { kind: "chosen", path: "D:\\Backups" });
  assert.deepEqual(await make(["cancel"]).open(), { kind: "cancelled" });
});

test("AC10 accented letters and spaces survive the base64 and UTF-8 step unchanged", async () => {
  const p = "D:\\Mentés\\Ünnep ő 日本語";
  assert.deepEqual(await make(["ok", b64(p)]).open(), { kind: "chosen", path: p });
});

test("AC8 a missing command, exit code, ERROR line, garbage and oversized output are failed; the flag is released", async () => {
  const bad = mod.createFolderDialog({
    platform: "win32",
    command: path.join(import.meta.dirname, "nope"),
    args: [],
  } as never);
  assert.equal((await bad.open()).kind, "failed");
  assert.equal((await bad.open()).kind, "failed");
  for (const mode of [["exit", "3"], ["error"], ["garbage"], ["two-lines"], ["big"]]) {
    const d = make(mode);
    assert.equal((await d.open()).kind, "failed", mode.join(" "));
    assert.equal((await d.open()).kind, "failed", `${mode.join(" ")} (second call is not busy)`);
  }
});

test("AC8 the time limit ends the dialog with timeout and the next open works", async () => {
  const d = make(["sleep"], { timeoutMs: 300 });
  const started = Date.now();
  assert.equal((await d.open()).kind, "timeout");
  assert.ok(Date.now() - started < 5000);
  assert.equal((await d.open()).kind, "timeout");
});

test("AC5 only one dialog at a time: the second open is busy, and close() ends the first", async () => {
  const d = make(["sleep"], { timeoutMs: 30_000 });
  const first = d.open();
  const second = await d.open();
  assert.deepEqual(second, { kind: "busy" });
  d.close();
  const r = await first;
  assert.notEqual(r.kind, "chosen");
  assert.notEqual(r.kind, "busy");
});

test("AC9 DIALOG_TIMEOUT_MS is 5 minutes", () => {
  assert.equal(mod.DIALOG_TIMEOUT_MS, 300_000);
});
