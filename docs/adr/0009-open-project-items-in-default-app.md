# ADR 0009: Opening project files and folders in the default app

- Status: Proposed in the pull request of #46; accepted with it.
- Date: 2026-12-13
- Issue: #46
- Elaborates: ADR 0002 (request guard), ADR 0003 (path containment and its #45 addendum), D12 (fixed
  PowerShell script, no request data in the command line). Applies the owner's decision on #46
  (option A, allow-list of safe types, 2026-12-11).

## Context

"Open" on the Files page makes the owner's PC start a program for a path chosen in the browser. A
project folder can hold executables, scripts, shortcuts and names built to trick a check (double
extensions, 8.3 short names, trailing dots, alternate data streams, links), and a pull request can
bring them in. The owner chose an allow-list of viewer types (option A). This ADR fixes how the
path is checked and how the operating system's handler is started, so later "open" features use
the same rules.

## Options for starting the handler (Windows)

| Option | For | Against |
|---|---|---|
| A. `cmd /c start "" <path>` | Short. | A shell parses the path (`&`, `^`, `%`); forbidden by ADR 0001. |
| B. `explorer.exe <path>` | No shell. | Explorer parses its own command line (commas and `/` switches); always exits 1, so "no program for this type" and failures cannot be reported. |
| C. `rundll32 url.dll,FileProtocolHandler <path>` | No shell. | Reads the raw command line; a known abuse tool; no result. |
| D. `ShellExecuteExW` through `node:ffi` | No process. | Experimental API; needs COM on the server's main thread and can block the event loop. |
| E. The fixed PowerShell pattern of D12: one fixed script, fixed argument array; the path goes in on standard input; the script calls the shell's default action (`Process.Start` with `UseShellExecute`, no error dialog) and prints one marker line | No request data on the command line; result codes for "no program", "missing" and failures; same pattern the owner accepted in D12. | About half a second of PowerShell start-up per click. |

## Decision

**E**, with these rules:

1. **One allow-list, one place.** `OPEN_EXTENSIONS` in `src/shared/open-rules.ts` is the only list;
   the UI (button shown) and the server (decision) use it. Extending it takes an issue.
2. **Matching.** The extension is the text after the last dot of a name. It must be 1 to 10 ASCII
   letters or digits (checked before lower-casing, so no Unicode case folding such as the Kelvin
   sign) and, lower-cased, be in the list. So no extension, a trailing dot or space, `a.png.exe`
   and `a.png:x` are refused; `a.exe.png` is a PNG (Windows also uses only the last extension).
3. **Checked on the real path.** The request path goes through `resolveInProject`. The item must
   exist; it is examined with `lstat` on the returned real path (which has no links). A folder is
   allowed; a regular file is allowed only when both the requested last segment and the real
   path's last segment pass rule 2 (so a link `x.png` to `tool.bat` and an 8.3 name `X~1.PNG` of
   `x.pngexe` are refused); anything else (device, socket, a link appearing after resolution) is
   refused. A segment of the real relative path that ends in `.{...}` (a shell namespace folder
   such as `x.{GUID}`) is refused.
4. **Only the real path is opened**, never the requested text or the link.
5. **The launcher** (`src/server/open-launcher.ts`) is the third place that starts a process (with
   `github/gh.ts` and `folder-dialog.ts`): `execFile` of the absolute `powershell.exe` path with a
   frozen argument array (`-NoLogo -NoProfile -NonInteractive -Sta -EncodedCommand <fixed script>`; STA because the shell may use COM),
   `shell: false`, `windowsHide: true`, working folder `%SystemRoot%` (never a project folder, so
   a viewer does not search a project for DLLs), a time limit, and the path as one base64 line of
   UTF-8 on standard input. The script uses the default verb (what a double click does), no error
   dialog, keeps Windows zone checks, and prints exactly one `HQ-OPEN ...` line.
6. **Route.** `POST /api/projects/:id/open`, JSON body `{ "path": "<relative path>" }`, behind the
   ADR 0002 guard, the write-route rules (Origin required, JSON only, body limit) and the
   same-origin `Sec-Fetch-Site` check. One launch at a time on the server; a second answers 409.
7. **Answers and logs** carry the requested name and fixed messages only; never an absolute path,
   an `fs` or PowerShell error text.
8. On platforms other than Windows the launcher reports "not supported" (501); tests use a fake.

## Consequences

- Nothing is written to a managed project; D4 is not touched.
- What runs is the program the owner's PC associates with an allowed type. A changed association,
  or a viewer with its own flaws (an SVG opened in a browser, a media player bug), is outside what
  Headquarters can check; accepted with option A.
- A folder with a `desktop.ini` that points to a registered shell extension opens that extension's
  view; Explorer honours it only for folders with the Read-only or System attribute, which git does
  not set; accepted.
- Time-of-check gap as in ADR 0003: a file swapped after the check is opened by its (allowed)
  extension, so at worst a viewer gets unexpected content.
- The drift check compares `src/shared/open-rules.ts`, `src/server/open-launcher.ts`, the open
  route in `src/server/app.ts` and its helper with this ADR.
