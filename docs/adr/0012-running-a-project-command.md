# ADR 0012: Running a project's command

- Status: Proposed in the pull request of #48; accepted with it.
- Date: 2026-12-13; amended 2026-12-16 (rule 13, programs with their own window; owner decision
  after the hand test of #48)
- Issue: #48
- Elaborates: ADR 0001 (child processes: argument arrays, no shell), ADR 0002 (request guard),
  ADR 0003 (registry `run.command` and `run.opens`, read only), ADR 0004 rule 8 (which fields
  reach the page). It changes no rule in them.

## Context

The owner wants to start and stop a managed project's development command (for example
`npm run dev`) from its project home. For the first time Headquarters keeps a long-running process
of another project alive, reads its output, and must end it together with every process it started.
Three platform facts shape the design:

- Windows cannot start `.cmd` and `.bat` files without a shell (Node refuses them with `EINVAL`
  since the 2024 "BatBadBut" fix), and `npm` and `npx` are `.cmd` files there. A bare name such as
  `npm` is searched only as `.com` and `.exe`.
- Windows has no process groups that a signal can reach from outside the console, and a console
  program cannot be asked politely to stop from another console. `taskkill /T` ends a process tree.
- On Linux and macOS a child started in its own process group can be ended as a group with one
  signal, also after the first process exited.

## Options

Starting `npm` and `npx` on Windows:

| Option | For | Against |
|---|---|---|
| A. `cmd.exe /d /s /c` with escaped arguments | Runs every `.cmd`. | A shell; cmd escaping is the bug class behind BatBadBut; breaks ADR 0001. |
| B. Start `node` with npm's own `npm-cli.js` / `npx-cli.js` (what `npm.cmd` does) | No shell; argument array kept. | Must find npm's folder; other `.cmd` programs (yarn, pnpm) stay unsupported. |
| C. Owner writes `["node", "node_modules/vite/bin/vite.js"]` | Nothing to build. | Every project's registry differs from its README; `npm run dev` is the normal case. |

Ending the process tree on Windows:

| Option | For | Against |
|---|---|---|
| A. `taskkill.exe /PID <pid> /T /F`, absolute path, argument array | Built in, small, tested in the Windows CI job. | Ends the tree only while the first process lives; a hard kill of Headquarters leaves the command running. |
| B. Job object with kill-on-close through `node:ffi` | Also covers a hard kill of Headquarters and children whose parent already exited. | Experimental API, native handles, a race before the process is assigned; larger than the rest of the feature. |

## Decision

**B for starting, A for stopping.** The rules:

1. **Source.** The command is only `run.command` of the registry (ADR 0003), read again on every
   start. The browser sends the project id only. The registry is never written.
2. **No shell.** `spawn(file, args, { shell: false, windowsVerbatimArguments: false })`; never a
   string command line, never `cmd.exe` or `sh -c`.
3. **Program on Windows.** `npm` and `npx` (any case, with or without `.cmd`) are started the way
   `npm.cmd` does it: the `node.exe` in the npm folder if there is one, else `node` from `PATH`, with
   `<npm folder>\node_modules\npm\bin\npm-cli.js` (or `npx-cli.js`) as the first argument; the npm
   folder is the first `PATH` folder that holds `npm.cmd` and that file, else the folder of the
   running Node. Any other program ending in `.cmd` or `.bat` is refused before start with a plain
   sentence. Everything else is passed to `spawn` unchanged.
4. **Folder.** The working directory is the real path of the registered project folder, checked to
   be an existing folder just before the start. No other path from anywhere is used.
5. **Environment.** The server's environment without names matching `npm_*`, `INIT_CWD`,
   `NODE_OPTIONS`, `NODE_ENV` and `HQ_*` (case-insensitive), plus `NO_COLOR=1` and `FORCE_COLOR=0`.
   It is never shown or logged.
6. **Process tree.** On Linux and macOS the child starts with `detached: true` (own process group);
   stop sends `SIGTERM` to the group and `SIGKILL` 5 seconds later if the first process has not
   exited; after the first process exits on its own the group gets one `SIGKILL` so no child of the
   run remains. On Windows the child starts with `detached: false` and `windowsHide: true` (`false`
   for `opens: "window"`, rule 13; it shares Headquarters' console, so Ctrl+C and closing the
   console reach it too); stop runs
   `%SystemRoot%\System32\taskkill.exe /PID <pid> /T /F` at once, because a console program cannot
   receive a polite stop from outside. A pid is only used while the child's `exit` event has not
   come (the operating system keeps the pid reserved until then).
7. **Only our processes.** Headquarters ends only process ids and groups it started. A port held by
   another program is reported, never ended.
8. **One run per project**, any number of projects. The start claims the project's slot before its
   first `await`, so parallel requests start at most one process. No state is written to disk; after
   a restart every project is "Stopped".
9. **Shutdown.** SIGINT, SIGTERM and SIGHUP stop every run (SIGHUP at once with force, the others
   with the 5 second rule) before the server closes; a second SIGINT and the `exit` event force-end
   every remaining run synchronously.
10. **Output.** Held in memory only: the last 200 lines of stdout and stderr in arrival order, each
    line cut at 2,000 characters, the unfinished line of each stream bounded the same way; escape
    sequences and control characters removed. Output is data: rendered as React text, never logged.
11. **Local address.** The first `http://localhost:<port>` or `http://127.0.0.1:<port>` in the output
    (after escape sequences are removed) becomes `http://<host>:<port>/`; no other host, scheme or
    path is used. The server checks it with a GET to that origin only (2 seconds, no redirects
    followed, body discarded), once per second until it answers or the run ends. Only for
    `opens: "web"`; rule 13 for `opens: "window"`.
12. **Requests.** `GET /api/projects/:id/run` reads; `POST .../run/start` and `POST .../run/stop`
    take the body `{}` only, through the write guard (Origin required, JSON, size limit) and the
    same-origin `Sec-Fetch-Site` check. The command words and the local address reach the page
    (ADR 0004 rule 8 allows it for this screen); the folder path and the environment never do.
13. **Programs with their own window.** With `"opens": "window"` in the registry (ADR 0003) the
    program is a desktop program, not a web server. It starts with `windowsHide: false` so Windows
    shows its window (with `true` Windows passes SW_HIDE and programs such as Godot honour it); the
    other spawn options and the stop rules (6, 7, 9) stay the same. Rule 11 is skipped: no address
    is looked for or checked and no "no address yet" note is set. The run status carries
    `opens`, so the page shows no Open link and no waiting text. The value is read with the
    command on every start; a running program keeps the value it was started with.

## Consequences

- The project's own code runs as the owner left it in the folder (accepted in ADR 0003 and the
  requirements of #48); Headquarters adds no git action and no file write of its own.
- Projects whose command is a `.cmd` other than npm/npx (yarn, pnpm, a project script) need a
  `node ...` command in the registry; the refusal sentence says so.
- On Windows a hard kill of Headquarters (Task Manager, power loss) leaves a started command
  running, and children whose parent exited on its own are not found by `taskkill /T`. A job object
  (option B) is the follow-up if this shows up in practice; it needs no change to these rules.
- On Linux and macOS a child that leaves its process group on purpose (`setsid`) is not ended.
- `windowsHide: false` lets a console program that runs while Headquarters has no console of its
  own open a console window; `opens: "window"` is meant for desktop programs, where that is the
  point. On Linux and macOS the flag changes nothing at spawn time (the window appears through the
  inherited `DISPLAY` or `WAYLAND_DISPLAY`); only the address handling differs.
- Stopping a desktop program on Windows is a forced end (rule 6), like any other run: it gets no
  chance to ask about unsaved work. Closing its window by hand ends the run normally.
- The drift check compares `src/server/run/` and the shutdown code in `src/server/main.ts` with
  this ADR.
