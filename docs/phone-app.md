# Headquarters mobile (the phone app)

An Android app that connects to the channel relay on each of your PCs. It shows whether each PC can
be reached and keeps each write code behind your fingerprint. Reading and answering messages comes
in a later step (#115). The code is in `phone-app/`; the decisions behind it are in
[ADR 0016](adr/0016-android-app-stack.md).

Names below in `<...>` are placeholders. Write real names and keys only on your own devices, never
in this repository.

## What you need

- A phone with Android 11 or newer, a fingerprint set up, and the Tailscale app signed in.
- On each PC: the relay running with its keys, and `tailscale serve` in front of it
  ([channel-autostart.md](channel-autostart.md), [channel-tailscale.md](channel-tailscale.md)).
- On the PC that builds the app:

| Tool | Version |
|---|---|
| Java (Eclipse Temurin) | JDK 21 |
| Android SDK platform | 37.1 (`platforms;android-37.1`) |
| Android SDK build-tools | 36.0.0 (`build-tools;36.0.0`) |
| Android SDK platform-tools (contains `adb`) | current |
| Gradle | Gradle 9.8.1, downloaded by the build itself |

This PC already has these. On a new PC, install the JDK and the Android command-line tools, then:

1. Set the user variable `JAVA_HOME` to the folder of the JDK.
2. In the command-line tools folder, run
   `sdkmanager "platforms;android-37.1" "build-tools;36.0.0" "platform-tools"`
   and `sdkmanager --licenses`.
3. Tell the build where the SDK is: create the file `phone-app/local.properties` with one line,
   `sdk.dir=<folder of the SDK, written with forward slashes>`. The file stays on your PC; Git
   ignores it. (The variable `ANDROID_HOME` does the same.)

## Build the app on this PC

1. Open a **new** PowerShell window in the repository folder.
   How to check: `echo $env:JAVA_HOME` prints a folder that ends in `jdk-21`.
2. Go into the app's folder: `cd phone-app`.
3. Build: `.\gradlew.bat assembleDebug`. The first build downloads Gradle and libraries and takes a
   few minutes.
   How to check: the last lines say `BUILD SUCCESSFUL`.
4. The app is now the file `phone-app\app\build\outputs\apk\debug\app-debug.apk`.

To run the app's automatic tests: `.\gradlew.bat :core:test`. Do not run it at the same time as
`npm run check`; a test that measures time can then fail.

## Put it on the phone

Use one of the two ways.

**By copying the file**

1. Connect the phone to the PC with a USB cable. On the phone, choose "File transfer".
2. Copy `app-debug.apk` into the phone's "Download" folder.
3. On the phone, open the "Files" app, go to "Downloads" and tap the file.
4. Android asks you to allow installing apps from "Files". Allow it, go back and tap "Install". If
   Play Protect asks about an unknown app, choose to install it anyway.
   How to check: "Headquarters mobile" is among your apps and opens.
5. Afterwards you can switch "Install unknown apps" for "Files" off again.

**With adb (a cable and one command)**

1. On the phone: Settings, About phone, tap "Build number" seven times. Then in Settings, Developer
   options, switch on "USB debugging".
2. Connect the cable and accept the question on the phone.
3. `adb` is not on the PATH, so give its full path. `<SDK folder>` is the folder of the Android SDK,
   the one named in `phone-app\local.properties`. In PowerShell, run
   `& "<SDK folder>\platform-tools\adb.exe" devices`.
   How to check: one line ends in `device`.
4. Run `& "<SDK folder>\platform-tools\adb.exe" install -r app-debug.apk` (with the full path to the
   file).
   How to check: it prints `Success`.
5. Switch "USB debugging" off again.

## Updating, and keeping your stored PCs

- **Installing a newer build made on the same PC keeps your stored PCs and keys.** Build again and
  install over the old app, in either way above. Do not uninstall first.
- **Uninstalling deletes everything** the app stored: all PCs and all keys.
- Android only accepts an update that carries the same signature. The signature comes from the file
  `debug.keystore` in the `.android` folder of your user folder (`%USERPROFILE%\.android`), which
  the first build creates. Keep a private copy of it, and never put it into the repository. If it is
  lost, or you build on another PC without a copy of it, the phone says "App not installed": you
  then have to uninstall once and enter your PCs again.
- A build with a lower version number does not install over a newer one.
- **The CI build is a different app.** GitHub builds the app too (pull request, "Checks", "Phone
  app", "Artifacts", `headquarters-mobile-ci`; kept for 7 days). It is called "Headquarters mobile
  CI", installs next to your app and has its own empty list. Every CI build has a new signature, so
  uninstall the previous CI app before installing a newer one. Use it only to try something out.

## Add a PC

**On the PC** (once per PC)

1. Make the keys, if you have not yet: `node tools/channel/relay-server.ts --make-keys`. It prints
   the read key and the write code once. They are also in the file
   `%USERPROFILE%\.headquarters\channel\relay-keys.json` on that PC.
2. Find the address: `tailscale serve status` shows `https://<machine>.<tailnet>.ts.net`
   (see [channel-tailscale.md](channel-tailscale.md)).

**On the phone**

1. Make sure Tailscale is on.
2. Open the app. The first time it says "No PCs yet".
3. Tap "Add PC" and fill in:
   - "Name": your own word for this PC, for example "Desk" (at most 40 characters).
   - "Address (https://...)": the address from step 2 above, with nothing after it.
   - "Read key": from the PC.
   - "Write code (optional)": from the PC. Leave it empty if the phone should only read; the PC then
     shows "No write code".
4. Tap "Save". With a write code, touch the fingerprint sensor when asked.
   How to check: you are back at the list and the PC shows "connected".

Do not send the keys to yourself by e-mail or chat. Type them in, or paste them from a password
manager that you already use on both devices. The app never shows a stored key again.

To change a PC, tap it, edit what you need and tap "Save". An empty "Read key" or "Write code
(optional)" keeps the stored one. To delete it, tap "Remove PC" and confirm.

## What the status of a PC means

The app asks each PC when the list appears, when you come back to the app and when you tap "Check
connection".

| Shown | Meaning | What to do |
|---|---|---|
| connected | The relay answered and accepted the read key. | Nothing. |
| offline | No answer within 10 seconds: the PC is off or asleep, Tailscale is off, or the address is misspelt. | Check the PC, Tailscale on both devices, and the address. |
| key rejected | The read key is wrong. | Tap the PC, enter the read key again, save. |
| locked, try again in N minutes | The relay locks itself after 5 wrong keys within 10 minutes. | Wait. |
| certificate error | The address does not have a certificate the phone trusts. The app sends nothing there, and there is no way to continue anyway. | Check the address. |
| not a channel relay | Something answered, but not the channel relay. This is also shown when the PC is on but its relay is stopped, because `tailscale serve` then answers with error 502. | Start the relay, or check the address. |

After "key rejected" or "locked, try again in N minutes" the app does not ask that PC again by
itself. "Check connection" always asks once.

## Check write code

Open a PC, tap "Check write code" and touch the sensor. The app sends one request that changes
nothing on the PC and shows "Write code accepted" or "Write code rejected" (or one of the statuses
above).

The button cannot be tapped while you have typed a key that is not saved yet, because the check uses
the stored one. While the check runs, the app shows "Checking the write code...".

If your phone's face unlock is rated as strong as a fingerprint by Android, the same window may
accept your face. A PIN or pattern is never accepted.

## Checks by hand

Do these once on your phone, with at least one PC set up.

### 1. Install and update (criterion 2)

1. Install the app as described above and open it.
   Expected: it starts and says "No PCs yet" with the button "Add PC".
2. Add a PC, then install the same or a newer build over it.
   Expected: the PC is still there.

### 2. PCs (criteria 3 and 4)

1. Add your PC, then a second one (for example the test page from check 3).
   Expected: both are listed, each with a status; one does not wait for the other.
2. Add a PC without a write code. Expected: it shows "No write code".
3. Close the app (swipe it away from the recent apps) and open it again.
   Expected: all PCs are still there.
4. Tap a PC, change its name, tap "Save". Expected: the new name is listed.
5. Tap a PC, tap "Remove PC", then "Cancel". Expected: the PC is still there.
6. Tap "Remove PC" again and confirm. Expected: it is gone.
7. Tap "Add PC", type `http://<machine>` as the address and something short as the read key, and
   save. Expected: a message at each wrong field; nothing is saved.
8. Paste an address with a space before it, then save with correct values. Expected: it is accepted.

### 3. Bad certificate (criterion 7)

1. Tap "Add PC". Name "Bad certificate", address `https://expired.badssl.com`, read key: any 20
   letters, write code empty. Save.
   Expected: the PC shows "certificate error", and nowhere is there a button to continue anyway.
2. Remove that PC again.

### 4. Stored keys and the fingerprint (criterion 8)

1. Open a PC with a write code. Expected: both key fields are empty; the stored keys are not shown.
2. Type into "Read key". Expected: only dots are shown, and the phone does not offer to save what
   you type as a password. Tap "Cancel".
3. Tap "Check write code". Expected: the window asks for the fingerprint and offers "Cancel", with
   no button for a PIN or pattern.
4. Touch the sensor with a finger that is not set up. Expected: the window stays open and nothing
   happens on the PC.

### 5. Check write code (criteria 10 and 11)

Keep the relay's log of that PC at hand:
`%USERPROFILE%\.headquarters\channel\relay.log` (if you started the relay in a terminal, the lines
appear there). Each request is one line; a write shows as `POST /delete`.

1. Tap "Check write code" and then "Cancel" in the window.
   Expected: "Cancelled. Nothing was sent.", and the log has no new `POST` line.
2. Tap "Check write code" and use your fingerprint.
   Expected: "Write code accepted", and one new line `POST /delete 404`. The 404 is correct: the app
   asks to delete a message that cannot exist.
3. Tap "Check write code" again. Expected: the phone asks for the fingerprint again.
4. Type a wrong write code of at least 16 characters, save with your fingerprint, then tap "Check
   write code". Expected: "Write code rejected". Do this once only: 5 wrong tries lock the relay for
   10 minutes.
5. Enter the right write code again and save.
6. Tap "Check write code" and, while the window is open, turn the phone. Then use your fingerprint
   or tap "Cancel".
   Expected: no crash, and the log has no new `POST` line unless you used your fingerprint.
7. Tap "Check write code" and, while the window is open, press Home. Then go back to the app.
   Expected: no crash, and no new `POST` line.

### 6. Fingerprint missing or changed (criterion 12)

1. In the phone's settings, add another fingerprint.
2. In the app, open a PC with a write code and tap "Check write code".
   Expected: "Enter the write code again", no crash, and the PC and its status are still there.
3. Enter the write code again and save. Expected: "Check write code" works.
4. In the phone's settings, remove all fingerprints (and face unlock, if set up).
5. In the app, tap "Add PC", fill everything including a write code and save.
   Expected: a message that you have to set up a fingerprint; nothing is saved.
6. Clear the write code field and save. Expected: the PC is saved and shows its status.
7. Set up your fingerprint again, open the first PC and tap "Check write code".
   Expected: "Enter the write code again".

### 7. Nothing private in the phone's log (criterion 9, optional)

1. Give the PC an unusual name in the app, for example "Zq7Desk", so that the search finds no
   unrelated lines.
2. With "USB debugging" on, run `& "<SDK folder>\platform-tools\adb.exe" logcat -c` (`<SDK folder>` as
   under "With adb"). Then use the app: check the connection and the write code.
3. Run
   `& "<SDK folder>\platform-tools\adb.exe" logcat -d | Select-String -CaseSensitive -SimpleMatch "<the first 8 characters of your read key>"`,
   and the same for the write code, the PC's name and its address.
   Expected: no lines.
4. Switch "USB debugging" off.
