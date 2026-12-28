# ADR 0016: Android app stack (`phone-app/`)

- Status: Proposed in the pull request of #114; accepted with it. The owner approved the runtime
  libraries (section 2) and strong face unlock (section 4) on #114. Amended in #115 (sections 3 and 4:
  reading messages, see ADR 0017), #138 (sections 3 and 4: answer, new message, delete), #139
  (sections 3 and 4: sessions) and #117 (sections 4, 5 and 8: self-update).
- Date: 2026-12-22
- Issues: #114, epic #109; used by #115 (threads), #138 (writing), #116 (notifications), #117 (self-update)
- Elaborates: D22 (read key, write code behind the fingerprint), D23 (Kotlin for Android as a second
  stack with its own ADR), D27 (`phone-app/`), ADR 0014 (the relay). ADR 0001 stays in force for
  everything outside `phone-app/`; its update policy also applies here (section 7).

## Context

The owner's phone talks to one relay per PC. The app holds a read key and a write code per PC; a
write must be impossible without a fingerprint. The repository is public, so no signing key, address
or key may be in it. The team has no Android device: whatever can be proven without one must be
testable on a plain JVM. ADR 0001's rule holds: few, well-known dependencies.

## Decision

### 1. Pinned versions

Checked on 2026-12-22 against the publishers' own pages and repositories (Google Maven, Maven
Central, services.gradle.org, Adoptium, the Android SDK repository list). Every item was at least 7
days old.

| Item | Version | Published |
|---|---|---|
| JDK (Eclipse Temurin) | 21 LTS, locally 21.0.13.1+2 | 2026-11-20 |
| Gradle (wrapper, `-bin`) | 9.8.1 | 2026-10-07 |
| Android Gradle Plugin (AGP) | 9.4.1 | 2026-09-18 |
| Kotlin, with its Compose and serialization plugins | 2.5.0 | 2026-12-02 |
| Android SDK platform (`compileSdk`) | 37.1 (`platforms;android-37.1`) | 2026-07-01 |
| Android SDK build-tools | 36.0.0 (default of AGP 9.4) | 2025-03-13 |
| `minSdk` / `targetSdk` | 30 (Android 11) / 36 (Android 16) | |

- **Why not the newest AGP (9.5.3) and Gradle (9.9.x):** Kotlin 2.5.0 documents support for AGP up to
  9.4.1 and Gradle up to 9.8.1. AGP 9.4 needs Gradle 9.6.0 or later and JDK 17 or later. The table is
  the newest set in which every pair is inside the publishers' documented ranges.
- **compileSdk 37.1:** Compose 1.13 is built against 37.1; AGP supports 37.1 from 9.3.1.
- **JDK 21, not 17 or 25:** 17 is the minimum, 21 is an LTS line that all tools here support and that
  the CI runner has. Compiled code targets Java 17.
- **minSdk 30:** the first version where a key can be limited to strong biometrics for each use
  (`setUserAuthenticationParameters(0, AUTH_BIOMETRIC_STRONG)`), so there is one code path.
- **targetSdk 36, not 37:** from 37 on, Android asks for a "local network" permission; whether Tailscale
  addresses count as local is not documented. The app is not in the Play store, so nothing
  forces 37. Raising it needs a test on the phone.

### 2. Libraries

| Library | Version | Why it earns its place |
|---|---|---|
| `androidx.compose:compose-bom`, with `material3` and `ui` | 2026.12.00 (Compose 1.13.1, Material 1.5.0) | The screens. The alternative, XML views, is more code per screen and a second language to review. |
| `androidx.activity:activity-compose` | 1.13.0 | Connects Compose to the activity and the back gesture. 1.13.1 is younger than 7 days. |
| `com.squareup.okhttp3:okhttp` | 5.5.1 | One HTTP client that behaves the same in JVM tests and on the phone, with no redirects and no silent repeats. The built-in `HttpURLConnection` has a different implementation on each, and may repeat a failed request by itself, so tests would prove little. |
| `org.jetbrains.kotlinx:kotlinx-coroutines-core` | 1.11.0 | Checks PCs side by side, waits for the fingerprint; Compose already brings it. |
| `org.jetbrains.kotlinx:kotlinx-serialization-json` | 1.13.0 | Strict JSON for relay answers and the stored list. Android's own `org.json` is only a stub in JVM tests. |
| Tests only: `junit:junit` 4.13.2, `kotlinx-coroutines-test` 1.11.0 | | Test runner; virtual time. |

Not used: `androidx.security:security-crypto` (deprecated by Google in favour of the Android Keystore),
`androidx.biometric` (at minSdk 30 the platform's `BiometricPrompt` does the job), a navigation,
dependency-injection, logging or database library, MockWebServer (the JDK's `HttpsServer` is enough),
Robolectric (large downloads at test time that dependency verification does not cover).

### 3. Modules and the single write path

- `:core`: a plain Kotlin/JVM library without Android. All rules live here: input checks, the
  stored list, relay client, status mapping, the write path, screen state and texts.
- `:app`: thin Android shell: Compose screens, Keystore, fingerprint prompt, manifest.

A write can happen in one place only, `RelayWriter.send(pcId, request)` in `:core`. This is enforced by the
compiler, not by agreement:

1. The HTTP client class is `internal` to `:core`, and OkHttp is an `implementation` dependency of
   `:core`, so `:app` cannot call either.
2. `WriteRequest` is a sealed type in `:core`: check the write code, answer, new message, delete (#138),
   start, stop and Start fresh of a session (#139). A new kind of write is a new subtype.
3. A decrypted write code travels as `Secret`. `:app` can create one, but only `:core` can read it.
4. `RelayWriter` asks the vault for the code on every call and keeps nothing; there is no function that
   takes a write code from a caller.

A repository test also fails when `:app` uses another network API (`java.net`, sockets, WebView).

Rules for every write (#138):

5. **Last look.** The caller of `send` passes a check that runs after the fingerprint and directly before the
   request, with nothing in between that can wait. If the reason for the write is gone (question answered or
   deleted, app left), nothing is sent. Up to this check a write can be given up; after it, it is never cancelled by the app.
6. **Sure or not sure.** "Nothing was sent" is said only when the body was not started, or when the relay
   itself refused (400, 401, 403, 404, 409, 413, 429, 503). Everything else after
   the start of the body (no answer, broken connection, 500, any unexpected answer) is "not sure it arrived".
7. **Done** is shown only after 200 or 201 with the expected id. A write is never repeated by the app.
8. The screens write through two classes: `WriteModel` for messages and `SessionsModel` for sessions (#139). Each has at
   most one write under way. Typed text is kept in memory only, never in Android's saved state or a file.
9. **One window, not one request (#139).** `RelayWriter` shows one fingerprint window at a time. The request that follows
   does not hold back the next window, because a start can take a minute and the owner may write a message meanwhile.
10. **Start fresh is one write (#139).** The app sends one request and the PC stops and starts (ADR 0018, rules 14 to
    19). The app never sends two requests after one fingerprint.

### 4. Storage and fingerprint

- One JSON file in the app's private no-backup folder, replaced atomically. Names and addresses are
  plain there; keys are AES-256-GCM ciphertext. The PC's id and the kind of secret are
  authenticated with it, so entries cannot be swapped.
- **Also stored per PC:** that the write code was lost, that the relay rejected the read key, and
  until when the relay is locked (`lockedUntil`, milliseconds since 1970). So a restart of the app
  neither forgets the message nor sends a request by itself.
- **Requests:** TLS only, one request at a time per PC for the status, no redirects, no repeats, no
  kept connections, HTTP/1.1 (as in the tests), and directly, without a proxy of the Wi-Fi network.
  The time limit is 10 s. Only `/messages` and the waiting `/events` (#115) may take up to 60 s in total;
  they end after 10 s without data, `/events` after 35 s (the relay waits 25 s). An answer, new message or delete
  (#138) and a stop may take 30 s, because the relay starts a process that may wait for the store; a start may take
  50 s and a Start fresh 75 s (#139), because the PC opens a window. The download of an
  update (#117) may take 30 minutes and ends after 30 s without data. "No repeats" is about
  OkHttp: the sync asks again by its own rules (ADR 0017).
- **Messages (#115):** one encrypted file per PC, see ADR 0017.
- **Read keys:** one Android Keystore key without a fingerprint (reading must work without one).
- **Write codes:** one Keystore key per PC, with `setUserAuthenticationRequired(true)`,
  `setUserAuthenticationParameters(0, AUTH_BIOMETRIC_STRONG)` (one authentication per use, no PIN or
  pattern) and `setInvalidatedByBiometricEnrollment(true)`. The cipher goes into `BiometricPrompt` as its
  `CryptoObject`: the secure hardware, not a screen, decides whether the code can be decrypted. Saving
  a write code also asks for the fingerprint, because encryption uses the same key.
- **Fingerprints changed or all removed:** Android makes the key permanently unusable. The app then
  deletes that key and its ciphertext and shows "Enter the write code again"; the read key and the PC
  stay. With no fingerprint enrolled, a write code cannot be saved.
- **Other key errors:** after a successful fingerprint, the stored write code is deleted only when it
  can never be read: the decryption check fails (`AEADBadTagException`), the key is invalidated or the
  key is gone. Any other error keeps it, and nothing is sent.
- **A key that cannot be loaded or used any more** (`UnrecoverableKeyException`, or
  `InvalidKeyException` twice in a row) is replaced at the next save. For the shared read key this makes
  the read keys of the other PCs unreadable; they show "Enter the read key again".
- **Limit:** Android has no way to ask for "fingerprint only". On a phone whose face unlock is rated
  "strong" (Class 3), the system may accept the face too. The only fingerprint-only interface
  (`FingerprintManager`) is deprecated. The owner accepted this on #114: a fingerprint or a face of
  that strength, never a PIN or pattern.
- `allowBackup="false"` plus data extraction rules that exclude everything, because phone-to-phone
  transfer has its own rules.
- **Exam practice (#167):** results in the same no-backup folder, unencrypted; see ADR 0019.
- **A downloaded update (#117):** in the folder `app-update` of the same no-backup folder, only until it is
  handed to Android or refused; leftovers are deleted at the start of the app.

### 5. Signing

| Option | For | Against |
|---|---|---|
| A. Commit a debug key | Same signature everywhere | A signing key in a public repository: anyone could build an "update". |
| B. Signing key as a GitHub secret | CI builds install as updates | The key leaves the PC, any workflow on a branch can read it, and it is a repository setting. |
| C. Install the build made on the PC; the CI build is a separate app | No key leaves the PC; nothing to set up | The build must be made on the PC that holds the key. |

**Decision: C.** The Android tools create `debug.keystore` in the user profile (`.android` folder) at the
first build and reuse it for 30 years, so every build from this PC installs over the last one and
keeps the stored keys. The CI build gets a new key each run; it is built with `-PciBuild`, which adds
`.ci` to the application ID and "CI" to the name. It installs next to the real app and can never
force it to be uninstalled. If the key file is lost, or another PC builds without a copy
of it, one uninstall and re-entry is needed. The self-update (section 8) uses this key too.

The build is not debuggable (`isDebuggable = false` on the `debug` type), so a connected PC cannot read the
app's private files or attach a debugger.

Application ID: `app.headquarters.mobile`. Name under the icon: "Headquarters mobile" (D29).

### 6. Supply chain in a public repository

- `gradle-wrapper.jar` is committed, as Gradle recommends. CI compares its SHA-256 with Gradle's published value
  before running it, and a repository test does the same:
  `3b8a25775a69158b5ad2b1d17a80a88dc7b40a352a73eb27d06c612a7ce68e98`.
- `distributionSha256Sum` pins the Gradle download:
  `dce76f55f8e251a3a1f130eb120f30b3d271de2b76c9b0729d316b5a1b6dc01f`.
- `gradle/verification-metadata.xml` lists the SHA-256 of every plugin and library; an unlisted or changed
  file stops the build. It covers Windows and Linux (`aapt2` differs per system).
- Exact versions only, in `gradle/libs.versions.toml`. Repositories: Google Maven and Maven Central only.
- Gradle may not download a JDK or SDK parts by itself (both switched off in `gradle.properties`).

### 7. CI and updates

A separate workflow, `phone-app.yml`, runs on `pull_request` only, with a read-only token and no secrets, only when
`phone-app/**` or the workflow changes, and not for pull requests from forks. It builds, tests and
offers the CI APK for 7 days. The monthly update issue (ADR 0001, section 9) covers this stack as well; AGP,
Gradle and Kotlin move together, only within the documented ranges.

### 8. Self-update (#117)

The app gets a newer version of itself from the relay (ADR 0014, rules 36 to 41) and hands it to Android.

| Option for handing it over | For | Against |
|---|---|---|
| A. Open the file with Android's installer (`ACTION_VIEW`) | Few lines | Needs a content provider to share the file (a library class or our own); no word about the result; the file can change after the check. |
| B. `PackageInstaller` session | Platform API, no library and nothing shared; Android gets its own copy; the result comes back | More code: a session and a receiver. |

**Decision: B.**

1. **Permission `REQUEST_INSTALL_PACKAGES`.** It only allows the app to ask. Android also wants "Allow from this source"
   once, and its own window every time (`USER_ACTION_REQUIRED` from Android 12 on). The app never asks for
   the permission to update without that window (`UPDATE_PACKAGES_WITHOUT_USER_ACTION`).
2. **Only by tapping.** Asking the PCs needs a tap on "Check for update", the download a tap on "Update". There is no
   timer, no background work and no check at the start of the app.
3. **Checks before Android gets the file**, all decided in `:core`: size and SHA-256 as stated by the PC; then, read
   from the file itself, the application ID of the running app and a higher version code. A file that fails is deleted.
4. **The signature** is checked by Android, not by the app: an APK with another key is refused and the installed app and
   its data stay.
5. **A PC is asked only while it is connected**, so an update check never adds wrong keys to the lockout.
6. **The result** comes to a receiver that is not exported, through a mutable `PendingIntent` that names this receiver
   (Android has to add the result, so it cannot be immutable). It accepts only the session under way.
7. **Sessions** left over are given up at the next "Update", not at the start of the app: Android may end the app while
   the owner allows installing, and that install must go on.
8. A CI build finds no update: its application ID differs.

## Consequences

- Almost every rule is tested without a phone. Keystore, fingerprint prompt, layout and
  installation are checked by hand on the phone.
- #115, #116 and #138 add their relay calls in `:core`; a write that skips the fingerprint does not compile.
- The first version with the self-update has to be installed by cable or file once more.
- The build machine needs a JDK, the Android SDK and about 300 MB of first-build downloads; Android Studio
  is not needed.
- `.gitignore` ignores folders named `data`, `dist` and `coverage` everywhere, so no Kotlin package may
  have one of these names.
- The drift check compares `phone-app/` build files, `:core`'s public interface and `phone-app.yml` with this ADR.
