# ADR 0003: Project registry and path containment

- Status: Accepted (owner approved PR #21, 2026-12-10)
- Date: 2026-12-10
- Issue: #4
- Amended: 2026-12-16, #48 (owner decision): registry rule 2, the optional `run.opens` field.
- Amended: 2026-12-16, #96 (owner decision on #96, Q2 a and Q4 a): registry rule 2 (`run` is
  optional) and rule 4 (Headquarters may append to the registry through one writer); see the
  addendum for #96 at the end.
- Elaborates: ADR 0001, section "Security" ("Every file access is resolved (real path) and checked
  to lie inside a registered project root"). It changes nothing in it; it fixes the exact rules so
  every later feature uses the same check.

## Context

Every later feature (story graph, translation editor, change pull requests, AI statistics per
project) reads or writes files in the owner's managed projects. Which folders those are comes from
a local file the owner edits by hand. A path from the UI, from GitHub or from another project's
files can try to leave the project folder: `..` segments, absolute paths, other drives, UNC and
device paths, links (symlinks, junctions), and Windows name rules (case-insensitivity, trailing dots
and spaces, reserved device names, alternate data streams). One shared check, written and tested
once, is safer than a check per feature.

## Options

| Option | For | Against |
|---|---|---|
| A. Lexical check only (`path.resolve` + prefix compare) | Simple, no file system access. | Links and Windows name tricks bypass it; a plain string prefix treats `cozy-old` as inside `cozy`. |
| B. Real-path check only (`realpath` of the target) | Catches links, 8.3 names, case. | Fails for paths that do not exist yet (new files); input like `C:x` or `\\?\` reaches the file system before any rule. |
| C. Both: strict lexical rules on the input first, then a real-path check on the deepest existing ancestor; one shared function | Refuses bad input before the file system sees it; catches links for existing and new paths. | More code; still a time-of-check gap (see Consequences). |

Registry format options: JSON (built in, `JSON.parse`), JSONC/YAML/TOML (comments, but a parser
dependency). Validation options: hand-written validator, or a schema library such as zod (a
runtime dependency, escalation trigger).

## Decision

**C, and a JSON registry with a hand-written validator (no new dependency).**

### Registry

1. The registry is `config/local/projects.json` (gitignored), a JSON array of project objects;
   `config/projects.example.json` (committed) shows the format with made-up values only.
2. Fields: `id`, `name`, `folder`, `repo`, `defaultBranch`, `run`, `translations` (issue #4).
   `run` is either `{ "url": "http(s)://..." }` or `{ "command": ["program", "arg", ...] }`; a
   command is always an argument array, never a shell string (ADR 0001). A command may add
   `"opens": "web"` (the default when absent: the program serves a local web address) or
   `"opens": "window"` (the program opens its own window, for example a game engine); any other
   value, or `opens` next to `url`, is an error of the `run` field. How each value is run is in
   ADR 0012. `run` is optional (#96): a project without it is valid and shows "No way to run set";
   nothing is ever started for it. `"run": null` is an error (leave the field out instead).
3. The whole file is valid or none of it is used (all-or-nothing). A missing project folder marks
   only that project. Unknown fields give a warning, not an error.
4. The file is read at startup and on every request for the registry status; the latest read
   wins (no fallback to an older list). Headquarters writes it in one way only (#96): the registry
   writer appends new project objects after the owner confirmed them on the review screen
   ("Add selected"). It never changes, reorders or removes an existing entry, never writes when
   the current file is invalid, and writes atomically (addendum for #96).
5. Output objects are built field by field from known keys; input objects are never spread or
   merged into others.

### Path containment: `resolveInProject(projectId, relativePath)`

Every access to a file in a managed project goes through this one function. It refuses unless all
rules hold:

1. The project id is registered, the registry is valid and the project folder exists.
2. Lexical rules on the input, the same on every platform:
   - both `/` and `\` are separators;
   - refused: a leading separator (absolute, root-relative, UNC `\\server\share`, device paths
     `\\?\` and `\\.\`), a drive prefix (`C:\x`, `C:x`), a NUL or control character;
   - `""` and `.` segments are dropped; `..` removes the previous segment and is refused when there
     is none (so `a/../../x` is refused, `a/../b` is allowed);
   - every remaining segment is refused if it contains `:` (drives, alternate data streams) or any
     of `< > " | ? *`, ends in `.` or a space (Windows strips these), or is a Windows reserved
     device name (`CON`, `PRN`, `AUX`, `NUL`, `COM0`-`COM9`, `COM¹²³`, `LPT0`-`LPT9`, `LPT¹²³`, `CONIN$`, `CONOUT$`, with or
     without an extension, any case).
3. Real-path rule: the project root is the real path of the registered folder (computed on each
   call). The deepest existing ancestor of the lexical target is resolved with `realpath`; it must
   be inside the real root. The returned path is that real ancestor plus the remaining clean
   segments, so it contains no `..` and no link.
4. "Inside" is decided with `path.relative(root, p)`: inside when the result is empty, or is not
   absolute, not `..` and does not start with `..` plus a separator. Never with a string prefix.
   This makes `cozy-old` outside `cozy`, other drives and UNC paths outside, and on Windows case
   differences equal (both sides are real paths, and `path.win32.relative` compares without case).
5. Refusals are a `PathRefusedError` with a reason code and a plain message that contains no
   absolute path.

## Consequences

- Later features take the registry object (dependency injection through `createApp`) and call
  `resolveInProject`; any `fs` call on a managed project with a path that did not come from it is
  a review finding.
- Time-of-check gap: a link created between the check and the use is not caught. Accepted for a
  single-user local tool; write features use the returned path at once and do not re-join input
  to it.
- Hard links to files outside the folder cannot be detected by path checks; accepted (creating
  them needs local access already).
- Some legal names (a file ending in a dot, `aux.txt`, a name with `:` on Linux) are not reachable
  through Headquarters; accepted for the safety of one rule set on every platform.
- CI runs on Linux, and `test:node` also runs on `windows-2025` (#22). Windows-only behaviour
  (junctions, drive letters, case) is covered by platform-independent tests with `path.win32` plus
  Windows-only tests that run in that job and on the owner's PC.
- The drift check compares the registry and path modules in `src/server/` with this ADR.

## Addendum for #45 (listing a project folder, read-only)

- Status: Proposed in the pull request of #45; accepted with it.
- It changes no rule above; it fixes how a folder listing (the Files page, and #46 after it) applies
  them, so every listing reads the same things in the same way.

1. **The folder.** The requested folder is resolved with `resolveInProject` and read with one
   `readdir` (with file types). No other `fs` call receives text from the request.
2. **The entries.** An entry is reached only as `path.join(<resolved folder>, <name>)`, where the
   name comes from that `readdir` and passes the lexical rules as exactly one segment
   (`cleanSegment(name)` in `src/server/project-path.ts`). A name that fails is listed by name only
   and is never passed to `fs`: Windows would strip a trailing dot or space and reach another entry.
3. **Only metadata, only what is shown.** Entries are read with `lstat` (never `stat`, `open` or a
   read), and only the entries of the requested page; sorting uses the `readdir` types. No file
   content is read.
4. **Links (symlinks and junctions).** A link is checked before anything of its target is used:
   first lexically from `readlink` (a target that is a UNC or device path, on another drive or
   outside the real project root is refused without the target being touched), then with
   `resolveInProject` on the link's relative path. Only the real path that call returns is passed
   to `stat`. A refused or unresolvable link shows no size, date or type of its target.
5. **Relative only.** Answers, messages and logs carry entry names and relative segments only.
   `fs` errors are mapped to their `code`; their messages, which contain absolute paths, are never
   sent or logged.
6. No Hidden/System attribute filtering here; that rule (D12) belongs to the settings folder browser.

Consequences of the addendum: resolving a link whose target looks inside still lets the operating
system open the target to find its final path (no content, size or date is read); the lexical
pre-check may refuse a link that is really inside when its target is written with an 8.3 short name
or another case (refusing is the safe side); a link to a folder sorts with the files, because types
come from `readdir` and targets are resolved only for the rows of the page.

## Addendum for #96 (the registry writer)

- Status: Proposed in the pull request of #96; accepted with it. Approval basis: the owner's
  answers on #96 (Q2 a: write only after "Add selected"; Q4 a: `run` optional).
- How projects are found and offered is in ADR 0013; this addendum fixes only how the file is
  written.

1. **One writer.** `createRegistryWriter(...).append` in `src/server/registry-writer.ts` is the only
   code that writes `config/local/projects.json`. It runs inside one in-process write chain (one write at a time);
   every call reads the file again inside the chain, so two clicks on "Add selected" or two tabs
   never add the same folder twice.
2. **Only on a valid file.** Missing file: it is created (with `config/local/`) as a new list.
   Any other state that `loadRegistry` reports as not ok (empty, invalid JSON, not a list, invalid
   projects, too large, unreadable): nothing is written and the answer says to fix the file
   first. The owner's file is never overwritten or "repaired".
3. **Append only, existing bytes kept.** The new text is the old text up to the end of the last
   existing entry (or the `[` of an empty list), unchanged byte for byte (including a BOM, tabs and
   line endings), then `,` (when entries exist), the new objects and the old closing `]` with
   everything after it. The new objects use the file's line ending (CRLF when the file has one)
   and two-space indentation. Before writing, the new text must pass `parseRegistry`, hold exactly
   the old projects (deep-equal, same order) followed by the new ones, and keep the old prefix
   unchanged; otherwise nothing is written (`internal`).
4. **New objects** are built field by field in the order `id`, `name`, `folder`, `repo`,
   `defaultBranch`, `run` (left out when there is no suggestion), `translations`. `folder` is the
   real path of the folder. Duplicates are checked again against the file just read: same real
   folder (both sides real paths, compared with `isInside` both ways, so case and short names are
   equal), or same repo (case-insensitive), is skipped and reported; an id already taken gets the
   next free suffix (`-2`, `-3`, ...).
5. **Atomic write.** Temp file in the same folder (`wx`), `sync`, `rename` with the retries of
   ADR 0007 rule 1, temp removed on failure, old file intact on any failure. The helper is shared
   with the settings file (`src/server/atomic-file.ts`).
6. **After the write** the registry is reloaded (`registry.reload()`), so the project list shows the
   new projects without a restart; the all-or-nothing rule 3 is unchanged.
7. **No paths out.** Answers name projects by display name and folder name; logs carry codes and
   counts only.

Consequences of the addendum: formatting and order of the owner's entries survive every write; a
second Headquarters server writing at the same moment is not serialised (the later rename wins and
may drop the other's new entries, but the file is always complete and valid; accepted for a
single-user tool); a file the owner edits while the review screen is open is read again before
the write, so the owner's edit is kept.
