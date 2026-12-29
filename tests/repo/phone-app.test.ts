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
  const wanted = [
    "ACCESS_NETWORK_STATE",
    "FOREGROUND_SERVICE",
    "FOREGROUND_SERVICE_REMOTE_MESSAGING",
    "INTERNET",
    "POST_NOTIFICATIONS",
    "RECEIVE_BOOT_COMPLETED",
    "REQUEST_IGNORE_BATTERY_OPTIMIZATIONS",
    "REQUEST_INSTALL_PACKAGES",
    "USE_BIOMETRIC",
    "WAKE_LOCK",
  ].map((p) => `android.permission.${p}`);
  if (permissions.join() !== wanted.join()) out.push("permissions");
  // #117: the receiver for the result of an install cannot be reached from outside.
  const install = (m.match(/<receiver\b[^>]*>/g) ?? []).filter((t) =>
    /android:name="(\.|app\.headquarters\.mobile\.)InstallReceiver"/.test(t),
  );
  if (install.length !== 1 || !/android:exported="false"/.test(install[0])) out.push("install receiver");
  // #116: the notification service and the start after a boot or an update.
  const services = m.match(/<service\b[^>]*>/g) ?? [];
  if (
    services.length !== 1 ||
    !/android:name="(\.|app\.headquarters\.mobile\.)NotifyService"/.test(services[0]) ||
    !/android:exported="false"/.test(services[0]) ||
    !/android:foregroundServiceType="remoteMessaging"/.test(services[0])
  ) {
    out.push("notification service");
  }
  const start = (m.match(/<receiver\b[^>]*?(\/>|>[\s\S]*?<\/receiver>)/g) ?? []).filter((t) =>
    /android:name="(\.|app\.headquarters\.mobile\.)StartReceiver"/.test(t),
  );
  const actions = [...(start[0] ?? "").matchAll(/<action android:name="([^"]+)"/g)].map((x) => x[1]).sort();
  if (
    start.length !== 1 ||
    !/android:exported="false"/.test(start[0]) ||
    actions.join() !== "android.intent.action.BOOT_COMPLETED,android.intent.action.MY_PACKAGE_REPLACED"
  ) {
    out.push("start receiver");
  }
  if (/android:directBootAware/.test(m)) out.push("direct boot");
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

test("AC8 (#116) allowBackup is off, nothing is extracted, ten permissions, one exported activity", () => {
  assert.deepEqual(manifestProblems(manifest(), rules()), []);
});

test("AC8 the manifest check rejects each bad change", () => {
  const changes: [string, string][] = [
    ['allowBackup="false"', 'allowBackup="true"'],
    ['usesCleartextTraffic="false"', 'usesCleartextTraffic="true"'],
    ["<application", '<uses-permission android:name="android.permission.CAMERA" />\n<application'],
    ["<application", '<application android:networkSecurityConfig="@xml/x"'],
    [
      "<application",
      '<uses-permission android:name="android.permission.UPDATE_PACKAGES_WITHOUT_USER_ACTION" />\n<application',
    ],
    ["</application>", '<service android:name=".S" android:exported="true" />\n</application>'],
  ];
  for (const [from, to] of changes) {
    assert.notDeepEqual(manifestProblems(manifest().replace(from, to), rules()), [], to);
  }
  assert.notDeepEqual(manifestProblems(manifest(), rules().replace('<exclude domain="file" />', "")), []);
});

test("#116 the manifest check rejects each bad change of the service and the start receiver", () => {
  const changes: [string, string][] = [
    ['foregroundServiceType="remoteMessaging"', 'foregroundServiceType="dataSync"'],
    ['android:name=".NotifyService"', 'android:name=".NotifyService" android:exported="true"'],
    ['android:name=".StartReceiver"', 'android:name=".StartReceiver" android:exported="true"'],
    ["android.intent.action.MY_PACKAGE_REPLACED", "android.intent.action.PACKAGE_ADDED"],
    ['<action android:name="android.intent.action.BOOT_COMPLETED" />', ""],
    ['android:name=".NotifyService"', 'android:name=".NotifyService" android:directBootAware="true"'],
    ["android.permission.WAKE_LOCK", "android.permission.SCHEDULE_EXACT_ALARM"],
  ];
  for (const [from, to] of changes) {
    const bad = manifest().replace(from, to);
    assert.notEqual(bad, manifest(), `the manifest has no ${from}`);
    assert.notDeepEqual(manifestProblems(bad, rules()), [], to);
  }
});

// #179: lint reports MissingClass for the receiver that is only named to be removed. CI runs no
// lint, so this holds the fix to that one entry.
const RECEIVER = "androidx.profileinstaller.ProfileInstallReceiver";

/** Returns what is wrong with how MissingClass is silenced; `others` are lint and build files. */
function lintProblems(manifest: string, others: { file: string; text: string }[]): string[] {
  const m = manifest.replace(/<!--[\s\S]*?-->/g, "");
  const out: string[] = [];
  const tags = m.match(/<[A-Za-z](?:"[^"]*"|[^">])*>/g) ?? [];
  const entries = tags.filter((t) => t.startsWith("<receiver") && t.includes(`android:name="${RECEIVER}"`));
  if (entries.length !== 1) out.push("receiver entry");
  if (!/tools:node="remove"/.test(entries[0] ?? "")) out.push("receiver is not removed");
  if (!/tools:ignore="MissingClass"/.test(entries[0] ?? "")) out.push("receiver does not ignore MissingClass");
  for (const tag of tags.filter((t) => t !== entries[0])) {
    if (/tools:ignore="[^"]*\b(MissingClass|all)\b/.test(tag)) out.push("ignored on another element");
  }
  for (const { file, text } of others) {
    const t = text.replace(/<!--[\s\S]*?-->/g, "");
    if (/baseline[^/]*\.xml$/i.test(file)) out.push(`${file}: baseline`);
    if (/MissingClass|abortOnError|checkOnly|\bbaseline\b|["']all["']/i.test(t)) out.push(`${file}: lint switched off`);
  }
  return out;
}

const lintFiles = () =>
  phoneFiles
    .filter((f) => /\.gradle(\.kts)?$|(^|\/)lint\.xml$|baseline[^/]*\.xml$/i.test(f))
    .map((file) => ({ file, text: read(file) }));

test("AC8 (#179) lint ignores MissingClass on the removed receiver only", () => {
  assert.deepEqual(lintProblems(manifest(), lintFiles()), []);
});

test("AC8 (#179) the lint check rejects each shortcut", () => {
  const ignore = 'tools:ignore="MissingClass"';
  const bare = manifest().replace(new RegExp(`\\s*${ignore}`, "g"), "");
  const fixed = bare.replace('tools:node="remove"', `tools:node="remove" ${ignore}`);
  assert.deepEqual(lintProblems(fixed, lintFiles()), []);
  assert.deepEqual(manifestProblems(fixed, rules()), []);

  const changes: [string, string][] = [
    [`android:name="${RECEIVER}"`, 'android:name=".Other"'],
    ['tools:node="remove"', ""],
    [ignore, ""],
    [ignore, 'tools:ignore="all"'],
    ["<application", `<application ${ignore}`],
    ["<manifest", `<manifest ${ignore}`],
    ["<application", '<application tools:ignore="all"'],
  ];
  for (const [from, to] of changes) {
    const bad = fixed.replace(from, to);
    assert.notEqual(bad, fixed, from);
    assert.notDeepEqual(lintProblems(bad, lintFiles()), [], `${from} -> ${to}`);
  }

  const files: [string, string][] = [
    ["phone-app/app/build.gradle.kts", 'android { lint { disable += "MissingClass" } }'],
    ["phone-app/app/build.gradle.kts", 'android { lint { disable += "all" } }'],
    ["phone-app/app/build.gradle.kts", "android { lint { abortOnError = false } }"],
    ["phone-app/app/build.gradle.kts", 'android { lint { baseline = file("known.xml") } }'],
    ["phone-app/build.gradle.kts", 'subprojects { lint { checkOnly += "NewApi" } }'],
    ["phone-app/app/lint.xml", '<lint><issue id="MissingClass" severity="ignore" /></lint>'],
    ["phone-app/lint.xml", '<lint><issue id="all" severity="ignore" /></lint>'],
    ["phone-app/app/lint-baseline.xml", "<issues />"],
  ];
  for (const [file, text] of files) {
    assert.notDeepEqual(lintProblems(fixed, [{ file, text }]), [], text);
  }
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

// ---- #167: Exam practice, content and Cards ----

const EXAM_CORE = `${CORE}/exam/`;
const EXAM_UI = ["ExamScreen.kt", "CardScreens.kt", "OpenSource.kt"].map((f) => `${UI}/${f}`);
const NOT_IN_THE_SECTION =
  /\b(Relay\w*|okhttp3|java\.net|PcStore|PcId|MessageSync|MessageCache|StatusChecker|SecretBox|Sealed|\w*Vault\w*|Keystore|KeyStore)\b/;

test("#167 AC1 the section uses no relay, HTTP, PC store or key class", () => {
  const files = [
    ...allSources()
      .filter((s) => s.file.startsWith(EXAM_CORE))
      .map((s) => s.file),
    ...EXAM_UI,
  ];
  assert.ok(files.length > EXAM_UI.length, `no sources in ${EXAM_CORE}`);
  for (const file of files) assert.doesNotMatch(read(file), NOT_IN_THE_SECTION, file);
  for (const bad of ["RelayReads()", "import java.net.URL", "val s: PcStore", "AndroidKeystoreVault"]) {
    assert.match(bad, NOT_IN_THE_SECTION);
  }
});

test("#167 AC1 the first screen has the entry, also without a PC", () => {
  const list = read(`${UI}/ThreadList.kt`);
  assert.match(list, /"Exam practice"/);
  assert.match(list, /openExam|onExam/);
});

test("#167 AC11 the browser is started in one place only, with a checked source link", () => {
  const users = appSources()
    .filter((s) => /ACTION_VIEW/.test(s.text))
    .map((s) => s.file);
  assert.deepEqual(users, [`${UI}/OpenSource.kt`]);
  const text = read(`${UI}/OpenSource.kt`);
  assert.match(text, /fun openSource\([^)]*:\s*SourceLink\s*,?\s*\)/);
  assert.match(text, /CATEGORY_BROWSABLE/);
  assert.match(text, /ActivityNotFoundException/);
});

test("#167 the screens have the texts of the requirements", () => {
  const text = allSources()
    .filter((s) => s.file.startsWith(EXAM_CORE) || EXAM_UI.includes(s.file))
    .map((s) => s.text)
    .join("\n");
  for (const label of ["Cards", "Start", "Knew it", "Unsure", "Didn't know", "Done", "Leave", "Keep going"]) {
    assert.ok(text.includes(`"${label}"`), `no text "${label}" in the sources of the section`);
  }
  for (const part of [
    "Exam practice",
    "not real exam questions",
    "Own number",
    "All",
    "No cards for this choice yet",
    "could not be loaded",
    "could not be read",
    "This result could not be stored.",
    "No browser found.",
    "Weak skills",
  ]) {
    assert.ok(text.includes(part), `no text "${part}" in the sources of the section`);
  }
});

test("#167 AC3 the content is in its own folder that git keeps and the build packages", () => {
  const files = phoneFiles.filter((f) => f.startsWith("phone-app/content/exams/"));
  assert.ok(files.includes("phone-app/content/exams/exams.json"), "no phone-app/content/exams/exams.json");
  assert.ok(files.includes("phone-app/content/exams/claude-associate-foundations/exam.json"), "no exam.json");
  assert.deepEqual(
    files.filter((f) => !f.endsWith(".json")),
    [],
  );
  const gradle = read("phone-app/core/build.gradle.kts");
  assert.match(gradle, /examContent/);
  assert.match(gradle, /exams\/\*\*\/\*\.json/);
});

test("#167 AC14 the results are kept in storage that is excluded from backup", () => {
  assert.match(read("phone-app/app/src/main/kotlin/app/headquarters/mobile/AppGraph.kt"), /"exam-practice"/);
});

test("#167 AC18 the decision, the ADR and the glossary entry are there", () => {
  const row = read("docs/decisions.md")
    .split("\n")
    .find((line) => line.startsWith("| D34 |"));
  assert.ok(row, "no row D34 in docs/decisions.md");
  for (const need of [
    "| 2026-12-23 |",
    "Headquarters mobile gets an offline Exam practice section (cards and quiz) for the Claude Certified Associate exam",
    "built in two steps",
    "results stay on the phone",
    "Milestone M5",
    "owner chat / issue #167",
  ]) {
    assert.ok(row.includes(need), `D34 does not say "${need}"`);
  }
  assert.match(read("docs/adr/0019-exam-practice-content-and-results.md"), /exam/i);
  assert.match(read("docs/adr/0016-android-app-stack.md"), /0019/);
  assert.match(read("docs/glossary.md"), /Exam practice/);
});

test("#167 AC19 the documentation explains the section and its checks by hand", () => {
  const doc = read(DOC).replace(/\s+/g, " ");
  for (const need of [
    /Exam practice/,
    /Cards/,
    /Knew it/,
    /airplane mode/i,
    /update[^.]*keep[^.]*results|results[^.]*(kept|keeps?)[^.]*update/i,
    /uninstall[^.]*delete[^.]*results|uninstall[^.]*results[^.]*delete/i,
    /links?[^.]*internet/i,
    /make-exam-content\.ts/,
    /-PexamContent/,
  ]) {
    assert.match(doc, need);
  }
});

// ---- #169: Exam practice, quiz in Practice mode ----

const QUIZ_UI = `${UI}/QuizScreens.kt`;

test("#169 AC1 the quiz screens use no relay, HTTP, PC store or key class", () => {
  assert.doesNotMatch(read(QUIZ_UI), NOT_IN_THE_SECTION);
});

test("#169 the quiz has the texts of the requirements", () => {
  const text = allSources()
    .filter((s) => s.file.startsWith(EXAM_CORE) || EXAM_UI.includes(s.file) || s.file === QUIZ_UI)
    .map((s) => s.text)
    .join("\n");
  for (const label of ["Quiz", "Check", "Show answer", "Next", "Review"]) {
    assert.ok(text.includes(`"${label}"`), `no text "${label}" in the sources of the section`);
  }
  assert.ok(text.includes("No question available"), "no text for an empty pool");
  assert.match(text, /No weak skills/i);
});

test("#169 AC13 the documentation describes the quiz and Practice mode", () => {
  const doc = read(DOC).replace(/\s+/g, " ");
  for (const need of [/Quiz/, /Practice mode/, /Show answer/, /Check/]) assert.match(doc, need);
});

// ---- #171: Exam practice, the ordinary quiz questions ----

test("#171 the phone app guide no longer says that the quiz questions are not written", () => {
  const doc = read(DOC).replace(/\s+/g, " ");
  assert.match(doc, /## Exam practice/);
  assert.doesNotMatch(doc, /quiz questions are not written/i);
});

// ---- #170: Exam practice, Exam mode and time limit ----

test("#170 the time limit runs on a clock that counts through sleep", () => {
  const graph = read("phone-app/app/src/main/kotlin/app/headquarters/mobile/AppGraph.kt");
  assert.match(graph, /elapsed\s*=\s*(\{\s*)?SystemClock(::|\.)elapsedRealtime\b/);
  // The wall clock can be changed; uptimeMillis and nanoTime stand still while the phone sleeps.
  // Of java.time only ZoneId is allowed: it reads no clock and shows the dates of the history (#174).
  for (const s of allSources()) {
    if (!/[\\/]core[\\/]exam[\\/]/.test(s.file)) continue;
    const wallClock = /currentTimeMillis|uptimeMillis|nanoTime|java\.time(?!\.ZoneId\b)/;
    assert.doesNotMatch(s.text, wallClock, s.file);
  }
});

test("#170 the quiz screen looks at the clock by itself", () => {
  const screens = read(`${UI}/QuizScreens.kt`);
  assert.match(screens, /LaunchedEffect/);
  assert.match(screens, /exam(::tick|\.tick\(\))/);
});

test("#170 Exam mode and the time limit have their texts", () => {
  const text = allSources()
    .map((s) => s.text)
    .join("\n");
  for (const label of [
    "Mode",
    "Practice",
    "Exam",
    "Time limit",
    "No time limit",
    "Exam pace",
    "Own minutes",
    "How many minutes",
    "Exam mode: you see the answers and explanations after you finish.",
    "Flag",
    "Remove flag",
    "Back",
    "Next",
    "Overview",
    "Finish",
    "Answered",
    "Unanswered",
    "Flagged",
    "Finish the quiz?",
    "Keep going",
    "Nothing from this quiz is stored.",
    "Time ran out.",
    "Only wrong answers",
    "No wrong answers.",
    "Enter from 1 to 240 minutes.",
    "Not checked in time, so it counts as wrong.",
  ]) {
    assert.ok(text.includes(`"${label}"`), `no text "${label}" in the sources`);
  }
  for (const part of ["Time left: ", "Minutes for this quiz: ", "Unanswered: ", "Flagged: "]) {
    assert.ok(text.includes(part), `no text "${part}" in the sources`);
  }
});

test("#170 AC11 the documentation describes Exam mode, the time limit and a closed app", () => {
  const doc = read(DOC).replace(/\s+/g, " ");
  assert.match(doc, /Exam mode/);
  assert.match(doc, /time limit/i);
  assert.match(doc, /exam pace/i);
  assert.match(doc, /clos(e|es|ed|ing) the app[^.]*\b(lost|loses)\b/i);
});

// ---- #173: Exam practice, mock exam and "Repeat my mistakes" ----

test("#173 the mock exam and Repeat my mistakes have their texts", () => {
  const text = allSources()
    .map((s) => s.text)
    .join("\n");
  for (const label of [
    "Mock exam",
    "Repeat my mistakes",
    "No mock exam yet.",
    "Leave the mock exam?",
    "The questions you have seen are then no longer new. The mock exam stays not taken.",
    "No mistakes to repeat",
  ]) {
    assert.ok(text.includes(`"${label}"`), `no text "${label}" in the sources`);
  }
  assert.ok(text.includes("seen before"), 'no text "seen before" in the sources');
});

test("#173 AC12 the documentation describes the mock exam and Repeat my mistakes", () => {
  const doc = read(DOC).replace(/\s+/g, " ");
  for (const need of [
    /Mock exam/,
    /70 questions/,
    /120 minutes/,
    /seen before/,
    /no longer new/,
    /Repeat my mistakes/,
    /No mistakes to repeat/,
  ]) {
    assert.match(doc, need);
  }
});

// ---- #117: self-update ----

const BACKGROUND =
  /\bWorkManager\b|\bandroidx\.work\b|\bJobScheduler\b|\bAlarmManager\b|UPDATE_PACKAGES_WITHOUT_USER_ACTION/;

test("#117 criterion 4: nothing can check or install in the background", () => {
  const files = [...allSources(), { file: "AndroidManifest.xml", text: manifest() }];
  for (const s of files) assert.doesNotMatch(s.text, BACKGROUND, s.file);
  for (const bad of ["import androidx.work.WorkManager", "AlarmManager"]) assert.match(bad, BACKGROUND);
});

test("#117 criterion 4: Android is asked to show its own window for each install", () => {
  assert.match(appText(), /USER_ACTION_REQUIRED/);
});

test("#117 the screen and the model have the texts of the requirements", () => {
  const text = allSources()
    .map((s) => s.text)
    .join("\n");
  for (const label of ["Check for update", "Update", "Cancel"]) {
    assert.ok(text.includes(`"${label}"`), `no text "${label}" in the sources`);
  }
});

test("#117 criterion 9: the documentation describes publishing, the permission and the signing key", () => {
  const doc = read(DOC).replace(/\s+/g, " ");
  for (const need of [
    "publish-app.ts",
    "Check for update",
    "Allow from this source",
    "debug.keystore",
    "private copy",
    "### 25.",
  ]) {
    assert.ok(doc.includes(need), `${DOC} does not mention "${need}"`);
  }
  assert.ok(read("docs/channel-autostart.md").includes("HQ_RELAY_APP"), "HQ_RELAY_APP is not listed");
});

const KEY_OR_APK = /\.(apk|aab|jks|keystore|p12|pfx)$/i;

test("#117 criterion 9: no key or APK is in the repository, and an APK is ignored anywhere", () => {
  const tracked = git("ls-files", "-z").split("\0");
  assert.deepEqual(
    tracked.filter((f) => KEY_OR_APK.test(f)),
    [],
  );
  for (const f of ["app.apk", "tools/channel/x.apk", "phone-app/x.apk", "phone-app/app/x.apk"]) {
    assert.doesNotThrow(() => git("check-ignore", "-q", "--no-index", f), `not ignored: ${f}`);
  }
});

test("#117 criterion 9: the decisions are written down", () => {
  assert.match(read("docs/adr/0014-phone-channel-relay.md"), /#117/);
  assert.match(read("docs/adr/0016-android-app-stack.md"), /REQUEST_INSTALL_PACKAGES/);
});

// ---- #116: notification service ----

const APP = "phone-app/app/src/main/kotlin/app/headquarters/mobile";
const NOTIFY_FILES = [
  `${CORE}/NotifyRules.kt`,
  `${CORE}/NotifyStore.kt`,
  `${CORE}/NotifyModel.kt`,
  `${CORE}/NetworkWatch.kt`,
  `${APP}/NotifyService.kt`,
  `${APP}/StartReceiver.kt`,
  `${APP}/AndroidNotices.kt`,
  `${UI}/NotifySection.kt`,
];
const NOT_FOR_NOTIFICATIONS =
  /\bRelayWriter\b|\bWriteModel\b|\bWriteRequest\b|\bWriteCodeVault\b|\bFingerprintVault\b|\bpost\(\s*pc\.address|\.starter\(|\bSessionsModel\b|\bUpdateModel\b/;

test("#116 the notification files only read: no writer, write code, session list or update check", () => {
  for (const file of NOTIFY_FILES) assert.doesNotMatch(read(file), NOT_FOR_NOTIFICATIONS, file);
  for (const bad of ["val w: RelayWriter", "relay.starter(a, k)", "vault: WriteCodeVault"]) {
    assert.match(bad, NOT_FOR_NOTIFICATIONS);
  }
});

test("#116 the service starts in the foreground, the receiver checks the action, intents are immutable", () => {
  assert.match(read(`${APP}/NotifyService.kt`), /startForeground\(/);
  assert.match(read(`${APP}/NotifyService.kt`), /START_STICKY/);
  assert.match(read(`${APP}/NotifyService.kt`), /PARTIAL_WAKE_LOCK/);
  const receiver = read(`${APP}/StartReceiver.kt`);
  assert.match(receiver, /ACTION_BOOT_COMPLETED/);
  assert.match(receiver, /ACTION_MY_PACKAGE_REPLACED/);
  assert.match(receiver, /startIfWanted\(\)/);
  const notices = read(`${APP}/AndroidNotices.kt`);
  assert.match(notices, /FLAG_IMMUTABLE/);
  assert.match(notices, /VISIBILITY_SECRET/);
  assert.match(notices, /VISIBILITY_PRIVATE/);
  assert.match(read(`${APP}/MainActivity.kt`), /openFromNotification\(/);
  assert.match(read(`${APP}/MainActivity.kt`), /onNewIntent/);
});

test("#116 the read keys can be used while the phone is locked", () => {
  assert.doesNotMatch(appText(), /setUnlockedDeviceRequired\(\s*true|createDeviceProtectedStorageContext/);
});

test("#116 the screens and notifications have the texts of the requirements", () => {
  const text = allSources()
    .map((s) => s.text)
    .join("\n");
  for (const label of ["Notifications", "Show message text on the lock screen", "Allow", "Not now"]) {
    assert.ok(text.includes(`"${label}"`), `no text "${label}" in the sources`);
  }
  for (const part of [
    "Allow the app to run without battery limits so questions arrive on time",
    "Notifications are blocked",
    "Battery optimisation is on: notifications may be late",
    "A session asks you something",
    "questions waiting",
    "key rejected. Open the app.",
    "Questions",
    "Connection",
  ]) {
    assert.ok(text.includes(part), `no text "${part}" in the sources`);
  }
});

test("#116 AC13 the documentation explains notifications, their limits and the checks by hand", () => {
  const doc = read(DOC).replace(/\s+/g, " ");
  assert.doesNotMatch(doc, /It does not notify you/);
  for (const need of [
    /## Notifications/,
    /force stop/i,
    /battery sav/i,
    /Restricted/,
    /Tailscale/,
    /lock screen/i,
    /notify\.json|which questions (were|have been) notified|ids? of the notified/i,
    /### 26\./,
    /restart(ing)? (the|your) phone|reboot/i,
    /30 minutes/,
    /24 hours/,
    /2 minutes/,
    /battery use/i,
    /logcat/,
  ]) {
    assert.match(doc, need);
  }
});
