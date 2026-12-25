// Sharing, the closed section, the guide and the ADR for reports in "Exam practice" (#176, criteria 5 and 7
// to 9).
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const guide = read("docs/phone-app.md");

const APP = "phone-app/app/src/main/kotlin/app/headquarters/mobile";
const CORE = "phone-app/core/src/main/kotlin/app/headquarters/mobile/core/exam";

const kotlin = (folder: string) =>
  readdirSync(new URL(`../../${folder}/`, import.meta.url))
    .filter((name) => name.endsWith(".kt"))
    .map((name) => ({ name, text: read(`${folder}/${name}`) }));

/** The screens of the section: every UI file that imports from the exam package. */
const screens = () =>
  kotlin(`${APP}/ui`).filter((file) => /mobile\.core\.exam\./.test(file.text) && file.name !== "App.kt");

const NETWORK_RELAY_OR_KEY =
  /java\.net\b|javax\.crypto|java\.security\.Key|android\.security|okhttp|HttpURLConnection|openConnection|\bSocket\b|WebView|Relay|KeyStore|Keystore|SecretBox|FingerprintVault|PcStore|MessageSync|WriteModel|SessionsModel/;

/** The text below one heading, up to the next heading of the same or a higher level, on one line. */
function section(heading: RegExp): string {
  const lines = guide.split("\n");
  const start = lines.findIndex((line) => heading.test(line));
  assert.notEqual(start, -1, `no heading like ${heading}`);
  const level = lines[start].indexOf(" ");
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^#+ /.test(line) && line.indexOf(" ") <= level);
  return rest
    .slice(0, end === -1 ? rest.length : end)
    .join(" ")
    .replace(/\s+/g, " ");
}

test("AC7 the section, with its reports, has no network, relay or key code", () => {
  const files = [...kotlin(CORE), ...screens()];
  assert.ok(
    files.some((file) => file.name === "ReportStore.kt"),
    "no ReportStore.kt in the section",
  );
  for (const file of files) assert.doesNotMatch(file.text, NETWORK_RELAY_OR_KEY, file.name);
  for (const bad of ["import java.net.URL", "RelayWriter(", "KeystoreSecretBox()"]) {
    assert.match(bad, NETWORK_RELAY_OR_KEY);
  }
});

test("AC7 the screens offer Report, the list, Copy all and Share of the report text", () => {
  const ui = screens()
    .map((file) => file.text)
    .join("\n");
  for (const text of ["Report", "Reported", "Reported items", "Copy all", "Share", "Remove"]) {
    assert.match(ui, new RegExp(`"${text}\\b`), text);
  }
  assert.match(ui, /reportText\(/);
  assert.match(ui, /ACTION_SEND\b/);
  assert.match(ui, /Clipboard/);
});

test("AC5 the app keeps the reports in the folder of the results, outside any backup", () => {
  const graph = read(`${APP}/AppGraph.kt`);
  assert.match(graph, /val examFolder = File\(context\.noBackupFilesDir, "exam-practice"\)/);
  assert.match(graph, /ReportStore\(examFolder\)/);
});

test("AC9 the guide says how to report and how to hand the text to the team", () => {
  const text = section(/^## Exam practice$/);
  assert.match(text, /"Report"/);
  assert.match(text, /Reported items/);
  assert.match(text, /Copy all/);
  assert.match(text, /"Share"/);
  assert.match(text, /paste[^.]*chat[^.]*team|paste[^.]*team[^.]*chat/i);
  assert.match(text, /nothing private|no private|anything private/i);
});

test("AC9 the guide lists the reports under what is stored and has a phone check", () => {
  assert.match(section(/^## What is stored on the phone$/), /report/i);
  const check = section(/^### 23\./);
  assert.match(check, /Report/);
  assert.match(check, /Copy all/);
  assert.match(check, /Share/);
});

test("AC5 ADR 0019 names the reports file", () => {
  assert.match(read("docs/adr/0019-exam-practice-content-and-results.md"), /\.reports\.json/);
});
