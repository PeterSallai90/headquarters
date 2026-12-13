# ADR 0010: Opening project files in the owner's editor

- Status: Proposed in the pull request of #92; accepted with it.
- Date: 2026-12-13
- Issue: #92
- Elaborates: ADR 0002 (request guard), ADR 0003 (path containment), ADR 0007 (settings file, native
  dialog), ADR 0009 (opening items in the default app). Widens D11 and D12 in one place each, approved
  by the owner on #92 (Q1 a, Q2 a, Q3 c; decision D17 in docs/decisions.md).

## Context

"Open" (ADR 0009) starts the PC's default app and therefore allows only viewer types. The owner also
wants to read source and text files (.html, .js, files without an extension) that "Open" refuses. The
safe way is to hand the file to one program the owner chose, as data. No editor takes a file other
than as an argument on its command line, so for the first time text derived from a request (the
checked path of a project file) reaches a started program's command line; D12 had ruled that out for
PowerShell. The chosen program's path is also shown on the Settings page, which D11 allowed only for
backup folders.

## Options for starting the editor (Windows)

| Option | For | Against |
|---|---|---|
| A. Start the configured `.exe` directly: `spawn(editor, [realPath])`, no shell | No interpreter in between; the path is one argument, quoted by Node/libuv; immediate start/fail result. | The path is on the editor's command line; each editor parses its own command line. |
| B. The ADR 0009 PowerShell pattern (path on standard input, the script starts the editor without shell execute) | PowerShell's command line stays fixed. | The editor still gets the path as an argument, so nothing is gained; half a second of start-up; one more parser. |
| C. Shell "edit" verb of the file type | No setting needed. | Per-type registry entries decide what runs; many types have no "edit" verb; not the owner's choice (Q1 a). |
| D. `cmd /c start` or any shell string | Short. | A shell parses the path; forbidden by ADR 0001. |

## Decision

**A**, with these rules.

1. **Setting.** The settings file of ADR 0007 rule 1 gains an optional section, for example
   `{ "version": 1, "backup": { ... }, "autoBackup": { ... }, "editor": { "path": "C:\\Program Files\\Notepad++\\notepad++.exe" } }`.
   It is read on its own (a wrong section means "not set" plus a notice; the other sections stay
   readable) and every write is a read-modify-write of the whole file in the one write chain, so saving
   one section never drops another. An older Headquarters drops the section on its next save.
2. **Editor program rule** (`checkEditorProgram`, one function, run on every save and again before
   every launch). The text is at most 1,024 characters, has no NUL and, on Windows, is a drive-letter
   path (`X:\...`; no UNC, `\\?\` or `\\.\` paths, no `:` after the drive, so no alternate data
   stream); elsewhere an absolute path (tests only; launching stays Windows-only). Its real path
   (`realpath`, so links and 8.3 names are resolved) must be a regular file, the last extension of both
   the typed and the real last segment must be `exe` (shape rule of ADR 0009 rule 2), the real path must
   not be equal to or inside a managed project folder, Headquarters' own folder or a backup folder
   (`isInside`, ADR 0003), and the real file name must not be on the fixed list of programs that run or
   hand on files instead of showing them (`REFUSED_EDITORS`: command and script hosts, Explorer and
   the shell's run helpers, installers, interpreters and web browsers; the list is in
   `src/server/editor-program.ts`; changing it takes an issue). The real path is
   what is saved. A refused save keeps the old value and answers a fixed message.
3. **Exception to ADR 0004 rule 8 (widens D11).** The editor program path may reach the page only in
   `GET /api/settings`, the editor save answer and the editor dialog answer. No other answer, page,
   log line or message carries it; the Files page learns only "no editor" or "could not be started".
4. **Exception to D12 (request data on a command line).** Only for this action, only to the program
   that passed rule 2, and only as exactly one argument element holding the real path that
   `resolveInProject` returned for a regular file. That path is absolute (`X:\` or `\\server\`), so it
   can never start with `-`, `/` or `@` and be read as a switch or response file; Windows names cannot
   contain `"`, so Node's quoting keeps it one argument for every standard command-line parser. No `--`
   separator is added (Notepad and others would open a file named `--`).
5. **The editor launcher** (`src/server/editor-launcher.ts`) is the fourth place that imports
   `child_process` (with `github/gh.ts`, `folder-dialog.ts`, `open-launcher.ts`). It calls `spawn` with
   the real editor path and `[realFilePath]`, `shell: false`, `windowsVerbatimArguments: false`,
   `detached: true`, `stdio: "ignore"`, working folder `%SystemRoot%` (never a project folder), and an
   environment copied from the server without names starting with `ELECTRON_`, `NODE_` or `npm_`
   (case-insensitive), so an Electron editor never runs as Node (`ELECTRON_RUN_AS_NODE`) and the server's
   Node and npm settings do not leak. Success is the `spawn` event, failure the `error` event, raced
   against a 10-second limit; then `unref()`; Headquarters never waits for the editor to close.
   `windowsHide` is **false**: Windows applies it to the first window of a GUI program too, so the
   editor would start invisible.
6. **Which files (Q3 c).** Any regular file, checked with `lstat` on the real path as in ADR 0009
   rule 3: no extension, size or content check, and Headquarters never reads the file. A folder answers
   400 "Only files can be opened in the editor."; anything else that is not a regular file (device,
   socket, a link that appeared after resolution) gets the same answer. The shell namespace rule of
   ADR 0009 rule 3 does not apply, because no shell is involved. The #46 allow-list is not changed.
7. **Route.** `POST /api/projects/:id/open-editor`, JSON body `{ "path": "<relative path>" }`, with the
   guards of ADR 0009 rule 6 (ADR 0002 guard, Origin required, JSON only, body limit, same-origin
   `Sec-Fetch-Site`). One editor launch at a time (its own flag, separate from "Open"); a second
   answers 409.
8. **Answers and logs** carry the requested name and fixed messages only; never an absolute path, the
   editor path, an `fs` or process error text. "No editor is set. Choose one in Settings." (409) and
   "The editor could not be started. Check it in Settings." (409) cover a missing, refused or failing
   editor. On platforms other than Windows the route answers 501; tests use a fake launcher.
9. **Choosing the editor.** The native dialog of ADR 0007 rule 6 gains a second fixed script for a
   program file (`FOS_FILEMUSTEXIST`, `FOS_PATHMUSTEXIST`, `FOS_FORCEFILESYSTEM`, `FOS_NOCHANGEDIR`,
   type filter "Programs (*.exe)", title "Headquarters: choose the editor program"), behind
   `POST /api/settings/editor-dialog` with body `{}`. The route picks the script; nothing from the request
   reaches the command line. Folder and program dialogs share one busy state (one dialog at a time) and
   the 5-minute limit. The answer is untrusted text and goes through rule 2 on save. Typing the path
   stays possible; the in-page folder browser stays folders-only (ADR 0007 rule 4).

## Consequences

- Nothing is written to a managed project; D4 is not touched. What the owner does in the editor
  (saving the file) is the owner's own action, as with "Open".
- The editor opens a file, not a folder, so editors such as VS Code do not load the project's
  workspace settings, tasks or recommended extensions.
- What the editor does with a file is outside what Headquarters can check; rule 2 keeps known runners,
  browsers and Explorer out, but an unusual program the owner picks is the owner's choice.
- The editor runs with the owner's rights and the server's environment (minus rule 5's names).
- Windows may show the editor window behind the browser (focus rules); accepted.
- Time-of-check gaps as in ADR 0003: a file swapped after the check is opened as data; an editor file
  swapped after the check needs write access to the program folder on the owner's PC.
- The drift check compares `src/server/editor-program.ts`, `src/server/editor-launcher.ts`, the editor
  section of `src/server/settings.ts`, the dialog modes of `src/server/folder-dialog.ts` and the
  open-editor and editor settings routes in `src/server/app.ts` with this ADR.
