# Headquarters mobile (the phone app)

An Android app that connects to the channel relay on each of your PCs. It shows your message threads,
lets you read them, answer questions, write new messages and delete messages, notifies you when a
session asks something, starts and stops
sessions on a PC, shows whether each PC can be reached, and keeps each write code behind your
fingerprint. The code is in `phone-app/`; the decisions behind it are in [ADR 0016](adr/0016-android-app-stack.md) and
[ADR 0017](adr/0017-phone-message-sync-and-cache.md) and, for notifications,
[ADR 0020](adr/0020-phone-notification-service.md).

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

## Update the app from your PC

The app can fetch a newer version of itself from a PC's relay, so you need no cable. Only the PC that
holds your signing key can make such a version (see above). The first version with this function has to
be installed by cable or file once more.

**Keep a private copy of the signing key** (`%USERPROFILE%\.android\debug.keystore`), outside the
repository, for example on a USB stick that stays with you. Without it, no later build can update the
app on your phone.

**On the PC**

1. Restart the relay once after you got this function: `node tools/channel/autostart.ts uninstall`, then
   `node tools/channel/autostart.ts install` (see [channel-autostart.md](channel-autostart.md)). Later
   versions need no restart.
   How to check: `uninstall` says "Relay stopped.", `install` says "Task registered, relay started", and
   after a few seconds `node tools/channel/autostart.ts status` shows two "yes". If `install` says "A relay
   already answers", the old relay is still running (for example one you started by hand in a window):
   stop it there and run `install` again.
2. Build the newer version: in `phone-app`, run `.\gradlew.bat assembleDebug`.
3. Publish it: in the repository folder, run `node tools/channel/publish-app.ts`.
   How to check: it prints `Published version <version> ...`.

The script copies the app to `<home>\.headquarters\channel\app`, outside the repository (or to the folder
in `HQ_RELAY_APP`, which the relay needs to have too). It refuses the CI build. Do this on each PC that
builds the app; a PC that never publishes simply has nothing to offer.

**On the phone**

1. Open "PCs". Below the list you see "Version" with the number you have.
2. Tap "Check for update". The app asks every PC that is connected and takes the highest version.
   Nothing is checked or downloaded without your tap.
3. Tap "Update". The app downloads the file, checks that it arrived undamaged and is a newer version of
   this app, and hands it to Android. "Cancel" stops the download.
4. The first time, Android asks to allow installing from this app: switch on "Allow from this source"
   and go back. If the app closes there, open it and tap "Check for update" and "Update" again.
5. Confirm in Android's install window. Your PCs, keys and Exam practice results stay. Open the app
   again.

## Publish by itself

A PC can publish a merged change of the app by itself, so you never build or publish by hand. Use it
only on the PC that holds your own signing key: a PC with another key would publish a version your phone
refuses. You need what "What you need" lists, and the relay set up as above.

**Switch it on or off** (in the repository folder; a session can do it for you):

- On: `node tools/phone-app/auto-publish.ts on`. It refuses when there is no signing key.
- Off: `node tools/phone-app/auto-publish.ts off`.

The switch is the file `config/local/app-publish.json`, which stays on your PC.

**When it publishes**

- There is no background task. A Headquarters session publishes what waits at every session start (new,
  resumed or "Start fresh") and after it sees the team's merge of a change in `phone-app/`. So starting a
  session from the phone for Headquarters publishes what is waiting.
- A merge that no session notices waits for the next session.
- It builds exactly what is merged on GitHub, in a folder of its own. Your files are not touched.
- The build takes some minutes. Closing the session or the PC stops it, and a later session builds again.
  It does not start late in the evening before a work day.

**What you see:** a message in "Messages" with the version number, or with the reason when it failed and
what to do. The version published before stays offered.

**The last result:** `node tools/phone-app/auto-publish.ts status`. The full output of the last build is in
`<home>\.headquarters\app-build\last-build.log`.

The two commands by hand (build, then `node tools/channel/publish-app.ts`) still work as before.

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

The app starts on "Messages". The list of PCs is behind the button "PCs"; "Messages" or the back
button returns.

To change a PC, tap it in that list, edit what you need and tap "Save". An empty "Read key" or "Write code
(optional)" keeps the stored one. To delete it, tap "Remove PC" and confirm; its stored keys and messages are deleted from the phone.

## Messages

The start screen "Messages" has one row for each thread: all messages of one PC with the same session
name. Names are compared without case, extra spaces and a last part in brackets, so
"Project C (phone)" and "project c" are one thread. Messages without a session name are in "Any
session". The same name on two PCs gives two threads. The newest message is on top.

| Shown in a row | Meaning |
|---|---|
| Green dot | A session with this name is listening on that PC right now. It can lag by about half a minute. |
| Question | A question in this thread waits for your answer. |
| old | The PC cannot be read at the moment; you see what was read before. |

Tap a thread to read it: the oldest message is at the top, the newest at the bottom. Your own
messages are on the right ("You"), a session's on the left. A message that a program created is
called "Automated message". "waiting" means no session has taken your message yet, "picked up" that
one has. The choices of an open question are buttons; answers are listed as text. A very long text is
shortened; "Show all" opens the rest.

Text is shown exactly as written; links cannot be tapped.

- **Not sent.** When the last message of a thread goes while you have typed text for it, the thread
  stays at the top with "Not sent: <start of your text>". Tap it to send the text or to delete it.
  The row goes when the field is empty or the text is sent, and becomes a normal row when a message
  arrives in the thread.
- **Refresh** loads everything again from each PC. Messages that the PC has removed as old disappear
  from the phone then, too.
- **A line at the top**, for example "Desk: offline, shown from 2026-01-01 10:15", names a PC that
  cannot be read, with the status from the table below. Its threads stay.
- **Same PC as <name>** in the list of PCs: two entries lead to the same PC. Its messages are listed
  once. Remove or correct one of the two.
- The app reads while it is open on the screen. With "Notifications" on, it also reads while it is
  closed (next section).

## Notifications

The app can tell you when a session asks something, without you opening it. Switch on
**"Notifications"** on the screen "PCs"; it is off until you do. Android then asks whether the app
may notify you, and the app explains why it should run without battery limits ("Allow" or "Not
now"). There is no push service: while notifications are on, the app itself keeps asking your PCs.
It only reads; nothing is ever sent to a PC because of a notification.

- **What you get.** One notification for each open question, with the PC, the session and the start
  of the question. More than 5 new ones at once become one, "<n> questions waiting". Notices, your
  own messages and "session started" or "stopped" never notify. Questions that are already open when
  you switch on are included. A question is not notified for the thread you are looking at.
- **When it goes.** A notification disappears when the question is answered or deleted, not when you
  tap it. One that you swipe away does not come back. A tap opens the thread.
- **Lock screen.** By default a locked phone shows only "A session asks you something", also in place
  of the number of waiting questions. Switch on "Show message text on the lock screen" to see the text
  and the number there. Android's own notification settings may hide more.
- **The ongoing notification** "Waiting for questions" shows each PC, for example
  "Desk: connected · Laptop: offline". Android requires it; it is not shown on the lock screen.
- **A PC that is off** is asked again after 5 seconds, then less often, at most every 5 minutes
  (every minute while the app is open). A change of the network and opening the app ask at once.
- **"<name>: key rejected. Open the app."** The app stops asking that PC until you enter the key
  again or tap "Check connection". After 5 wrong keys a PC locks itself; the app waits for the lock
  to end.
- **Channels.** In Android's settings of the app, "Questions" holds the questions (sound and
  vibration are set there) and "Connection" the ongoing notification.
- **Switching off**, or removing the last PC, ends the service. Switching off also removes the app's
  notifications and forgets which questions were notified, so switching on again notifies every open
  question.

### Limits

- **After a restart of the phone** the service starts again at your first unlock. Before that nothing
  runs. Notifications of questions that were already open do **not** come back after a restart of the
  phone: the question is still marked in the app.
- **Force stop** (in Android's settings), or "Stop" in the list of active apps: nothing runs until you
  open the app again.
- **Battery optimisation.** Without the exemption Android holds the app back while the screen is off,
  and questions arrive late. With the app's battery use set to **"Restricted"** it may not run at all,
  also after a restart.
- **Battery savers of phone makers** can end the service although Android allows it. Look for the
  app in the maker's own battery settings.
- **Many changes at once.** Android drops some updates when an app changes its notifications very
  quickly, so for a moment one can show an older text.
- **Tailscale off** on the phone or the PC: the PC shows as "offline" and nothing arrives from it.
- **Battery use.** The app keeps the phone's processor awake while notifications are on, also at
  night while your PCs are off. Look at Android's battery screen; switch notifications off if it is
  too much. Only when every PC has rejected its key does the app let the phone sleep.

## Answer, new message, delete

Everything that changes something on a PC needs that PC's write code on the phone and asks for your
fingerprint, **once for each message**, and once for each start, stop or "Start fresh". Nothing is shown as done before the PC says so. Nothing is
ever sent a second time by itself.

**In a thread**

- A choice button answers its question with that choice. Text that you have typed stays in the field.
- The line above the field says where your text goes: "Answer to: <start of the question>" or "New
  message to <session>". The newest open question is chosen for you. Tap another open question to
  answer that one, or tap "Send as new message". Once you have started typing, the target does not
  change by itself. If your question is answered or deleted meanwhile, "Send" is switched off and the
  app says why.
- "Delete" on a message asks first, then removes that one message on the PC. For an open question it
  warns: the session waiting for it gets no answer.

**A new message** ("New message" on "Messages")

Choose the PC, then the account: "C (company)", "P (personal)" or "L (local model)", each with a
green dot when a session of it is listening, or "nobody listening". Then, if you like, one of the
listening sessions; with exactly one it is chosen for you, otherwise "Any session". You can send also
when nobody listens: the message is stored on the PC. A PC without the list of listeners shows no
dots.

**When "Send" or a button is switched off**, a line says why: nothing typed, "Too long" (more than
about 100 KB), the PC's status from the table below, "No write code", "Enter the write code again",
or a session name that the PC would not accept.

**What the app says after you send**

| Shown | What happened | What to do |
|---|---|---|
| Sent. | The new message is on the PC. | Nothing. |
| Stored. Nobody is listening now. | The new message is on the PC; no session takes it at the moment. | Start `/listen` on the PC, or wait. |
| Cancelled. Nothing was sent. | You closed the fingerprint window or left the app. | Send again if you want to. |
| Already answered | The question was answered before yours; the app shows who did and what. | Nothing. |
| This message was deleted | The message is gone on the PC. | Nothing. |
| This message takes no answer. | It is not a question (any more). | Send your text as a new message. |
| This message no longer exists on the PC | The PC has removed it. | Nothing. |
| Write code rejected | The stored write code is wrong. | Open the PC and enter it again. Five wrong tries lock the relay for 10 minutes. |
| PC is busy. Nothing was sent. Try again. | The PC could not write it in time. | Send again. |
| The PC did not accept this text. | The relay refused the text. | Change the text. |
| offline, key rejected, locked, certificate error, each with "Nothing was sent." | As in the table below. | As there. |
| Not sure it arrived. Check the thread before you send again. | The connection broke after the app had started to send. | Look at the thread first, so that nothing is sent twice. |

Unless the message was sent, your text stays in the field.

**Limits**

- A session reads the answer to a question only while it waits for it (`relay wait`, part of
  `/listen`). A PC with an old copy of the `/listen` skill, or a wait that has ended (its time ran
  out, or the session was closed), leaves your answer stored on the PC but unread. The phone cannot
  see that.
- What you type is kept in the app's memory only. It is lost when Android ends the app. Text typed
  for a PC is also dropped when you remove that PC or change its address; this includes "New message"
  with that PC chosen.

## Sessions

"Sessions" on "Messages" opens a session on one of your PCs from the phone, so that it is waiting when
you write, and closes it again. Each PC has to be set up for this once
([channel-starter.md](channel-starter.md)).

For each PC the screen lists the sessions that were started from a phone, with project, account, start
time and state. Sessions that you started by hand on the PC are not listed.

| State | Meaning |
|---|---|
| Starting... | The window is open, the session does not listen yet. The screen looks again every 5 seconds, also after a try that failed. |
| Listening. You can write to it. | "Open thread" opens its thread, or "New message" to it while there is none. |
| Not listening right now. It may be working. | It listened before and is busy now. |
| Open on the PC, but not listening. It may be waiting at a question on the PC. | Look at the window on the PC, or stop it. |

- **Start a session:** choose the PC, the project, the account and the model ("Default" or one the PC
  offers), tap "Start" and use your fingerprint. A message that you send while it is starting is picked
  up when it listens.
- **Stop** asks first, then for your fingerprint. The window on the PC closes; unsaved work in it can be
  lost.
- **Start fresh** stops a session and starts a new one with the same project, account and model, to get
  an empty context: one question, one fingerprint. The thread stays the same, and messages still waiting
  in it are picked up by the new session. It cannot be tapped while the session is starting.
- **Refresh** reads the lists again. A list marked "old" is what was read before; its buttons are
  switched off until the PC answers again. While a session is starting you do not have to tap it. A PC
  that is shown as offline, locked or "key rejected" is not asked again every 5 seconds.
- **Back** from a thread or "New message" that you opened here returns to "Sessions", also after you
  have sent the new message. Opened from "Messages", it returns to "Messages".

**What the app says**

| Shown | What happened | What to do |
|---|---|---|
| Starting... A message you send now is picked up when it listens. | The PC opened the session. | Wait for "Listening". |
| Stopped. | The session is closed. | Nothing. |
| Old session stopped. Starting a new one... | "Start fresh" worked. | Wait for "Listening". |
| Not started fresh. The running session was not stopped. | The new start would be refused; the reason follows. | Act on the reason. |
| The old session was stopped, but the new one did not start. | The reason follows. | "Start again" fills in the same choice; tap "Start". |
| Could not stop the session. Nothing new was started. | The PC could not end it. | Look at the PC. |
| This session has already ended, or cannot be stopped from the phone. | It is gone meanwhile. After "Start fresh" the line ends with "Nothing new was started." | Nothing. |
| Starting sessions is not set up on this PC. | No or invalid settings file on the PC. | Set it up. |
| This PC's channel is too old to start sessions. | The relay has no starter. | Update and restart the relay. |
| Update the channel on this PC to use Start fresh. | The relay is older than "Start fresh". | Update and restart the relay. |
| This PC offers nothing to start. | The settings list no project or no account. | Edit the settings file. |
| This choice is no longer offered. Check and try again. | The settings changed meanwhile. | Choose again. |
| A session is already listening for this account on this PC. | One session per account. | Stop it first, or use its thread. |
| A session for this account is already starting. | Another start is under way. | Wait. |
| Too late today: the PC shuts down at <time>. No new sessions. | It is after wrap-up time. | Start it tomorrow. |
| The project folder is missing on the PC. | The listed folder is gone. | Correct the settings file. |
| The PC could not open the session. | The launcher failed. | Look at `starter.log` on the PC. |
| Not sure it worked. Check the list before you try again. | No clear answer came. | Look at the list first. |

The other texts (write code, key, offline, locked, busy, cancelled) are the ones of
[Answer, new message, delete](#answer-new-message-delete).

## Exam practice

Knowledge cards, a quiz, mock exams and a round of your mistakes for two exams. The section needs no PC,
no fingerprint and no internet (only the source links open a web page). All items are practice items written
by the team, not real exam questions. When there is no question for the chosen domains, "Quiz" says "No question
available for this choice."

| Exam | Domains | Mock exam | "Exam pace" for 10 questions |
| --- | --- | --- | --- |
| "Claude Certified Associate - Foundations" | 6 | 70 questions, 120 minutes | 18 minutes |
| "Claude Certified Architect - Foundations" | 5 | 60 questions, 120 minutes | 20 minutes |

The Architect exam has 150 cards, 5 for each of its 30 skills, 60 quiz questions, 2 for each skill, and 2 mock
exams of 60 questions each. "Cards", "Quiz", "Mock exam", "Repeat my mistakes" and "History" work as for the
Associate exam.

**Open it:** on the first screen tap "Exam practice", then, under the heading of the exam (the Associate exam
is first; scroll down for the Architect exam), "Cards", "Quiz", "Mock exam", "Repeat my mistakes" or "History".
Results, the saved round, mocks taken and history are kept per exam.

**Cards**

1. Tick the domains (all are ticked at the start).
2. Choose the number of cards: "All", or "Own number". A smaller number is shared between the ticked domains
   by their weight in the exam. A number above what exists gives all there are, and the screen says so.
3. Tap "Start". Read the front and answer in your head.
4. Tap the card to turn it. You see the answer, the skill and the link to the official page it is based on.
5. Tap "Knew it", "Unsure" or "Didn't know". The next card follows.

At the end you see how many cards got each of the three answers, with percentages, also per domain when you
chose more than one, and the weak skills (less than 70 % "Knew it"). There is no score and no pass or fail
prediction.

Turning the phone or switching to another app keeps the round, the card and its side. Leaving a round asks
first. A card round is not saved: closing the app loses the running round, also when Android ends it in the
background to free memory. The answers you gave stay stored.

**Quiz**

The quiz has two modes. In **Practice mode** (preselected) you see the answer and why right after each
question. In **Exam mode** you see the answers and explanations only after you finish.

**Practice mode**

1. Tick the domains (all are ticked at the start).
2. Choose the number of questions: 10 (preselected), 20, 40 or "Own number". The quiz follows the weights of
   the chosen domains. A number above what exists gives all there are, and a domain with too few is filled up
   by the others; the screen says so. Questions you have not answered before come first. Questions kept for
   the mock exams do not appear.
3. Leave "Mode" on "Practice", choose a time limit if you want one (below) and tap "Start".
   Each question says how many answers to select, one or two. Tick them and tap "Check". With one to select, a
   tap on another answer moves the tick; with two ticked, untick one before you tick another.
4. You see which answers are right, why each one is right or wrong, and the link to the official page. The
   answer can no longer be changed. Tap "Next".
5. If you do not know it, tap "Show answer" instead of "Check": you see the same explanation, and the question
   counts as not correct. A question with two answers is correct only with exactly the two right ones.

At the end you see how many were correct, with the percentage, also per domain when you chose more than one,
and the weak skills (less than 70 % correct). There is no score and no pass or fail prediction. "Review" shows
every question again with your choice and the explanation.

Turning the phone or switching to another app keeps the quiz, your ticks and the explanation. Leaving asks
first. The last result of each question you checked or showed stays stored on the phone. A closed app does not
end the quiz (see "Continue after closing" below).

**Exam mode**

1. Choose the domains and the number of questions as above, then "Exam", a time limit if you want one, and
   "Start".
2. Tick your answers. Nothing says whether they are right. "Next" and "Back" move between the questions
   without an answer too, and you can change any answer until the end. "Flag" marks a question to look at
   again.
3. "Overview" lists all questions as answered or unanswered, and the flagged ones. A question counts as
   answered only with as many ticks as it asks for. Tap a number to go there.
4. Tap "Finish" (on a question or in the overview). The app names how many questions are unanswered and
   flagged, and asks again. A question with fewer ticks than asked for counts as not correct.

The result is the same as in Practice mode. "Review" shows every question with your choice, the right answer,
why each option is right or wrong and the source link; "Only wrong answers" hides the others.

Turning the phone or switching to another app keeps your answers, flags, position and the clock. Leaving asks
first, and then nothing from the quiz is stored: the results are stored only when the quiz ends. A closed app
does not end the quiz (see "Continue after closing" below).

**Mock exam**

A mock exam is a fixed set of questions that ordinary quizzes leave out, so that they are new to you.

1. Tap "Mock exam". The screen names the mock that comes next (1, then 2) and says "70 questions, 120
   minutes, no feedback until the end" for the Associate exam, or "60 questions, 120 minutes, no feedback until
   the end" for the Architect exam. There is nothing to set.
2. Tap "Start". It runs like an Exam mode quiz with these questions in random order, from all domains, and
   with 120 minutes. The clock is the same as under "Time limit" below.
3. The result shows the total, each domain and the weak skills, and "Review" explains every question.

A mock counts as taken when it ends, by "Finish" or because the time ran out. From then on its questions can
also appear in ordinary quizzes. Leaving a running mock asks first: the questions you have seen are then no
longer new, the mock stays not taken, nothing is stored and its questions stay out of ordinary quizzes.
Closing the app is not leaving (see "Continue after closing" below). When both mocks are taken, you can take
either one again; each is marked "seen before".

**Repeat my mistakes**

1. Tap "Repeat my mistakes". "Quiz" and "Cards" each name how many there are to repeat. A question is a
   mistake when its last result was not correct (also after "Show answer", or unanswered at the end). A card
   is one when your last answer was "Unsure" or "Didn't know". Without any, the button cannot be tapped and
   says "No mistakes to repeat". Questions of a mock not yet taken never appear.
2. Tap "Quiz" or "Cards". All mistakes are chosen, in all domains. You can untick domains or choose a smaller
   number. The quiz is in Practice mode unless you choose "Exam".
3. Tap "Start". The order is random.

What you answer right (a card: "Knew it") leaves the list; what you get wrong again stays. Results you gave
in earlier versions of the app count.

**Time limit** (both modes): "No time limit" (preselected), "Exam pace" or "Own minutes" (1 to 240). Exam
pace is the pace of the exam: 120 minutes for its number of questions above, rounded up to whole minutes. The setup shows the
minutes before "Start", and every question shows the time left. The time is real time: it runs on while the
app is in the background or the screen is off, and changing the phone's time or time zone does not change it.
At zero the quiz ends by itself, or when you come back, and the result says "Time ran out.". Unanswered
questions count as not correct; in Practice mode so does a question you had not checked, and checked ones
keep their result. The clock cannot be paused; it also runs while the app is closed.

**Continue after closing**

A running quiz or mock exam is saved after every change. It is still there when Android ended the app, when you
swiped it away, after an update and after a restart of the phone. "Exam practice" then shows "Continue mock
exam 1" (or "Continue quiz") with the question you were on and, with a time limit, the time left.

- "Continue" goes back to that question, with your ticks, flags and explanations.
- "Discard" asks first, and then stores nothing more. A discarded mock stays not taken, but the questions you
  have seen are no longer new.
- "Start" of another quiz or mock of the same exam asks first: "Discard and start" or "Cancel". There is one
  saved round per exam. Card rounds start without asking.
- "Leave" in a running quiz still discards it. "Finish", the last "Next" and the end of the time remove it.
- A saved mock is not taken yet, so its questions stay out of other quizzes and of "Repeat my mistakes".
- If the round cannot be saved, the quiz goes on and the screen says "This round could not be saved.".
- With a time limit the clock runs on while the app is closed. After a restart of the phone, the time the phone
  was off counts too, by the phone's clock; setting the clock back never gives more time than was left at the
  last save. When the time is over the next time you open "Exam practice", you see the result with "Time ran
  out.".
- If an update removed a question of the saved round or changed its answers, the round is discarded and the
  screen says so.

**History**

"History" shows how your results change over time. It lists every domain of the exam with its rounds, the
newest first, each with its date, its kind and the result, for example "8 of 11 (73 %)". "All rounds" lists the
rounds themselves with the total of each. "Back" goes one step back.

- A round is added when a quiz or mock exam ends, by the last "Next", by "Finish" or because the time ran out.
  A quiz continued after the app was closed counts once. Card rounds and left or discarded quizzes are not
  added.
- The kind is "Practice", "Exam", "Mock exam 1" or "Mock exam 2" (with "seen before" when you took it again),
  or "Repeat". "Repeat" rounds hold only mistakes, so they are in "All rounds" only, not under the domains.
- A domain without any round says "No results yet". Rounds you finished before this version are not listed:
  until the first new one the screen says "No history yet. It starts with quizzes and mock exams you finish
  from now on."
- There is no score prediction, average or trend.
- If a round cannot be added, its result is still shown, with "This round could not be added to the history.".
  A history that cannot be read starts empty, and the screen says so; your results and mocks taken stay.

**Report a doubtful question or card**

1. Tap "Report" at the top of a turned card or of an explained Practice question, or beside a question in
   "Review". There is no "Report" while an Exam mode quiz or mock exam runs: use "Flag" and report in "Review".
2. Write a note if you like (at most 500 characters) and tap "Save". **Write nothing private in it**: the note
   is meant to be handed on. The item then shows "Reported"; tap it to change or remove the note. Reporting
   changes no result, and the clock of a timed quiz keeps running.
3. The first screen of "Exam practice" then shows "Reported items (N)". It lists for each report the exam,
   "Question" or "Card", its id, the date and your note, never the text of the question or card.
4. To hand them to the team, tap "Copy all" or "Share" and paste the text into a chat with the team. The text
   has the app version and, per report, the exam, the id, the kind, the date and your note. The app sends
   nothing by itself.
5. When the team has answered, tap "Remove" on each report. Reports stay until you do.

The team checks each item against its official source and answers per id: correct, corrected or removed. An
item whose right answer changes gets a new id. For a mock exam question the team names only the id and the
verdict, never its text or answer, and tells you when a change shows mock content, so that you can merge it
without reading it. Your notes are not copied into the public repository.

**Source links** open in the phone's browser and need internet. Without it the browser shows its own error;
go back to the app and your round or quiz is still there.

**What is stored:** the last answer for each card and the last result (right or not) for each question, with
its time, in the app's private storage that is not part of any backup. Nothing is sent anywhere. An update of
the app keeps the results; uninstalling the app deletes them. A finished mock exam is noted as taken. No screen
lists these last results; "Repeat my mistakes" and "Mock exam" use them. The saved round is kept in the same
place until it ends or you discard it.

For "History", each ended quiz or mock exam is also stored there once: its end time, the kind, whether the time
ran out, and the number of correct and total questions per domain. All rounds are kept; there is no question or
answer text.

## What is stored on the phone

- For each PC: its name, address and keys. The read key is encrypted with an Android Keystore key;
  the write code with a key that needs your fingerprint.
- For each PC: a copy of its newest 2,000 messages and of every open question, so that you can read
  them while the PC is off. The file is encrypted with another Keystore key. Reading needs no
  fingerprint: anyone who can use your unlocked phone can read the messages.
- For notifications: whether they are on and whether the lock screen shows text (`notify.json`), and
  which questions were notified, as ids only (`notified.json`). There is no text, name or address in
  these two files, so they are not encrypted.
- None of this is in a backup or on shared storage, and no message text or key is written to the
  phone's log. Removing a PC, or changing its address, deletes its copy. Uninstalling the app deletes
  everything.
- For "Exam practice": the last results, the saved round of a running quiz or mock exam (which questions,
  your ticks and the clock, no question or answer text) and the history (per ended round the time, the kind and
  the counts per domain) and your reports (per reported item its id, the date and your note). All are in the
  app's private storage, outside any backup. The app sends none of them; reports leave it only when you tap
  "Copy all" or "Share".
- A downloaded update, only until it is handed to Android or refused.

## What the status of a PC means

The app asks each PC when the list of PCs appears, when you come back to that list and when you tap
"Check connection". "Messages" shows the same words in its line at the top.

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
3. Close the app (swipe it away from the recent apps), open it again and tap "PCs".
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

### 8. Messages with test data (#115, criteria 6, 7 and 13)

The test data goes into a **temporary** message store, never into your own. For the test, the phone
reads that store through a second relay on the same PC, with the same keys; your own relay keeps
running, and nothing on the phone has to be typed in again. While this is set up, the phone does not
see your real messages of that PC.

Open three PowerShell windows in the repository folder. In **each** of them run first:

```
$env:HQ_CHANNEL_STORE = "$env:TEMP\hq-scroll-test\store.jsonl"
```

Then check it in **each** window, before you run anything else there and before any test message is
written:

```
$env:HQ_CHANNEL_STORE
```

It must print a path that ends in `\hq-scroll-test\store.jsonl`. If a window prints nothing, run the
first line there again: without the variable, the test messages go into your own message store. The
same holds for a window that you open later.

**If you stop the test half-way**, do steps 9 and 10 all the same: from step 3 until step 9 your
phone reads the test store and gets none of this PC's real messages.

1. Window 1, the second relay: `node tools/channel/relay-server.ts --port 8788`
   How to check: it prints `{"listening":"127.0.0.1:8788"}`.
2. Window 2, the test data. First 500 notices (this takes a minute or two):

   ```
   1..500 | ForEach-Object { node tools/channel/relay.ts send --notice "Scroll test $_" --session "Scroll test" }
   ```

   Then one message of 100 KB with accents, an emoji, a tag and a link (a command line is too short
   for it, and a PowerShell pipe can damage accents, so this line hands the text over itself):

   ```
   node -e "const s=require('node:child_process').spawnSync('node',['tools/channel/relay.ts','inbox','--stdin','--session','Scroll test'],{input:'Scroll test: árvíztűrő tükörfúrógép \u{1F600} https://example.invalid <b>x</b>\n'.repeat(1150),encoding:'utf8'});console.log(s.stdout||s.stderr)"
   ```

3. Point Tailscale at the second relay for the test:
   `tailscale serve --bg --https=443 http://127.0.0.1:8788`
4. On the phone, open the app and tap "Refresh".
   Expected: a thread "Scroll test".
5. Open it. Expected: it starts at the newest message. Scroll to the top and back.
   Expected: smooth, all 500 notices and the long message are there.
6. The long message is shortened. Tap "Show all". Expected: the rest appears and still scrolls
   smoothly. The accents and the emoji are right, `<b>x</b>` is shown as written, and tapping the
   address does nothing.
7. Scroll to the middle of the thread and turn the phone. Then press Home and open the app again.
   Expected: no crash, and you are at the same place. Do the same on "Messages".
8. Window 3, a listener: `node tools/channel/relay.ts listen --session "Scroll test" --timeout 600`
   It takes the long message and ends at once; run the same command again to keep a listener.
   Expected on the phone within half a minute: the long message says "picked up", and the thread has
   a green dot on "Messages".
9. **Put everything back.** `tailscale serve --bg --https=443 http://127.0.0.1:8787` (your relay's
   port, if you changed it), then `node tools/channel/check-tailscale.ts`.
   How to check: it prints `serve on, funnel off`.
10. Stop windows 1 and 3 with Ctrl+C, close all three windows, delete the folder
    `%TEMP%\hq-scroll-test`, and tap "Refresh" on the phone. Expected: your real messages are back and
    "Scroll test" is gone.

### 9. Offline, update and the list (#115)

1. Open "Messages" with your real data. Switch Tailscale off on the phone and tap "Refresh".
   Expected: a line "<name>: offline, shown from <date and time>"; the threads stay, marked "old".
2. Close the app (swipe it away) and open it again. Expected: the same threads are there at once.
3. Switch Tailscale on again. Expected: within a minute the line goes; "Refresh" does it at once.
4. Install the new build over the app you already have (see "Updating"). Expected: your PCs are still
   there, and after a restart with Tailscale off the messages are there, too.

### 10. No message text in the phone's log (#115, criterion 8, optional)

1. With "USB debugging" on, run `& "<SDK folder>\platform-tools\adb.exe" logcat -c`. Then open the
   app, tap "Refresh" and open a thread.
2. Run `& "<SDK folder>\platform-tools\adb.exe" logcat -d | Select-String -SimpleMatch "<a few words from one of your messages>"`.
   Expected: no lines.
3. Switch "USB debugging" off.

### 11. Answer, new message, delete (#138)

Do checks 4 and 5 first: writing relies on the fingerprint and the stored keys. On the PC, have a
`/listen` session running, with the current copy of the skill.

1. On the phone, tap "New message", choose the PC and the account of that session and send a short
   text. Touch the sensor.
   Expected: "Sent.", the thread of the message opens, and the session receives it.
2. Ask the session to send you a question with choices. Tap a choice.
   Expected: the question shows as answered only after the fingerprint, and the session uses the
   answer.
3. Ask it for a question without choices. Type the answer and tap "Send".
   Expected: the same.
4. Send a text with Hungarian accents and an emoji. Expected: it arrives unchanged.
5. Ask for one more question, then tap "Delete" on it.
   Expected: the app asks first and says that the session gets no answer. After "Delete" and your
   fingerprint the message is gone.
6. Optional: with `logcat` as in check 10, search for a few of the words that you sent.
   Expected: no lines.

### 12. Keyboard, turning and leaving (#138)

Keep a question open for these checks, and the relay's log as in check 5.

1. Open its thread and type a long text, holding the phone upright, then sideways.
   Expected: the keyboard covers neither the field nor "Send".
2. Tap "Send" and, while the window is open, turn the phone. Then use your fingerprint.
   Expected: no crash, and the answer is sent once.
3. Ask for another question, type a text, tap "Send" and, while the window is open, press Home. Go
   back to the app.
   Expected: no new `POST` line in the log, and your text is still in the field.
4. Prepare the answer to that question on the PC first (have the session ready to send it), because
   Android closes the fingerprint window by itself after a while ("Cancelled. Nothing was sent.").
   Then tap "Send" and, while the window is open, answer the question on the PC.
   Expected: the window closes by itself and the app says "Already answered"; your text stays.
5. Switch Tailscale off on the phone, go back to "Messages", tap "Refresh" and open the thread again.
   Expected: "Send" is switched off with "offline", and your text stays. Switch Tailscale on again.
6. Open a thread that is longer than the screen, scroll to its end and tap the field, upright and
   sideways. Type until the field has several lines.
   Expected: the end of the newest message stays visible above the field. With a newest message that
   is longer than the visible space, you see its end.
7. In the same thread, close the keyboard, scroll up and tap the field again.
   Expected: the list does not jump to the end.

### 13. Start, Start fresh and stop a session (#139, criteria 8 and 16)

The PC needs its starter set up ([channel-starter.md](channel-starter.md)) and its relay restarted after
the update.

1. On the phone tap "Sessions", then "Start a session". Choose the PC, a project, an account with no
   session listening on that PC and "Default", tap "Start" and touch the sensor.
   Expected: a window opens on the PC, the list shows "Starting..." and then "Listening. You can write
   to it." without a tap.
2. Tap "Open thread" (or "New message") and send "The test word is apple. Do not save it anywhere."
   Wait for the answer.
3. Tap "Back". Expected: "Sessions", not "Messages". Then tap "Start fresh".
   Expected: a question that names the project, the account, the model and the PC.
4. Tap "Start fresh" and touch the sensor (only once).
   Expected: the old window closes, a new one opens, the state reaches "Listening".
5. Tap "Open thread" and send "What was the test word? Do not search for it."
   Expected: the new session answers in the same thread and does not know it.
6. Tap "Back" and, in "Sessions", tap "Stop", confirm and touch the sensor.
   Expected: "Stopped.", and the window on the PC is closed.

### 14. Turning and leaving during a start or "Start fresh" (#139, criteria 9 and 17)

Keep the relay's log open as in check 5.

1. Tap "Start" and, while the fingerprint window is open, turn the phone. Then use your fingerprint.
   Expected: no crash, one `POST /start` line in the log, one window on the PC.
2. Wait until the session no longer shows "Starting...". Tap "Start fresh", confirm and, while the
   window is open, press Home. Go back to the app.
   Expected: no `POST` line, and the session is still listed.
3. Wait until the session no longer shows "Starting...". Tap "Start fresh", confirm, touch the sensor
   and at once turn the phone.
   Expected: one `POST /start-fresh` line, one window closes and one opens.
4. Wait until the session no longer shows "Starting...". Tap "Start fresh", confirm, touch the sensor and at once close the app in the list of recent apps.
   Open it again and go to "Sessions".
   Expected: no further `POST` line, and the list shows what really runs.

### 15. Exam practice without internet (#167)

1. Switch airplane mode on. Open the app and tap "Exam practice" (also works before any PC is added).
   Expected: no fingerprint; "Cards" works to the result.
2. During a round turn a card, tap "Open the source" and come back.
   Expected: the browser shows that there is no internet; the app shows the same card and side.
3. Turn the phone, switch to another app and back, then change the font size in Android's settings.
   Expected: the round, the card and its side are kept. Long texts scroll, each side starts at the top, and
   the three buttons show on the back only.
4. Press Back during a round.
   Expected: the app asks "Leave" or "Keep going".
5. Answer a card with "Unsure", note the number under "Repeat my mistakes", close the app and install a
   newer build.
   Expected: the app starts, the section works and the number is the same: the update keeps the results.
   Uninstalling the app deletes the results.

### 16. Exam practice with 1000 cards (#167, criterion 17)

On the PC, in the repository:

    node tools/phone-app/make-exam-content.ts --out phone-app/build/exam-content --cards 1000 --questions 1000

then in `phone-app/`:

    gradlew.bat assembleDebug -PciBuild -PexamContent=build/exam-content

`-PciBuild` makes a separate app, so your own app and its results are not touched. Put it on the phone, open
"Exam practice" and start a round with all cards.
Expected: each of the two steps takes less than 2 seconds. Uninstall this test app afterwards.

### 17. Exam practice quiz (#169)

These checks use the test app with invented questions from check 16, so your own results are not touched.
Build it as described there and put it on the phone.

1. In your own app, open "Exam practice", then "Quiz", and untick all domains.
   Expected: "Tick at least one domain." and "Start" cannot be tapped.
2. Switch airplane mode on. In the test app open "Quiz", tap "Start", tick as many answers
   as the question asks for and tap "Check".
   Expected: no fingerprint; the right and wrong answers, their reasons and the link show. "Next" continues.
3. Tap "Open the source" and come back.
   Expected: the browser shows that there is no internet; the app shows the same question and explanation.
4. Turn the phone, switch to another app and back, then change the font size in Android's settings, both
   before and after "Check".
   Expected: the quiz, the ticks and the explanation are kept. All text scrolls; the buttons stay readable.
5. Press Back during a quiz. Expected: the app asks "Leave" or "Keep going".
6. Finish a quiz and tap "Review". Expected: every question with your choice and the explanation; "Back"
   returns to the result.
7. Start a quiz with "Own number" 9999. Expected: it starts in less than 2 seconds with all questions, and
   long explanations and options scroll to their end. The long questions are the ones where the question, the
   answers and the reasons repeat "A long sentence about an invented task." Uninstall the test app afterwards.

### 18. Exam mode and time limit (#170)

These checks use the test app with invented questions from check 16, so your own results are not touched.
Build it as described there and put it on the phone. Uninstall the test app afterwards.

1. Open "Quiz", choose "Exam" and "Own minutes" 2, tap "Start". Watch the time left, then lock the screen for
   1 minute and unlock it.
   Expected: the time counts down while you do nothing, and about 1 minute more is gone after unlocking.
2. Start a quiz with "Own minutes" 1, switch to another app for 2 minutes and return.
   Expected: the result with "Time ran out.", not the question.
3. During a quiz with "Own minutes" 30, set the phone's time 1 hour ahead in Android's settings, return to
   the app, then choose another time zone and return again. Set both back to automatic afterwards.
   Expected: the time left does not jump; only the time you spent in the settings is gone.
4. During an Exam quiz with "Own minutes" 30, turn the phone and switch to another app and back: on a
   question, in the overview, and with each of the dialogs "Leave the quiz?" and "Finish the quiz?" open.
   Expected: answers, flags, position, the dialog and the clock are kept.
5. Start an Exam quiz with "Own number" 140. Scroll the overview, jump to question 140, finish, tap "Review",
   scroll and switch "Only wrong answers" on and off.
   Expected: no stutter.
6. In an Exam quiz look at a question in portrait, in landscape and with a large font size.
   Expected: no "Show answer", no right or wrong and no source link; "Back", "Next", "Flag", "Overview" and
   "Finish" can be tapped, their labels are not cut, and the question still scrolls. Set the font size back
   afterwards.
7. Press Back in an Exam quiz.
   Expected: the app asks, and says that nothing from this quiz is stored.
8. Start a "Practice" quiz with "Own minutes" 1, tick an answer, do not tap "Check" and let the time run out.
   Then tap "Review".
   Expected: that question says "Not checked in time, so it counts as wrong." and still shows your choice.

### 19. Mock exam (#173)

These checks use the test app, so that your own mock exams stay unseen. Build it as in check 16, but add
`--mocks` to the first command: it then also writes two invented mock exams. Put it on the phone. If the test
app is already installed, uninstall it first, so that no mock is taken yet.

1. Open "Exam practice", then "Mock exam".
   Expected: "Mock exam 1", "70 questions, 120 minutes, no feedback until the end" and "Start", nothing else
   to set.
2. Tap "Start", answer a few questions, then press Back. Turn the phone sideways and set the largest font
   size while the app asks.
   Expected: "Leave the mock exam?" with the sentence that the seen questions are no longer new and the mock
   stays not taken. The text can be read to its end and both buttons can be tapped.
3. Tap "Leave", then "Mock exam" again. Expected: still "Mock exam 1".
4. Start it, lock the screen for 1 minute, unlock, tap "Finish" and "Finish".
   Expected: about 1 minute more is gone than you spent answering; then the result with "By domain" and "Weak
   skills". "Mock exam" now shows "Mock exam 2".
5. Start mock 2 and finish it at once, then open "Mock exam".
   Expected: mock 1 and mock 2, both marked "seen before", each with "Start". Set the font size back.

### 20. Repeat my mistakes (#173)

These checks use the test app from check 19. Uninstall it afterwards.

1. Uninstall the test app, install it again and open "Exam practice", then "Repeat my mistakes".
   Expected: "Quiz" and "Cards" cannot be tapped, each with "No mistakes to repeat".
2. Do a round of 2 cards with "Own number": rate one "Knew it" and one "Unsure". Do a quiz of 10 questions in
   "Exam" mode and tap "Finish" without an answer. Open "Repeat my mistakes".
   Expected: "Questions to repeat: 10" and "Cards to repeat: 1".
3. Tap "Quiz", then "Start", answer one question right (the right one of the invented questions is "Test
   choice 1", with two to select also "Test choice 2"), tap "Check", then "Leave".
   Expected: before "Start", "All (10)" and "Practice" are chosen. Afterwards the number is 9.
4. Tap "Repeat my mistakes", "Cards", "Start", turn the card and tap "Knew it", then "Done" and "Repeat my
   mistakes".
   Expected: "Cards" cannot be tapped any more and says "No mistakes to repeat".
5. Finish a mock exam without an answer, then open "Repeat my mistakes".
   Expected: 70 more questions. "Quiz" and "Start" begin in less than 2 seconds.

### 21. Continue after closing (#175)

These checks use the test app with invented questions, so that your own mock exams stay unseen. Build it as in
check 19 and put it on the phone. If it is already installed, uninstall it first. Uninstall it afterwards.

1. Start "Mock exam 1", answer a few questions, flag one and go to another. Swipe the app away from the list of
   recent apps, open it and tap "Exam practice".
   Expected: "Continue mock exam 1", the question number with the time left, "Continue" and "Discard".
   Then press the home button, wait a minute and open the app again. Expected: the time left on this screen is
   about a minute less.
2. Tap "Continue".
   Expected: the same question; your ticks and the flag are there, and the time went on while the app was
   closed.
3. Swipe the app away, restart the phone, then open "Exam practice" and tap "Continue".
   Expected: as before; the time the phone was off is gone from the time left.
4. Swipe the app away and open "Exam practice". Tap "Quiz", then "Start". Turn the phone sideways and set the
   largest font size while the app asks.
   Expected: "Discard the saved mock exam?"; the text can be read to its end, and "Discard and start" and
   "Cancel" can be tapped.
   Then tap "Cancel" and "Back". Expected: the mock is still offered, and "Continue" and "Discard" can be tapped,
   also sideways with the largest font.
5. Tap "Discard", then "Discard", then "Mock exam". Expected: still "Mock exam 1". Set the font size back.
6. Open "Quiz", choose "Own minutes" 1, tap "Start", swipe the app away, wait 2 minutes and open "Exam
   practice".
   Expected: the result with "Time ran out.".

### 22. History (#174)

Use the test app from check 19, or ordinary quizzes in your own app. Do not finish a mock exam in your own app
for this check: its questions would no longer be new.

1. In your own app, update over the earlier version and open "Exam practice", then "History".
   Expected: "No history yet. It starts with quizzes and mock exams you finish from now on." and no "All
   rounds". If a quiz was saved before the update, continue and finish it: it then appears in "History".
2. In the test app (uninstall it first if it is installed, then install it), finish a "Practice" quiz of 10
   questions, an "Exam" quiz with one domain only ticked and no answer given, "Mock exam 1", and then one quiz
   of "Repeat my mistakes". Open "History".
   Expected: each domain with its rounds, the newest first, with the phone's date and time; "Mock exam 1"
   among them, but no "Repeat". The domain of the one-domain quiz shows one round more than the others.
3. Tap "All rounds".
   Expected: the four rounds, the newest first, "Repeat" among them, each with correct, total and percentage.
   The system Back gesture goes to "History", once more to "Exam practice".
4. On both screens turn the phone sideways and set the largest font size, then scroll to the end.
   Expected: the screen stays, all text can be read, "Back" and "All rounds" can be tapped, and the list
   scrolls without stutter. Set the font size back.
5. Swipe the app away, restart the phone and open "History".
   Expected: the same rounds. Uninstall the test app.

### 23. Report a doubtful item (#176)

Use the test app from check 19, or ordinary quizzes and cards in your own app. Do not start a mock exam in your
own app for this check: its questions would no longer be new. Turn on airplane mode.

1. Start "Cards" and turn a card.
   Expected: "Report" at the top, away from the three answer buttons, and not on the front. Tap it, type a note
   of two lines and tap "Save": the card shows "Reported". Tap "Reported": the note is there.
2. Start a "Practice" quiz with a time limit of 1 minute, check a question, tap "Report", type a note and wait.
   Expected: the note stays when the time is over. "Save" saves it, and the result with "Time ran out." is
   below. In "Review" that question shows "Reported".
3. Start an "Exam" quiz.
   Expected: no "Report" on a question or in the overview. Finish, tap "Review" and report a question far down
   the list. After "Save" the list is where it was.
4. Set the largest font size, open a note, tap the note field, and turn the phone sideways and back.
   Expected: the typed text stays, "Cancel" and "Save" stay above the keyboard, and typing or pasting stops at
   500 characters. A double tap on "Save" gives one report. The system Back gesture closes the keyboard, then
   the note, without saving.
5. Open "Reported items (N)" and tap "Copy all", then paste into any text field.
   Expected: the app version and per report one line with exam, id, kind and date, your note below it, and no
   question or card text.
6. Tap "Share".
   Expected: Android's share sheet with the same text. Close it: the reports are still listed.
7. Swipe the app away and restart the phone.
   Expected: the same reports, and Android has asked for no new permission.
8. Remove every report.
   Expected: the first screen no longer shows "Reported items". Uninstall the test app.

### 24. Two exams on the first screen (#178)

Use your own app. Do not start a mock exam: its questions would no longer be new.

1. Update over the earlier version and open "Exam practice".
   Expected: the heading "Claude Certified Associate - Foundations" with its buttons, then the heading "Claude
   Certified Architect - Foundations" with "Cards", "Quiz", "Mock exam", "Repeat my mistakes" and "History".
   Your Associate history and results are still there.
2. Under the Associate heading open "Quiz", tap "Start", then close the app (swipe it away) and open "Exam
   practice" again. Do the same under the Architect heading, without tapping "Discard" first.
   Expected: both headings have their own saved quiz with "Continue" and "Discard". Under the Architect heading
   tapping "Mock exam" shows "Mock exam 1", "60 questions, 120 minutes, no feedback until the end" and "Start".
   Do not tap "Start" there; go back.
3. Set the largest font size in Android's settings, then turn the phone sideways.
   Expected: every button under both headings, also "Continue" and "Discard", can be reached by scrolling, and
   no text is cut off.
4. Under the Architect heading open "Cards", turn a card and open its source. Expected: 150 cards are offered
   and both saved quizzes are still there afterwards. Discard them and set the font size back.

### 25. Self-update (#117)

Before: install this version once by cable or file, and restart the relay: run
`node tools/channel/autostart.ts uninstall`, then `node tools/channel/autostart.ts install`, and check that
`node tools/channel/autostart.ts status` shows two "yes" after a few seconds. For steps 1 to 3 the
published version must be higher than the one on the phone: build once with a higher PATCH number in
`package.json`, and do not commit that change.

1. Publish the higher version, then on the phone tap "Check for update" and "Update".
   Expected: the first time, Android asks for "Allow from this source". After the install, all PCs, keys
   and Exam practice results are there and "Version" shows the new number. Do it again with a still
   higher version and tap "Cancel" in Android's window.
   Expected: "Not installed. You still have version ...", and the old app stays.
2. Sign the built APK again with a throw-away key (`keytool` and `apksigner`, in a temporary folder; do
   not touch your `debug.keystore`), publish that file and update.
   Expected: "Android refused this version: it was signed with another key. Nothing was changed." The app
   and its PCs stay. Then build and publish the real one again.
3. Publish the installed version again, then raise only `versionCode` and `versionName` in `app.json` of
   the published folder by hand, and check and update.
   Expected: it is offered, then "This file is not a newer version of this app. Nothing was installed."
4. During a download: tap "Cancel"; switch on airplane mode; switch the screen off and on again. Then
   switch the PC off and tap "Check for update".
   Expected: a plain message each time, never a crash, and nothing installs without your tap.
5. Set the largest font size in Android's settings and turn the phone sideways on "PCs".
   Expected: every button can be reached by scrolling.

### 26. Switch notifications on and refuse (#116, criterion 9)

Before: at least one PC set up and no notification setting of the app changed by hand.

1. On "PCs", switch on "Notifications". In Android's window choose "Don't allow", then "Not now".
   Expected: the app works as before. Below the switch it says "Notifications are blocked" and
   "Battery optimisation is on: notifications may be late", each with a button.
2. Use both buttons, allow both in Android's settings and come back.
   Expected: both lines go, the states of the PCs are shown, and there is an ongoing notification
   "Waiting for questions".

### 27. A question arrives (#116, criteria 1, 6 and 11)

1. Lock the phone and let a session ask a question.
   Expected: one notification with sound; the lock screen shows only "A session asks you something".
   Unlock: now it shows the PC, the session and the start of the question. Repeat once with Android's
   setting "show all notification content" for the lock screen.
2. Tap it, once with the app open and once after swiping the app out of the recent apps.
   Expected: the thread of the question opens both times. Answer it: the notification goes.
3. Switch on "Show message text on the lock screen" and ask again.
   Expected: the lock screen shows the text.
4. Open a thread and let its session ask while you look at it. Expected: no notification.
5. Switch "Show message text on the lock screen" off, lock the phone and let six sessions ask at once.
   Expected: the lock screen shows only "A session asks you something", without a number. Unlock: now
   it says "6 questions waiting", without a new sound.

### 28. Restarts, update and switching off (#116, criteria 1, 7, 8 and 14)

1. With one question open and notified: close the app, open it again. Expected: no second
   notification.
2. Restart the phone and unlock it once, without opening the app.
   Expected: the ongoing notification is there again. The old question does not notify again (see
   the limits); a new question does.
3. Install a newer build over the app, once with `adb` or by file and once with "Update" in the app.
   Expected: the service runs again without you opening the app, and nothing is notified twice.
4. Switch "Notifications" off and restart the phone. Expected: no ongoing notification and nothing
   from the app.
5. Switch "Notifications" on again, then remove the last PC.
   Expected: the ongoing notification goes and does not come back.

### 29. Screen off: delay and battery use (#116, criterion 10)

With the battery exemption given and Tailscale on.

1. Switch the screen off and leave the phone alone for 30 minutes on Wi-Fi. Then let a session ask a
   question and note the time until the notification.
   Expected: within 2 minutes. Write down the real delay.
2. Do the same on mobile data (Wi-Fi off). Expected: within 2 minutes. Write down the delay.
3. Do not open the app for 24 hours, with the PCs off at night, then ask once more.
   Expected: it still arrives.
4. Look at Android's battery screen and write down the battery use of the app for that day.

### 30. Nothing private in the log from notifications (#116, criterion 12, optional)

1. With "USB debugging" on, run `& "<SDK folder>\platform-tools\adb.exe" logcat -c`. Then let a
   session ask, tap the notification, and lock and unlock the phone.
2. Run `& "<SDK folder>\platform-tools\adb.exe" logcat -d | Select-String -SimpleMatch "<a few words from the question>"`,
   and the same for the PC's name, its address and the first 8 characters of its read key.
   Expected: no lines.
3. Switch "USB debugging" off.
