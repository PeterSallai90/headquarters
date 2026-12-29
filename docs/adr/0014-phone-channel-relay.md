# ADR 0014: Phone channel relay (HTTP)

- Status: Proposed in the pull request of #112; accepted with it. Amended in #129, #118, #120, #128, #140, #117 and #215 (last sections).
- Date: 2026-12-21
- Issues: #112 (HTTP relay), epic #109; builds on #110 (`tools/channel/relay.ts`), used by #113
  (`tailscale serve` check) and the phone app (#114)
- Elaborates: D22 (separate relay process per PC on localhost, `tailscale serve` in front, read
  key, write code, attempt lockout), ADR 0001 (tools import only `node:` modules or files in
  `tools/`)

## Context

The owner's phone reads and writes channel messages through a small HTTP relay on each PC. D22
fixes the security model. Open technical points: how the relay writes (the store has one writer
path, the #110 CLI, with its file lock and the `HQ_CHANNEL_TRUST_FROM` origin rule), how long text
reaches the CLI on Windows (a command line holds about 32,000 UTF-16 characters, the CLI accepts
100 KB of UTF-8), how the relay reads, and what the long-poll cursor is, given that the store is
append-only except `delete --old`, which rewrites it.

## Options

Writes:

| Option | For | Against |
|---|---|---|
| A. Import the CLI's functions in the relay | No process start | The CLI's lock waits block the event loop (`Atomics.wait`); `from: phone` would no longer depend on an environment variable set only for a child. |
| B. CLI child process, text as an argument after `--` | Matches #110 as built | Text over about 32,000 characters fails on Windows; the text is visible in the process list. |
| C. CLI child process, text on standard input (`--stdin`), other values as validated arguments | 100 KB works on every OS; text never on a command line; one writer path stays | A small addition to the CLI. |

Reads: (A) CLI `list` per request; (B) the relay reads the store file read-only with the same fold
code as the CLI. Cursor: (A) time stamp; (B) event count; (C) byte offset plus a fingerprint of
the last complete line.

## Decision

Writes C, reads B, cursor C.

1. `tools/channel/store.ts` holds the store types, the complete-lines split and `fold`, shared by
   `relay.ts` and `relay-server.ts`, so both see the same message states. Since #121 the Headquarters server reads the
   store with it too, and it also holds the 24-hour rule (D30) ([ADR 0021](0021-reading-the-channel-store.md)).
2. `relay.ts` gets `--stdin` for `inbox` and `answer`: the text is all of standard input, strict
   UTF-8, at most 102,400 bytes; a positional text together with `--stdin` is an error.
3. The relay starts the CLI with `spawn(process.execPath, [cli, ...args])`, no shell, with
   `HQ_CHANNEL_TRUST_FROM=1` in the child's environment only. Arguments are constants or values
   the relay validated (id, session, account); ids follow a bare `--`.
4. The relay never writes the store itself. After a failed CLI call it re-reads the store to pick
   the status (unknown id 404, already answered or deleted 409, else 500); it never parses CLI
   error text.
5. Cursor `v1.<byte offset>.<16 hex>`: the offset is the end of the last complete line, the hex is
   the start of the SHA-256 of that line. A cursor whose line is not at its offset is looked up by
   fingerprint (after `delete --old`); if the line is gone the answer carries `"reset": true` and
   the phone reloads `/messages`. The cursor depends only on the file, so it survives a restart.
6. Secrets: compared as SHA-256 digests with `crypto.timingSafeEqual`; the keys file lives outside
   the repository (refused inside it), created exclusively with mode 0600 on POSIX; on Windows the
   user profile's default access rules apply.

## Consequences

- One process start per write (about 100 ms); writes are rare (a person typing on a phone).
- `/events` notices changes by checking the file's size and time every 250 ms while polls wait, so
  a change reaches the phone within about a quarter second; no timer runs when nobody waits.
- Paging `/messages` by offset can repeat or skip a message if new ones arrive between pages; the
  phone de-duplicates by id and takes new messages from `/events`.
- The lockout lives in memory; a restart clears it (needs local access to the PC).
- The drift check compares `tools/channel/relay-server.ts`, `tools/channel/store.ts` and the
  `--stdin` path of `tools/channel/relay.ts` with this ADR.

## Amendment (#129): notices, stored version, automatic cleanup

### Context

Every session message was stored as an open `question`, so replies stayed open for ever, and nothing
ran `delete --old`. #129 adds the kind `notice` and the state `closed`. A no-choice question written
before #129 must read as a notice, one written after it must stay open; the two lines looked the same.

### Options for telling old and new questions apart

| Option | For | Against |
|---|---|---|
| A. Cut-off date | No new field | The date differs per PC and checkout; wrong after a clock change. |
| B. A flag on questions only (`needsAnswer`) | Small | Says nothing about the format; the next change needs another flag. |
| C. A version number `v` on every new message event | One rule for later changes too; old readers ignore it | One more field per message. |

### Decision

C.

7. `message` events carry `"v": 2`. No `v` means version 1. A reader treats any number of 2 or more
   as "2 rules apply" and ignores event types and fields it does not know, so additive changes (a new
   event type, a new field on `seen`) do not raise `v`. It is raised only when the meaning of an
   existing line changes. `fold` strips `v`; it is not part of the CLI or HTTP output.
8. State is never stored; `fold` derives it. `kind: "notice"` is `closed`, or `deleted` after a
   `deleted` event; an `answer` event on it is ignored. A version 1 `question` without choices that is
   still `open` after all events reads as `kind: "notice"`, `state: "closed"`. No line is rewritten for this.
9. Cleanup removes all lines of a message that is `answered`, `deleted`, `closed` or `taken` when its
   newest event of any type is older than 7 days. `delete --old` runs it, and `listen` once at its start.
   It reads without the lock first and stops if nothing is removable (no lock, no folder, no write).
   Otherwise it takes the store lock, reads and decides again, writes a flushed temporary file, checks
   that the store still has the size and time it had when read, and renames.
10. In `listen` the cleanup waits at most 5 seconds for the lock, and any failure is one warning on
    stderr. The store stays as it was and the next `listen` tries again.
11. Cleanup touches the store file only. Other files in the channel folder are not messages and get
    their own rule where they are introduced (#118).

### Consequences

- An older relay process keeps working until its restart. It shows notices and old no-choice questions
  as `open` and answers 500 instead of 409 to an answer on a notice. It cannot damage the store, because
  every write goes through the CLI file on disk.
- An older checkout of the CLI writes questions without `v`; without choices they read as notices.
- `/events` does not announce removals. A cursor whose line was kept continues without a gap; if its
  line was removed the answer is `"reset": true`. A client that keeps messages drops removed ones only
  when it reloads `/messages`.
- Readers and the rename can collide on Windows, so the CLI retries both for a short time.

## Amendment (#118): listener presence

### Context

The phone must show whether a session is listening, and two listeners must not share one session name.
A reader cannot ask a listener directly; it sees files and process ids. Three things make that hard: a
killed process cannot clean up, Windows reuses process ids, and the wall clock can jump. The wait loop
of `listen` also blocked its thread (`Atomics.wait`), so no timer and no signal handler could run in it.

### Options for "is it alive"

| Option | For | Against |
|---|---|---|
| A. Process id only | Exact at once after a crash | Wrong for as long as a reused id lives. |
| B. File time only | No state in the reader | A crash shows for 90 s; wrong after a clock change. |
| C. Process id, and a beat counter on the reader's monotonic clock; the file time only for a first look | A crash shows at once, a reused id for a limited time, a clock change does not matter | The long-running reader keeps a small memory. |

### Decision

C.

12. Each listener has its own file `presence/<random UUID>.json` next to the store:
    `{"v":1,"session","account","pid","beat","at"}`. It is replaced by temporary file and rename, first
    before the first look for a task, then every 30 s. `at` is for people; no code reads it. Heartbeats
    never touch the store or its lock. A listener that the channel starter's start message named has `startId` too
    (ADR 0018 rule 20).
13. A listener is live when its process exists **and** its beat is recent (less than 90 s):
    - Beat changed since the previous look, and that look was less than 90 s ago: recent as of now.
    - Beat unchanged: recent while less than 90 s passed on the reader's monotonic clock since it was
      last recent.
    - First look at this file, or the previous look was 90 s ago or more and the beat changed: recent if
      the file time is less than 90 s from now, in either direction. Otherwise the reader waits for the
      next change.
    A one-shot check (the CLI) is always a first look. The relay looks only when asked; it has no timer.
14. A listener also beats at once when its wall clock moved 30 s or more against its monotonic clock
    (clock change, standby). So the file time of a live listener is right again within a poll turn, and
    the first look needs no counter wait.
15. One listener per session: the check and the first beat happen under a lock of their own,
    `presence/listen.lock` (the store's lock code, other file). The one that gets the lock first stays;
    the other exits 1. If the lock or the folder cannot be used, `listen` warns and listens anyway:
    listening matters more than presence. `listen --timeout 0` is one look, not a listener: it obeys
    the rule but writes no presence.
16. `listen` and `wait` wait asynchronously; store operations stay synchronous. So a signal is handled
    only between two operations, never while the store lock is held or between taking and printing a task.
17. The file is removed on every end the process can notice (message, timeout, error, Ctrl+C, Ctrl+Break,
    closed window, SIGTERM on POSIX). On Windows `kill` from another process ends the listener without
    notice; the file stays and rule 13 hides it, because the process id is gone.
18. `delete --old` and every `listen` start remove files in `presence/` whose file time is 90 s or more
    away from now. A live listener that loses its file this way (just after standby) writes it again
    with its next beat.

### Consequences

- A crashed listener disappears at once. Only when its process id is reused within 90 s does it show as
  listening, for up to 90 s after its last beat on a first look, or up to 90 s after the relay last saw
  the beat move. During that time a new listener for that session is refused.
- A listener stopped in a debugger or blocked for more than 90 s shows as not listening until its next beat.
- The process id says nothing about who runs it. Code that wants to end a process (#119) must also
  compare the process start time, which is not in the presence file.
- Two listeners for one session are still possible when the folder is not writable, or within 30 s of
  rule 18 removing a live file.
- The drift check also covers `tools/channel/presence.ts`.

## Amendment (#120): PC identity and listener account

### Context

The phone merges the messages of several PCs and must know when two of its entries are the same PC. A PC
needs an id that says nothing about it (no host, user or network name) and that survives restarts. The
file that holds it can be created by two relays at once, and a crash or a full disk can stop a write
halfway. Separately, a listener that names its account skipped messages without one.

### Options for creating the file

| Option | For | Against |
|---|---|---|
| A. Open exclusively, then write (as for the keys file) | One step | A second relay can read it empty; a crash in between leaves a broken file for ever. |
| B. Temporary file, then rename | Never half-written | Rename replaces: the second relay overwrites an id the first one already uses. |
| C. Temporary file, then a hard link to the final name | Never half-written, and the link fails if the name exists | Needs a file system with hard links (NTFS, ext4 and APFS have them; exFAT does not). |

### Decision

C.

19. `machine.json` in the channel folder (`HQ_RELAY_MACHINE` overrides the path):
    `{"id":"<random UUID, version 4>","label":""}`. Only the relay creates it, only when it is missing,
    after the keys were accepted and before it listens. After creating it, or losing the race, the relay reads
    the file again, so every relay reports what is on disk.
20. The relay reads it once at start; a changed label shows after a restart. An existing file that cannot
    be read or is not valid ends the relay with exit code 1. No code repairs, replaces or deletes it: a
    new id would make the phone treat the PC as another one, so that step is the owner's. Unknown fields are
    ignored and never sent.
21. An invalid file is treated like invalid keys under autostart (ADR 0015): `install` refuses it before
    it changes anything; the supervisor retries, gives up after 5 exits and the log says why. There is no
    special exit code.
22. `GET /info` returns `{"machine":{"id","label"}}` behind the read key. The id is not a secret and gives
    no access. It is never logged.
23. A listener with an account takes messages with that account or with none. A listener without an
    account takes messages for any account, as before. The session rule applies as well in both cases.

### Consequences

- If neither listener names a session, a message without account and session goes to whichever looks first.
- Copying the channel folder to another PC copies the id; the phone then shows both entries as one PC.
  The fix is to delete `machine.json` on the copy and restart its relay.
- On a file system without hard links the relay cannot create the file and says so; a file made by hand works.
- The drift check also covers `tools/channel/machine.ts`.

## Amendment (#128): waiting tasks

### Context

`listen` skipped every task created before it started, so a task sent while a session was busy was only
mentioned at the PC. Owner decision D30: the next listener takes waiting tasks of at most 24 hours, oldest
first, and older ones are mentioned once. Now several listeners can start on a backlog together, and an
instruction must not be carried out twice.

### Options

| Question | Option | For | Against |
|---|---|---|---|
| Choosing a task | A. Choose without the lock, check that one again under it (as before) | Small lock time | Listeners on one backlog all choose the same task; the losers wait a poll turn each time. |
| | B. Look without the lock; if something fits, choose again under it | Each listener gets the oldest task still open; no list of lost tasks to keep | One more read under the lock. |
| After a crash | A. Give the task out again | Nothing is lost | An instruction can be carried out twice. |
| | B. Never again; the session confirms each task before it starts | At most once | The owner sends it again when no notice came. |
| "Mentioned" | A. A file per session next to the store | Store unchanged | A second file with its own lock and cleanup. |
| | B. A `seen` event with the session name | Same lock, cleanup and change feed; the event type exists | One line per task and session name. |

### Decision

B in all three.

24. `listen` takes the oldest (by `created`, then store order) open incoming task that fits its account
    (rule 23) and session and is at most 24 hours old. The limit is a constant, not a setting. A listener
    without a session takes tasks from before its start only if they have no session. This replaces the rule
    "created after the listener started".
25. It looks without the lock, so an idle listener never locks. When something fits, it takes the store lock,
    reads and chooses again, and appends `taken`. It then reads once more and prints the task only if the
    first `taken` event is its own: a lock can be broken as stale during PC standby.
26. `taken` is final: a task is handed out at most once, also when the listener or session dies right after.
27. `listen` adds `"waited": true|false` to the message it prints (true: created before this listener
    started). It is not stored and is not part of `list` or the HTTP output.
28. `{"type":"seen","id","session","at"}` records that a session name was told about a task. `fold` sets
    `seen` and collects the names in `seenBy`; names are compared like session names everywhere. A `seen`
    event without `session` sets only `seen`. It changes no state, and `v` stays 2 (rule 7).
29. The list of tasks to mention contains exactly the fitting open tasks that rule 24 calls too old, also
    those without a valid time. The session tells first and records afterwards, so a crash repeats a mention
    but never loses one.

### Consequences

- The first listener on the new version also takes tasks of the last 24 hours that were only mentioned
  before. Tasks that were already dealt with must be deleted before the update.
- A task without a session goes to whichever fitting listener looks first, whatever its project.
- Open tasks older than 24 hours stay in the store until they are deleted (rule 9 keeps open ones).
- An older relay process ignores the names and shows `seen` as before.

## Amendment (#140): shutdown signal

### Context

On a night before a work day the owner turns the PC off. A listening session has no active turn, so the
night guard hook never reaches it (owner decision D32: tell every listening session at wrap-up time). A
session must obey this signal although nobody typed it, so a message must not be able to imitate it: any
local process can write a `from: machine` message with any text.

### Options

| Question | Option | For | Against |
|---|---|---|---|
| How it arrives | A. A message in the store | No new contract | Needs a sender that runs at the right time, and an exception to "machine text is data" that anyone can imitate. |
| | B. An exit code of the `listen` process the session started | Cannot come from the store; no sender, timer or cleanup | A new exit code that every skill copy must know. |
| Which rule | A. Copy the times and holidays into the relay | No import | Two rules that drift apart. |
| | B. Import the night guard | One rule, one settings file | The module ran its hook on import; it needs a main guard. |
| When to check | A. An interval of some seconds | Fewer file reads | A task can be taken between wrap-up and the next check. |
| | B. At the start of every look (200 ms) | From wrap-up on nothing is taken; no extra state | One small file read per look, next to the store read that is there already. |

### Decision

B in all three.

30. Exit code 3 of `listen` means "the PC shuts down soon" and nothing else; no other command uses it. It
    comes with one fixed JSON line with the keys `signal` ("shutdown"), `shutdown` ("HH:MM") and `text` ("PC
    shuts down soon, leave a resumable state"). Only the time varies, and it comes from the night guard's settings.
31. The exit code is the proof, not the line. A message is always printed with exit 0, so a message with the
    same text or JSON keeps the authority rule of its `from`. There is no exception for `from: machine`.
32. The rule is the night guard's own (`loadSettings` and `check`): the signal is due in its stages `wrapUp`,
    `stop` and `late`. `listen` evaluates it after its arguments are checked and before it touches anything
    (cleanup, presence, session claim), and again at the start of every look, before it chooses a task. So a
    signal leaves the store unchanged. `--timeout 0` follows the same rule, and the signal wins over a timeout.
33. A due signal is confirmed by a second evaluation 250 ms later: a settings file that is read while it is
    being saved falls back to the defaults for a moment, and a false signal would end the listener for the night.
34. `night-guard.ts` runs its hook only as the main module (`import.meta.main`). `listen` loads it with a dynamic
    import: if it is missing or fails, `listen` prints one fixed warning on stderr and works without the
    signal, and the other commands never load it.
35. Nothing is stored. "Once per session" follows from the skill: after exit 3 the session does not restart
    its listener.

### Consequences

- A session that follows an older copy of the skill restarts after every exit code and would loop from wrap-up
  on. So every skill copy is updated, and running sessions start `/listen` again, together with the new CLI.
- The session must see the exit code of `listen` itself: it runs the command alone, not in a pipe or a chain.
- After the night the session listens again only when the owner starts `/listen` again.
- Settings are per PC and per checkout; a checkout without `config/local/night-guard.json` uses the defaults.
- The clock used in tests (`NIGHT_GUARD_NOW`) also works for `listen`, where it moves on from the start of the
  listener. It changes only the night rule, not the age of messages.
- The drift check also covers `tools/channel/shutdown.ts` and the main guard of `tools/night-guard/night-guard.ts`.

## Amendment (#117): the published app

### Context

The phone app updates itself from the PC that builds it (ADR 0016, section 8). The relay has to offer one large
file (about 30 MB) and say which version it is. Publishing can happen while a phone downloads, and on Windows an
open file cannot always be replaced.

### Options

| Question | Option | For | Against |
|---|---|---|---|
| What the relay reads | A. The build folder of the repository | No publish step | Every build, also a CI build, is offered at once; the file changes during a download. |
| | B. A folder of its own in the channel folder, filled by a publish script | Only what the owner published; works without a checkout of that state | One more command. |
| File name | A. One fixed name | Simple | Replacing fails or mixes versions while a phone downloads. |
| | B. The file name is its SHA-256 | A new version never touches the old file; no name has to be stored or trusted | Old files need cleaning up. |
| Checking the hash | A. The relay, on every request | Finds a damaged file early | Reads the whole file each time; the phone must check anyway. |
| | B. The phone, after the download | Covers the way to the phone as well | A damaged file is found only after the download. |

### Decision

B in all three.

36. The folder `app` in the channel folder (`HQ_RELAY_APP` names another folder, refused inside the repository)
    holds `app.json` and `<sha256>.apk`. `app.json`: `{"v":1,"applicationId","versionCode","versionName","size",
    "sha256","published"}`. `published` is for people; no code reads it. Unknown fields are ignored and never
    sent. `v` is raised only when the meaning of an existing field changes; another `v` is not usable.
37. Only `tools/channel/publish-app.ts` writes there. It copies the file under a temporary name, computes size and
    hash from the bytes it copied, renames it, replaces `app.json` by temporary file and rename, and then
    removes older `.apk` and `.tmp` files; one that is still being read stays until the next publish.
38. The script takes the application ID and version from `output-metadata.json`, which the Android build writes next
    to the APK, and refuses every application ID other than `app.headquarters.mobile`, so also the CI build.
    It does not read the APK itself. The phone does (ADR 0016, section 8).
39. `GET /app` answers `{"app":{"applicationId","versionCode","versionName","size","sha256"}}` and `GET /app/apk`
    the bytes of that file. Both need the read key and count for the lockout like every read. Nothing from
    the request reaches a path: the file name is built from the checked hash in `app.json`.
40. Both read `app.json` on every request. No `app.json`: 404. Not valid, file missing, not a regular file, other size
    than stated, or over 200 MB (209,715,200 bytes): 500 with one fixed text.
41. The file is opened and checked through one handle, then streamed. At most 2 downloads run at once (else 503); one
    that moves no data for 60 s is closed. An error after the first byte closes the connection, so the
    phone never takes a part for the whole.

### Consequences

- An older relay process answers 404 to both until it is restarted. After that, publishing needs no restart.
- Whoever holds the read key can download the app. It contains no key, address or message.
- A process of the same Windows user can replace the published file. Android then refuses it, because the
  signature is not the one of the installed app, unless that process also uses the signing key: `debug.keystore` lies
  in the same user profile (ADR 0016, section 5). Even then nothing installs without the owner's taps.
- If a new version is published between the phone's check and its download, the hash differs, the phone deletes the
  download and the owner checks again.
- The drift check also covers `tools/channel/app-release.ts` and `tools/channel/publish-app.ts`.

## Amendment (#215): a publish can start without the owner

### Context

Until now the owner, or a session he asked, built the app and ran the publish script. A merged change that nobody
published was not offered on the phone. Owner decision D37: a session publishes by itself, after the team's merge or at
its start; there is no background task. So code is built and signed with the owner's key while nobody watches, and
a pull request that changes only `phone-app/` can reach develop without `owner-approved`.

### Options

| Question | Option | For | Against |
|---|---|---|---|
| What starts it | A. The SessionStart hook starts a detached process | Needs nothing from the model | Outlives the session; nobody can tell the owner in chat. |
| | B. The hook only looks, and the session runs one command as its own background task | The session starts at once, ends the task with itself and reports the result | Relies on the session following its instructions. |
| Source of the build | A. The checkout, or a git worktree of it | No second copy | Local files get into the build, or it writes to the repository the agents use. |
| | B. A bare repository of its own, filled only from develop on GitHub | Nothing local can get in; the checkout is not touched | About 10 MB more, and a full build each time. |
| What the published version holds | A. A new field with the commit in `app.json` | Exact | Missing after a publish by hand. |
| | B. Compare version numbers | Also right after a publish by hand; every merge raises the number (D20, a required check) | Wrong if that check is ever dropped. |
| One build at a time | A. A lock file | Known pattern | Needs rules for a crash and for reused process ids. |
| | B. A named pipe that the running build holds | The system frees it when the process ends, however it ends | Windows and Linux only. |

### Decision

B in all four.

42. A publish may start without the owner only on a PC where `config/local/app-publish.json` says `{"enabled":true}`. Without
    the file, or with an invalid one, nothing is built. A key file never switches it on.
43. The source is always `refs/heads/develop` of this project's GitHub address, which is fixed in the code. No option,
    setting, message or issue text can name another branch, commit or address. It is fetched without credentials,
    so no GitHub token is used.
44. The key stays where the Android build expects it. Our code checks only that the file exists, never opens it, and
    starts no build without it, so no new key is made. The build gets the folder that was checked
    (`ANDROID_USER_HOME`) and a short list of environment variables, without tokens.
45. No shell: Java starts the Gradle wrapper with an argument array. The checks of ADR 0016, section 6, apply
    (pinned Gradle, verified libraries), and the wrapper file is compared with its known SHA-256 before it runs.
46. Rule 37 stays: only `publish-app.ts` writes the app folder. The automatic way calls it with "only a higher version",
    checked just before writing. By hand it works as before.
47. The published version holds every merged change when its version code is at least the one in `package.json` at the
    newest develop commit that changed `phone-app/`.
48. One build per Windows user at a time. The build ends with the session that started it and after 30 minutes at the latest.
    It does not start in the night guard's stages `wrapUp`, `stop` and `late`, or less than 30 minutes before them.
49. What the hook and the command print, and the phone message, are fixed texts plus a checked version number. Build
    output, commit messages and paths stay in a log file on the PC, so text from outside never reaches the session.

### Consequences

- Who can merge into develop can get code run on this PC and signed. That was already so for a build by hand; now
  nobody looks in between. What remains is the team's review, the required checks, and the owner's taps on the phone.
- The installed app is protected as before: Android refuses another signature, and nothing installs by itself.
- A second PC that is switched on with a key of its own would publish a version that the phone refuses. Our code cannot
  see this, because it does not read the key. Switch it on only where the owner's key is.
- If the publishing process itself is killed hard, Gradle can go on until its build ends. It publishes nothing, and
  each run uses a new folder, so it does not block the next one.
- The drift check also covers `tools/phone-app/auto-publish.ts` and `tools/phone-app/publish-run.ts`.
