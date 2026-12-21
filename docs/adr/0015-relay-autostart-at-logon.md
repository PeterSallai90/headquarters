# ADR 0015: Relay autostart at logon (Windows)

- Status: Proposed in the pull request of #132; accepted with it.
- Date: 2026-12-21
- Issues: #132, epic #109; builds on #112 (relay) and #113 (`check-tailscale.ts`); the laptop follows in #120
- Elaborates: D22 (relay is a separate process per PC on localhost), ADR 0001 (tools import only `node:` modules)

## Context

The relay must be running when the phone calls, without the owner opening a terminal. It has to
run without a console window, restart after a crash without a fast loop, log without secrets, and
need no administrator rights and no new dependency.

## Decision

`tools/channel/autostart.ts install` registers one per-user Task Scheduler task "Headquarters
channel relay" (logon trigger, interactive token, least privilege, restart on failure, no time
limit, runs on battery) from an XML definition generated at install time. The task runs
`conhost.exe --headless node relay-supervisor.ts`. The supervisor runs `relay-server.ts` as a
child, restarts it after 1, 2, 4, 8, 16, 30 s (back to 1 s after a run of 60 s or more), stops after
5 exits within 60 s, logs to `<home>/.headquarters/channel/relay.log` (1 MiB plus one old file)
and stops on a stop file written by `uninstall`. The relay exits when its parent's IPC channel
closes, so it never outlives a killed supervisor. Settings the owner had set at install go to
`autostart.json` in the channel folder; the task XML holds none.

## Options for hiding the window

| Option | Window | Restart / stop | Verdict |
|---|---|---|---|
| A. `node.exe` directly | a console (or Terminal) window stays open | task tracks node | fails "no window" |
| B. node only: the task starts node, which re-spawns itself detached and hidden, then exits | short flash at each logon | the task ends at once, so Task Scheduler tracks and restarts nothing; stop only by pid | node-only fallback, worse |
| C. `conhost.exe --headless node ...` | none, and never handed to Windows Terminal | the task stays running while the supervisor runs | chosen |
| D. `wscript` plus a `.vbs` file | none | extra file | out: VBScript is being removed from Windows |

Fallback B is used if the owner's first install shows that `--headless` does not work on the PC
(it is a built-in but sparsely documented conhost switch, Windows 10 1809 and later).

## Consequences

- Windows only; runs only while the owner is logged on; no start before logon.
- `install` again after moving the repository, Node moving to another folder, or changing port, host, keys or store path.
- Two restart layers: the supervisor (tested with injected time) and the task's restart on failure (3 times per minute interval), so the worst case is bounded.
- The scheduler is called with argument arrays, only exit codes are used (its text is localised); `HQ_SCHTASKS_BIN` lets tests use a fake.
- Paths containing `"` or `%` are refused (Task Scheduler expands `%`).
