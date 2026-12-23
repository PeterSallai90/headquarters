// #114: rules for phone-app/ that need no JDK: nothing private in it, the manifest, the source of
// the Android part, the build pins and the documentation. Run: node --test tests/repo/phone-app.test.ts
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { root } from "../helpers/net.ts";

const read = (rel: string): string => {
  assert.ok(fs.existsSync(path.join(root, rel)), `missing file: ${rel}`);
  return fs.readFileSync(path.join(root, rel), "utf8");
};
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" });

// Tracked and not yet tracked files, without ignored ones.
const phoneFiles = git("ls-files", "-z", "-co", "--exclude-standard", "--", "phone-app")
  .split("\0")
  .filter((f) => f && fs.existsSync(path.join(root, f)));

const sources = (part: string) =>
  phoneFiles
    .filter((f) => f.startsWith(`phone-app/${part}/src/main/`) && f.endsWith(".kt"))
    .map((f) => ({ file: f, text: read(f) }));
const appSources = () => sources("app");
const allSources = () => [...sources("app"), ...sources("core")];
const appText = () =>
  appSources()
    .map((s) => s.text)
    .join("\n");

// ---- AC13: nothing private ----

const PLACEHOLDER = /^(<[a-z-]+>|machine|tailnet|example|pc|\*)$/i;

/** Returns what is private in one file of phone-app/. */
function privateThings(file: string, text: string): string[] {
  const out: string[] = [];
  if (/\.(jks|keystore|p12|pfx|pem|key)$/i.test(file)) out.push("signing key file");
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text)) out.push("private key");
  for (const [host] of text.matchAll(/(?:(?:<[a-z-]+>|[A-Za-z0-9*-]+)\.)+ts\.net\b/g)) {
    const labels = host.split(".").slice(0, -2);
    if (!labels.every((l) => PLACEHOLDER.test(l))) out.push("tailnet host name");
  }
  if (/\b100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b/.test(text)) out.push("tailnet IP address");
  if (/fd7a:115c:a1e0:/i.test(text)) out.push("tailnet IPv6 address");
  if (/[A-Za-z]:[\\/]+Users[\\/]+[^\\/\s<%$]+|\/(Users|home)\/[A-Za-z0-9._-]+\//.test(text)) {
    out.push("user profile path");
  }
  if (/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/.test(text)) out.push("e-mail address");
  return out;
}

test("AC13 phone-app holds no tailnet name or address, user path, e-mail address or signing key", () => {
  assert.ok(phoneFiles.length > 0, "no files under phone-app/");
  const hits = phoneFiles.flatMap((f) =>
    privateThings(f, f.endsWith(".jar") ? "" : read(f)).map((what) => `${f}: ${what}`),
  );
  assert.deepEqual(hits, []);
});

test("AC13 the scan finds each kind of private thing and accepts placeholders", () => {
  // Built from parts, so that this file does not hold what it looks for.
  const bad: [string, string][] = [
    ["a.kt", ["https://my-desk", "tail1a2b3", "ts", "net"].join(".")],
    ["a.kt", ["100", "101", "12", "7"].join(".")],
    ["a.kt", `${["fd7a", "115c", "a1e0"].join(":")}::1`],
    ["a.properties", ["C:", "Users", "someone", "sdk"].join("\\")],
    ["a.properties", ["", "home", "someone", "sdk"].join("/")],
    ["a.kt", `someone${"@"}example.org`],
    ["release.jks", ""],
    ["debug.keystore", ""],
    ["a.pem", ""],
    ["a.txt", `-----BEGIN ${"PRIVATE"} KEY-----`],
  ];
  for (const [file, text] of bad) assert.notDeepEqual(privateThings(file, text), [], `${file} ${text}`);
  const fine = "https://<machine>.<tailnet>.ts.net https://machine.tailnet.ts.net *.ts.net 100.0.0.1 127.0.0.1";
  assert.deepEqual(privateThings("a.kt", fine), []);
});

test("AC13 keys, local.properties and build output are gitignored", () => {
  for (const f of [
    "local.properties",
    "build/x",
    "app/build/outputs/x.apk",
    "core/build/x",
    ".gradle/x",
    ".kotlin/x",
    "release.jks",
    "app/debug.keystore",
    "x.p12",
    "app/x.pem",
  ]) {
    assert.doesNotThrow(() => git("check-ignore", "-q", "--no-index", `phone-app/${f}`), `not ignored: ${f}`);
  }
  assert.throws(() => git("check-ignore", "-q", "--no-index", "phone-app/settings.gradle.kts"));
});

// ---- AC1: the build ----

const sha256 = (buf: Buffer) => createHash("sha256").update(buf).digest("hex");

test("AC1 the Gradle wrapper and download are the pinned ones, and gradlew can run on Linux", () => {
  const jar = fs.readFileSync(path.join(root, "phone-app/gradle/wrapper/gradle-wrapper.jar"));
  assert.equal(sha256(jar), "3b8a25775a69158b5ad2b1d17a80a88dc7b40a352a73eb27d06c612a7ce68e98");
  const props = read("phone-app/gradle/wrapper/gradle-wrapper.properties");
  assert.match(props, /^distributionSha256Sum=dce76f55f8e251a3a1f130eb120f30b3d271de2b76c9b0729d316b5a1b6dc01f$/m);
  assert.match(props, /gradle-9\.8\.1-bin\.zip$/m);
  assert.match(git("ls-files", "-s", "phone-app/gradlew"), /^100755 /);
  assert.ok(fs.existsSync(path.join(root, "phone-app/gradle/verification-metadata.xml")));
});

const exactVersions = (toml: string) =>
  [...toml.split("[libraries]")[0].matchAll(/^[\w-]+ = "([^"]*)"$/gm)].every((m) => /^\d+(\.\d+)+$/.test(m[1]));

test("AC1 only exact versions are used", () => {
  const toml = read("phone-app/gradle/libs.versions.toml");
  assert.ok(exactVersions(toml));
  for (const bad of ['a = "1.+"', 'a = "[1.0,2.0)"', 'a = "latest.release"', 'a = "1.0-SNAPSHOT"']) {
    assert.ok(!exactVersions(`[versions]\n${bad}\n`), bad);
  }
});

// ---- AC8: manifest and Keystore ----

/** Returns what the source manifest and the extraction rules get wrong. */
function manifestProblems(manifest: string, rules: string): string[] {
  const m = manifest.replace(/<!--[\s\S]*?-->/g, "");
  const out: string[] = [];
  const permissions = [...m.matchAll(/<uses-permission[^>]*android:name="([^"]+)"/g)].map((x) => x[1]).sort();
  if (permissions.join() !== "android.permission.INTERNET,android.permission.USE_BIOMETRIC") {
    out.push("permissions");
  }
  if (!/android:allowBackup="false"/.test(m)) out.push("allowBackup");
  if (!/android:usesCleartextTraffic="false"/.test(m)) out.push("clear text");
  if (!/android:dataExtractionRules="@xml\/data_extraction_rules"/.test(m)) out.push("extraction rules");
  if (/android:(debuggable|networkSecurityConfig)\b/.test(m)) out.push("debuggable or own trust rules");
  if ((m.match(/android:exported="true"/g) ?? []).length !== 1) out.push("exported");
  if (!/android\.intent\.category\.LAUNCHER/.test(m)) out.push("launcher");
  for (const section of ["cloud-backup", "device-transfer"]) {
    const body = new RegExp(`<${section}>([\\s\\S]*?)</${section}>`).exec(rules)?.[1] ?? "";
    for (const domain of ["root", "file", "database", "sharedpref", "external"]) {
      if (!body.includes(`<exclude domain="${domain}"`)) out.push(`${section} keeps ${domain}`);
    }
    if (body.includes("<include")) out.push(`${section} includes something`);
  }
  return out;
}

const manifest = () => read("phone-app/app/src/main/AndroidManifest.xml");
const rules = () => read("phone-app/app/src/main/res/xml/data_extraction_rules.xml");

test("AC8 allowBackup is off, nothing is extracted, two permissions, one exported activity", () => {
  assert.deepEqual(manifestProblems(manifest(), rules()), []);
});

test("AC8 the manifest check rejects each bad change", () => {
  const changes: [string, string][] = [
    ['allowBackup="false"', 'allowBackup="true"'],
    ['usesCleartextTraffic="false"', 'usesCleartextTraffic="true"'],
    ["<application", '<uses-permission android:name="android.permission.CAMERA" />\n<application'],
    ["<application", '<application android:networkSecurityConfig="@xml/x"'],
    ["</application>", '<service android:name=".S" android:exported="true" />\n</application>'],
  ];
  for (const [from, to] of changes) {
    assert.notDeepEqual(manifestProblems(manifest().replace(from, to), rules()), [], to);
  }
  assert.notDeepEqual(manifestProblems(manifest(), rules().replace('<exclude domain="file" />', "")), []);
});

test("AC8 keys live in the Android Keystore, and a write code key needs a strong biometric each time", () => {
  const text = appText();
  for (const need of [
    /"AndroidKeyStore"/,
    /BLOCK_MODE_GCM/,
    /setUserAuthenticationRequired\(\s*true\s*\)/,
    /setUserAuthenticationParameters\(\s*0\s*,\s*KeyProperties\.AUTH_BIOMETRIC_STRONG\s*,?\s*\)/,
    /setInvalidatedByBiometricEnrollment\(\s*true\s*\)/,
    /setAllowedAuthenticators\(\s*(BiometricManager\.Authenticators\.|Authenticators\.)?BIOMETRIC_STRONG\s*,?\s*\)/,
    /CryptoObject\(/,
    /KeyPermanentlyInvalidatedException/,
    /noBackupFilesDir/,
  ]) {
    assert.match(text, need);
  }
  assert.doesNotMatch(text, /DEVICE_CREDENTIAL|setDeviceCredentialAllowed|BIOMETRIC_WEAK/);
  assert.doesNotMatch(text, /setUserAuthenticationValidityDurationSeconds|SharedPreferences/);
});

test("AC8 the key fields are masked password fields", () => {
  assert.match(appText(), /PasswordVisualTransformation/);
  assert.match(appText(), /KeyboardType\.Password/);
});

// ---- AC9: no logging ----

const LOGGING = /\bLog\.(v|d|i|w|e|wtf)\(|\bprint(ln)?\(|System\.(out|err)\b|printStackTrace|\bLogger\b|HttpLogging/;

test("AC9 the app and core sources write nothing to a log", () => {
  assert.ok(allSources().length > 0);
  for (const s of allSources()) assert.doesNotMatch(s.text, LOGGING, s.file);
  for (const bad of ['Log.d("t", key)', "println(address)", "e.printStackTrace()", "System.out.print(x)"]) {
    assert.match(bad, LOGGING);
  }
});

// ---- AC10: one write path ----

const NETWORK = /\bjava\.net\b|\bokhttp3\b|\bSocket\b|SocketFactory|\bWebView\b|HttpURLConnection|openConnection/;

test("AC10 the Android part has no network access of its own", () => {
  assert.ok(appSources().length > 0);
  for (const s of appSources()) assert.doesNotMatch(s.text, NETWORK, s.file);
  for (const bad of ["import java.net.URL", "import okhttp3.Request", "Socket()", "WebView(context)"]) {
    assert.match(bad, NETWORK);
  }
});

const okhttpUsers = (files: { file: string; text: string }[]) =>
  files.filter((s) => /\bokhttp3\./.test(s.text)).map((s) => path.basename(s.file));
const writeHeaderUsers = (files: { file: string; text: string }[]) =>
  files.filter((s) => /X-Write-Code/i.test(s.text)).map((s) => path.basename(s.file));

test("AC10 only RelayHttp uses OkHttp, and it is internal", () => {
  assert.deepEqual(
    okhttpUsers(allSources()).filter((f) => f !== "RelayHttp.kt"),
    [],
  );
  assert.deepEqual(okhttpUsers([{ file: "a/Other.kt", text: "import okhttp3.OkHttpClient" }]), ["Other.kt"]);
  assert.match(read("phone-app/core/src/main/kotlin/app/headquarters/mobile/core/RelayHttp.kt"), /^internal class/m);
});

test("AC10 the write code header is sent from one file only", () => {
  assert.equal(writeHeaderUsers(allSources()).length, 1, `files: ${writeHeaderUsers(allSources())}`);
});

// ---- AC3 and the screen flow: the texts ----

test("AC3 the screens have the texts of the requirements", () => {
  const text = allSources()
    .map((s) => s.text)
    .join("\n");
  for (const label of [
    "No PCs yet",
    "Add PC",
    "Name",
    "Address (https://...)",
    "Read key",
    "Write code (optional)",
    "Save",
    "Cancel",
    "Check connection",
    "Check write code",
    "Remove PC",
  ]) {
    assert.ok(text.includes(`"${label}"`), `no text "${label}" in the sources`);
  }
});

// ---- AC2 and AC14: documentation ----

const DOC = "docs/phone-app.md";

test("AC14 the documentation names the versions and how to build", () => {
  const doc = read(DOC);
  for (const need of [
    /JDK 21/,
    /37\.1/,
    /36\.0\.0/,
    /Gradle 9\.8\.1/,
    /JAVA_HOME/,
    /gradlew(\.bat)? [^\n]*assembleDebug/,
    /app-debug\.apk/,
  ]) {
    assert.match(doc, need);
  }
});

test("AC2 the documentation says how to install, and whether an update keeps the stored PCs", () => {
  const doc = read(DOC);
  assert.match(doc, /install/i);
  assert.match(doc, /uninstall/i);
  assert.match(doc, /keep/i);
  assert.match(doc, /debug\.keystore/);
  assert.match(doc, /\bCI\b/);
});

test("AC14 the documentation says how to add a PC and how to check each result", () => {
  const doc = read(DOC);
  for (const need of [
    "Add PC",
    "Name",
    "Address (https://",
    "Read key",
    "Write code (optional)",
    "No PCs yet",
    "No write code",
    "Check connection",
    "Check write code",
    "Remove PC",
    "connected",
    "offline",
    "key rejected",
    "locked, try again in",
    "certificate error",
    "not a channel relay",
    "Write code accepted",
    "Write code rejected",
    "Enter the write code again",
    "--make-keys",
    "channel-tailscale.md",
    "expired.badssl.com",
    "502",
    "fingerprint",
  ]) {
    assert.ok(doc.includes(need), `${DOC} does not mention "${need}"`);
  }
});

test("AC14 the documentation is linked, and the ADR for the second stack is in docs/adr", () => {
  assert.match(read("docs/dev-setup.md"), /phone-app\.md/);
  assert.match(read("docs/channel-tailscale.md"), /phone-app\.md/);
  assert.match(read("docs/adr/0016-android-app-stack.md"), /Kotlin/);
});

// ---- #115: thread list and thread view ----

const CORE = "phone-app/core/src/main/kotlin/app/headquarters/mobile/core";
const UI = "phone-app/app/src/main/kotlin/app/headquarters/mobile/ui";

test("#115 the screens have the texts of the requirements", () => {
  const text = allSources()
    .map((s) => s.text)
    .join("\n");
  for (const label of [
    "Messages",
    "PCs",
    "Refresh",
    "Show all",
    "Question",
    "No messages. Start /listen in a Claude session on a PC, or tap New message.",
    "Any session",
    "waiting",
    "picked up",
    "Answered from the phone",
    "Answered by voice",
    "Answered on the PC",
    "Automated message",
  ]) {
    assert.ok(text.includes(`"${label}"`), `no text "${label}" in the sources`);
  }
  for (const part of ["Same PC as ", "shown from ", "stored keys and messages"]) {
    assert.ok(text.includes(part), `no text "${part}" in the sources`);
  }
});

const WRITING = /\bRelayWriter\b|\bWriteRequest\b|\bpost\(/;

test("AC12 (#115) no message screen, model or sync can write to a PC", () => {
  for (const file of ["MessageSync.kt", "MessagesModel.kt", "RelayReads.kt"]) {
    assert.doesNotMatch(read(`${CORE}/${file}`), WRITING, file);
  }
  for (const file of ["ThreadList.kt", "ThreadScreen.kt"]) {
    const text = read(`${UI}/${file}`);
    assert.doesNotMatch(text, WRITING, file);
  }
  // The thread has the bottom field since #138; the list of threads has none.
  assert.doesNotMatch(read(`${UI}/ThreadList.kt`), /TextField/);
  for (const bad of ["writer: RelayWriter", "WriteRequest.CheckWriteCode", "http.post("]) {
    assert.match(bad, WRITING);
  }
});

// ---- #138: answer, new message, delete ----

const WRITERS = ["RelayWriter.kt", "AppModel.kt", "WriteModel.kt", "SessionsModel.kt", "AppGraph.kt"];
const POSTING = /\.post\(/;
const SAVED_STATE = /rememberSaveable|rememberTextFieldState|SavedStateHandle/;

test("#138 only one path writes to a PC", () => {
  for (const s of allSources()) {
    const name = path.basename(s.file);
    if (!WRITERS.includes(name)) assert.doesNotMatch(s.text, /\bRelayWriter\b/, s.file);
    // RelayHttp builds the one POST request.
    if (name !== "RelayWriter.kt" && name !== "RelayHttp.kt") assert.doesNotMatch(s.text, POSTING, s.file);
  }
  assert.match("http.post(pc.address)", POSTING);
});

test("#138 typed text is not handed to Android to keep", () => {
  for (const s of appSources()) assert.doesNotMatch(s.text, SAVED_STATE, s.file);
  assert.match("var text by rememberSaveable { x }", SAVED_STATE);
});

test("#138 the screens have the texts of the requirements", () => {
  const text = allSources()
    .map((s) => s.text)
    .join("\n");
  for (const label of [
    "New message",
    "Delete",
    "Send",
    "Send as new message",
    "C (company)",
    "P (personal)",
    "L (local model)",
    "Any session",
  ]) {
    assert.ok(text.includes(`"${label}"`), `no text "${label}" in the sources`);
  }
  for (const part of [
    "Answer to: ",
    "New message to ",
    "nobody listening",
    "Stored. Nobody is listening now.",
    "The session waiting for it gets no answer.",
    "Already answered",
    "This message was deleted",
    "This message no longer exists on the PC",
    "PC is busy. Nothing was sent. Try again.",
    "The PC did not accept this text.",
    "Not sure it arrived. Check the thread before you send again.",
    "Waiting for your fingerprint...",
  ]) {
    assert.ok(text.includes(part), `no text "${part}" in the sources`);
  }
});

test("#138 the documentation describes writing and its checks by hand", () => {
  const doc = read(DOC).replace(/\s+/g, " ");
  assert.doesNotMatch(doc, /The app is read only|comes in a later step \(#138\)/);
  for (const need of [
    "Answer, new message, delete",
    "New message",
    "Send as new message",
    "Already answered",
    "This message no longer exists on the PC",
    "Write code rejected",
    "PC is busy",
    "The PC did not accept this text",
    "Not sure it arrived",
    "Stored. Nobody is listening now",
    "relay wait",
    "### 11.",
    "### 12.",
  ]) {
    assert.ok(doc.includes(need), `${DOC} does not mention "${need}"`);
  }
});

const LINKS = /LinkAnnotation|\bLinkify\b|fromHtml|ClickableText|LocalUriHandler/;

test("AC7 (#115) message text is plain: no HTML and no links", () => {
  assert.ok(fs.existsSync(path.join(root, `${UI}/ThreadScreen.kt`)), "no thread screen yet");
  for (const s of allSources()) assert.doesNotMatch(s.text, LINKS, s.file);
  for (const bad of ["LinkAnnotation.Url(x)", "Linkify.addLinks(v, 1)", "AnnotatedString.fromHtml(x)"]) {
    assert.match(bad, LINKS);
  }
});

test("AC8 (#115) the messages have a Keystore key of their own", () => {
  const text = appText();
  assert.match(text, /"message-cache"/);
  // The stored read keys must stay readable.
  assert.match(text, /"read-keys"/);
  assert.match(text, /"read-key"/);
});

test("#115 the documentation describes the messages, what is stored and the checks by hand", () => {
  const doc = read(DOC);
  assert.doesNotMatch(doc, /comes\s+in a later step \(#115\)/);
  for (const need of [
    "Messages",
    "Refresh",
    "What is stored on the phone",
    "Same PC as",
    "Show all",
    "Scroll test",
    "--notice",
    "inbox",
    "--stdin",
    "spawnSync",
    "logcat",
  ]) {
    assert.ok(doc.includes(need), `${DOC} does not mention "${need}"`);
  }
});

// ---- #139: start and stop a session, Start fresh ----

test("#139 the screens have the texts of the requirements", () => {
  const text = allSources()
    .map((s) => s.text)
    .join("\n");
  for (const label of [
    "Sessions",
    "Start a session",
    "Start",
    "Stop",
    "Start fresh",
    "Start again",
    "Open thread",
    "Default",
  ]) {
    assert.ok(text.includes(`"${label}"`), `no text "${label}" in the sources`);
  }
});

test("#139 the parser and the two screens cannot write, and the screens are there", () => {
  for (const file of [`${CORE}/Starter.kt`, `${UI}/SessionsScreen.kt`, `${UI}/StartSessionScreen.kt`]) {
    assert.doesNotMatch(read(file), WRITING, file);
  }
  for (const file of [`${UI}/SessionsScreen.kt`, `${UI}/StartSessionScreen.kt`]) {
    assert.doesNotMatch(read(file), /TextField/, `${file}: only listed values can be chosen`);
  }
  assert.match(read("phone-app/app/src/main/kotlin/app/headquarters/mobile/MainActivity.kt"), /sessions\.leave\(\)/);
});

test("#139 the documents describe sessions, Start fresh and the decision", () => {
  const doc = read(DOC).replace(/\s+/g, " ");
  for (const need of [
    "Sessions",
    "Start fresh",
    "Update the channel on this PC to use Start fresh.",
    "Not started fresh. The running session was not stopped.",
    "The old session was stopped, but the new one did not start.",
    "### 13.",
    "### 14.",
  ]) {
    assert.ok(doc.includes(need), `${DOC} does not mention "${need}"`);
  }
  const starter = read("docs/channel-starter.md");
  assert.match(starter, /\/start-fresh/);
  assert.doesNotMatch(starter, /comes later \(#139\)/);
  assert.match(read("docs/glossary.md"), /Start fresh/);
  assert.match(read("docs/decisions.md"), /Start fresh/);
});
