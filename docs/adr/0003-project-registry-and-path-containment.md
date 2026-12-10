# ADR 0003: Project registry and path containment

- Status: Proposed (accepted when the owner approves the pull request of issue #4; `docs/adr/**`
  is owner-gated)
- Date: 2026-12-10
- Issue: #4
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
   command is always an argument array, never a shell string (ADR 0001).
3. The whole file is valid or none of it is used (all-or-nothing). A missing project folder marks
   only that project. Unknown fields give a warning, not an error.
4. The file is read at startup and on every request for the registry status; the latest read
   wins (no fallback to an older list). It is never written by Headquarters.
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
     device name (`CON`, `PRN`, `AUX`, `NUL`, `COM0`-`COM9`, `LPT0`-`LPT9`, with or without an
     extension, any case).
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
- CI runs on Linux. Windows-only behaviour (junctions, drive letters, case) is covered by
  platform-independent tests with `path.win32` plus Windows-only tests that run on the owner's PC;
  a Windows CI job would close the gap (follow-up, it changes a CI workflow).
- The drift check compares the registry and path modules in `src/server/` with this ADR.
