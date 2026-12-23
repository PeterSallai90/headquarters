# ADR 0018: Channel session starter

- Status: Proposed in the pull request of #119; accepted with it. Amended in #139 (last section).
- Date: 2026-12-23
- Issues: #119, epic #109; used by the phone screen #139
- Elaborates: D22 and D24, ADR 0014 (relay, presence rules 12 to 18, shutdown rules 30 to 35), ADR 0015
  (the relay runs without a window), ADR 0001 (tools import only `node:` modules or files in `tools/`)

## Context

The phone may start a Claude Code session on a PC (D24). For the first time a request from the phone makes a
PC run a program, and a later request ends one. Four things make that hard:

- The relay starts the owner's launcher, but the session is a process that the launcher opened. The relay is
  not its parent and must still recognise it later, also after a relay restart. Windows reuses process ids.
- Nothing from the request may reach a command line as text.
- A busy session has no listener (ADR 0014), so presence alone does not say that an account is taken. With a
  task already waiting, the first listener of a session lives only for some milliseconds.
- A program started by the relay can hold its output pipe open for as long as the window lives.

## Options

| Question | Option | For | Against |
|---|---|---|---|
| Recognising a process on Windows | A. PowerShell `Get-Process` | Documented | A process start for every look, which can take seconds; a gap between look and end. |
| | B. kernel32 through `node:ffi` | Far below a millisecond; an open handle keeps the process id from being reused while the session is ended | Experimental API of Node 26. |
| | C. Process id only | Nothing to build | Can end a stranger's process. |
| Seeing the first heartbeat | A. A timer in the relay looks at presence | No change in `listen` | Misses a listener that takes a waiting task at once. |
| | B. `listen` leaves a mark for the started session | Never missed, no timer | One small file check at each listener start. |
| Reading the launcher's answer | A. Pipe | Usual | Stays open when the window inherited it; closing it can break the window's output. |
| | B. A file as standard output | Complete when the launcher exits | A temporary file to remove. |
| Where a start is recorded | A. In memory | Simple | Lost at a relay restart: a second session could start and the first could not be stopped. |
| | B. One small file per account | Survives; the file is the claim for the account | A few files. |

## Decision

B in all four.

1. **Place.** The starter is part of the relay process, never of the Headquarters server. Its routes use the
   relay's keys, lockout, body limit and log. It has no timer: states are worked out when a request asks.
2. **Settings.** `starter.json` in the channel folder (`HQ_RELAY_STARTER` overrides the path), refused inside
   the repository, read on every request. It is separate from the Headquarters project registry. One invalid
   value makes the whole file invalid: `configured: false`, `/start` answers 502, everything else works. The
   reason (a fixed text with a field name, never a value) goes to the relay log and to
   `relay-server.ts --check-starter`.
3. **Command.** `spawn` with an argument array and no shell: the configured program (an absolute path, not
   `.cmd` or `.bat`), its fixed arguments, and one argument more, the base64 of
   `{"v":1,"account","model","folder","startMessage"}`. `model` is `null` when none was chosen. The only
   value taken from the request itself is the model, after the pattern check; project and account are looked
   up and the values of the settings are used. The argument is at most 24,000 characters (a Windows command
   line holds about 32,000).
4. **Environment.** The launcher gets the relay's environment without `HQ_CHANNEL_TRUST_FROM`, `HQ_RELAY_*`,
   `NODE_OPTIONS`, `CLAUDECODE` and `CLAUDE_CODE_ENTRYPOINT`, and with `HQ_CHANNEL_STORE` as an absolute path if
   it was set. So a started session does not inherit the right to write as `phone`, and it uses the same store.
5. **Launcher answer.** Standard output goes to a temporary file, standard error is dropped. The start counts
   only when the launcher exits 0 within 30 seconds, its last line is `{"pid":<n>}`, and that process runs
   **and started after the launch began** (2 seconds tolerance). So a process that existed before, for example
   the terminal program that holds the owner's other windows, is never recorded and never ended.
   After 30 seconds the starter ends the launcher and its children.
6. **Identity.** A session is its process id plus the start time the operating system reports. On Windows
   `tools/channel/processes.ts` reads it with four kernel32 calls (`OpenProcess`, `GetProcessTimes`,
   `WaitForSingleObject`, `CloseHandle`). On Linux it reads `/proc` (for the tests). If it cannot be read, the
   starter fails closed: nothing is started and nothing is ended.
7. **Records.** `starter/<account>.json` next to the store, written by temporary file and rename: first
   without a process id before the launch, then with it. Check and first write happen without an `await` in
   between, so of parallel requests one starts. If the second write fails, the new session is ended. A record
   without a process id counts as starting for 180 seconds, then it is removed. A record whose process is
   gone, or has another start time, is removed at the next look.
8. **First heartbeat.** After its first beat, `listen` with a session and an account looks for a record with
   the same session name (compared like everywhere) and account, and creates `starter/<id>.heard`. A failure
   is ignored: listening matters more.
9. **States.** In this order: live presence with that session name and account: `listening`; heard before:
   `busy`; not older than 180 seconds: `starting`; else `started, not listening`. An account is taken by any
   live presence with that account or by any record that is still valid.
10. **Night rule.** `/start` uses `shutdownWatch` of ADR 0014 (rules 32 to 34), so there is one rule and one
    settings file. If the night guard cannot be loaded, starts are allowed, as listening is, and the relay log
    says so.
11. **Stop.** Only a recorded session, and only if process id and start time match. The process handle stays
    open until the process has ended, so its id cannot pass to another process in between. The tree is ended
    with `taskkill.exe` (absolute path, argument array), as in ADR 0012. The record goes only after the process
    has ended.
12. **Log and notice.** `starter.log` next to the store (1 MiB plus one old file). It holds validated values
    only; a refused project, account or model is written as `-`. Notices go through the CLI like every write,
    without `--from`, so they are `from: machine`; the answer to the phone does not wait for them.
13. **Start message.** A fixed text with values from the settings. It holds the absolute path of this
    checkout's `relay.ts`, because the session works in another folder. It is at most 8,000 characters; listed
    projects that do not fit are counted, with a pointer to the settings file.

## Consequences

- Whoever has the read key and the write code can open a session in a listed project with the permissions of
  the owner's launcher. The settings file is the boundary, so the relay never writes it.
- `node:ffi` can change with a Node update. The Windows CI job tests the four calls; a break is meant to show as
  "cannot start or stop", never as ending the wrong process.
- If the relay itself ends during the launch (up to 30 seconds), a window can stay open that the phone cannot
  stop. The account is held for 180 seconds, then only by the session's listener.
- One relay per channel folder is assumed (ADR 0015). Two relays on one folder could start two sessions.
- A session started by hand is known only while it listens. If one listens under the same session name without
  an account, the started session's listener is refused and the state becomes `started, not listening`.
- `taskkill /T` misses children whose parent already ended. A listener left that way keeps the account taken
  until its own timeout (one hour in the start message's command).
- `listen` from a checkout older than #119 leaves no mark; the start message always names this checkout.
- The drift check compares `tools/channel/starter*.ts`, `tools/channel/start-message.ts`,
  `tools/channel/processes.ts` and the starter routes of `tools/channel/relay-server.ts` with this ADR.

## Amendment (#139): Start fresh

### Context

The owner wants to replace a started session by a new one with a clean context, with one confirmation and one
fingerprint. D22 puts the write code behind the fingerprint, and ADR 0016 opens it for one request only. The phone
also cannot know a session's model, or whether the PC would refuse the new start.

### Options

| Option | For | Against |
|---|---|---|
| A. The app sends `/stop` and `/start` after one fingerprint | No new route | The write code stays open for a second request, against "one fingerprint per write"; a lost connection in between leaves nothing running; the refusals are known only after the stop. |
| B. One route: the relay checks, stops and starts | One write, one fingerprint; the checks come before the stop; finishes also when the phone is gone | A new route. |
| C. As B, and the phone sends project, account and model | No look into the record | The phone's old list decides what starts. |

### Decision

B. The security model stays as it is: whoever may call the route may already call `/stop` and `/start`, and
nothing can be started that `/start` would refuse.

14. **Route.** `POST /start-fresh {"id"}`, with the keys, lockout and limits of the other writes. The id is the only
    value taken from the request. Project, account and model come from the record (rule 7) and are looked up in the
    settings again.
15. **Checks first.** Before anything is ended, the relay makes the checks of `/start`, with two differences: a
    model must still be in the offered list, and only the session to be replaced (its record, and listeners with its
    session name) does not count as taking the account. A refusal leaves the session running.
16. **Then stop, then start.** The start follows only after a stop with the result "ended" (rule 11), and makes all
    checks of `/start` again. In between the relay waits at most 5 seconds until no listener has the account,
    because a child of the ended window can live a moment longer. Nothing is repeated and nothing is undone.
17. **Answers.** 201 `{"id","state":"starting","stopped":true}`. A refusal or failure whose outcome is certain has
    `"stopped": true` or `false` beside `error`: whether the old session was ended. An answer without `stopped`
    says nothing about it.
18. **Twice.** A second request for the same id while the first runs gets the same answer. Later the id is unknown:
    404, and nothing is ended or started.
19. **List.** `GET /starter` has `"startFresh": true`, by which the phone knows that the route exists, and for each
    session `session` (the session name) and `model` (`null` for none), both from the record.

### Consequences

- A model that was started without being in the offered list cannot be started fresh.
- If the project was renamed in the settings, the new session gets the new name, and so another thread.
- Another phone can take the account between stop and start. The answer is then `already starting` with
  `"stopped": true`, and there is still one session.
- A listener that outlives its session (see "Consequences" above, #154) makes the start fail with `already
  listening` after the stop.
- If the relay ends between stop and start, the old session is gone and no new one is started.
