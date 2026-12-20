# ADR 0013: Project discovery (scan and add)

- Status: Proposed in the pull request of #96; accepted with it.
- Date: 2026-12-16
- Issues: #96 (scan the projects folder), #97 (add one chosen folder, uses the same rules)
- Elaborates: ADR 0003 (registry, path containment; its rules 2 and 4 are amended for #96),
  ADR 0004 rule 8 (no paths on the page), ADR 0007 rules 4 to 7 and 9 (folder browser, dialog,
  hidden entries, read-only git) and rules 24 to 27 (projects folder setting).

## Context

The owner wants Headquarters to fill `config/local/projects.json` itself. That means reading
folders that are not registered yet, so the registry's path containment (ADR 0003) cannot apply
as it stands, and it means running git in those folders. The registry decides where Headquarters
reads and which commands it starts, so what is found must be shown and confirmed before it is
written (owner, #96 Q2 a). Folder contents (CLAUDE.md, package.json, git config) are untrusted text.

## Options

| Question | Option | For | Against |
|---|---|---|---|
| Git facts | A. Read `.git/config` and `.git/HEAD` as files | No process start. | Misses `.git` files (worktrees), includes, `insteadOf`; our own parser of git's format. |
| | B. Read-only git commands with the ADR 0007 rule 9 prefix | git is the source of truth; the runner exists. | Process starts: up to 5 per folder. |
| What "Add selected" sends | A. Folder names or paths from the page | Stateless server. | Paths would reach the page (#97); the page could send any path. |
| | B. A review id and row ids; the server keeps what it found | No path on the page; the server writes only what it showed. | Memory state; a review can expire. |
| Translations sign | A. Walk the folder tree for `.po` / `.ink.json` files | Also sees untracked files. | Depth and size limits are guesses; slow on big folders. |
| | B. `git ls-files` with fixed patterns | One call, reads the index only, ignores build output. | Untracked files are not seen (a suggestion only). |

## Decision

**B, B and B.** The rules:

1. **Two entry points, both owner clicks.** "Find projects" scans the projects folder (ADR 0007
   rules 24 to 27); "Add a project folder..." (#97) examines one chosen folder. Both are same-origin
   JSON POSTs through the write guard, because they start processes. Nothing runs at startup or in
   the background.
2. **Listing (scan only).** One `readdir` (with file types) of the real projects folder. An entry is
   examined only when its name passes `cleanSegment` (ADR 0003 addendum for #45, rule 2), `lstat`
   says it is a directory and not a link or junction, the name does not start with `.`, it has
   neither the Hidden nor the System attribute (`loadHiddenCheck`, ADR 0007 rule 7; any one of the
   two is enough here), and the name is not in the fixed skip list (`node_modules`,
   `$RECYCLE.BIN`, `System Volume Information`, `bower_components`, `vendor`). Entries are sorted by
   name (case-insensitive) and the first 200 are examined; `truncated` says more exist. Entries not
   examined are counted, never read.
3. **Reads per folder.** Only fixed relative names, each resolved with `resolveInRoot(<real folder>,
   <name>)` (ADR 0003 rule 3, so a link that leaves the folder is refused) and checked with `lstat`
   before use: `.git` (folder or file), `CLAUDE.md` (regular file; one `read` of at most 64 KiB,
   never the whole file), `.claude/agents` (folder), `project.godot` and `game/project.godot`
   (existence only), `package.json` (regular file under 1 MiB, then `JSON.parse`; only
   `scripts.dev` and `scripts.start` being strings is used). Nothing else is opened.
4. **Git (read only).** Through the existing runner (`createGhRunner({ command: "git" })`), every
   call with the ADR 0007 rule 9 prefix, 5 seconds and 64 KiB output each (1 MiB for `ls-files`):
   `rev-parse --show-toplevel` (must name the folder itself, `checkClone`; else "not a git
   project"), `remote get-url origin`, `for-each-ref --format=%(refname) refs/heads/develop
   refs/heads/main refs/remotes/origin/develop refs/remotes/origin/main`, `branch --show-current`
   (only when neither develop nor main exists) and `ls-files -z --cached -- *.po *.ink *.ink.json`.
   No fetch, nothing that writes or contacts a network. A folder without a usable GitHub remote
   stops after the second call.
5. **Recognition.**
   - Project: `.git` exists and rule 4's first call confirms it.
   - Name: first ATX heading (`#` to `######`, outside fenced code) in the 64 KiB read, cut at the
     first ` - `, ` – `, ` — ` or `: ` (the projects' headings read "<Name> – rules for AI
     contributors"), control and bidirectional-format characters removed, trimmed, cut at 80
     characters; empty: the folder name (also cut at 80).
   - Id: the folder name, Unicode-decomposed with combining marks removed, lower case, every run of
     characters outside `a-z0-9` replaced by `-`, hyphens trimmed, cut at 64 and trimmed again; it
     must pass `isProjectId`, otherwise "folder name cannot become an id".
   - Repo: from the `origin` URL in three forms: `https://github.com/<o>/<n>[.git]`, the `ssh://` form
     (user name, host `github.com`, path `/<o>/<n>[.git]`) and the short SSH form (user name, host
     `github.com`, a colon, then `<o>/<n>[.git]`). The host is compared without case, user info is
     ignored; the result must pass the registry repo rule. Anything else: "no GitHub remote". The URL
     itself is never shown, stored or logged (it may hold a token).
   - Default branch: `develop` if a local or `origin` branch of that name exists, else `main`, else
     the current branch, else `main`; it must pass the registry branch rule.
   - Stack: `project.godot` or `game/project.godot` = Godot; else `package.json` = Node; else
     unknown. AI team: `CLAUDE.md` file and `.claude/agents` folder both exist.
   - Suggested run: Godot `{ "command": ["godot", "--path", "."] }` (or `"game"` for
     `game/project.godot`) with `"opens": "window"`; Node with a `dev` script `["npm", "run", "dev"]`,
     else with a `start` script `["npm", "run", "start"]`, `"opens": "web"`; otherwise none ("No way
     to run set"). The words are relative: ADR 0012 rule 4 starts the command in the project folder,
     and command words reach the page (ADR 0012 rule 12), so they never hold a path.
   - Translations: `po` when `ls-files` lists a `.po` file, else `json-ink` when it lists `.ink` or
     `.ink.json`, else `none`.
6. **Groups.** Already registered: same real folder (both real paths, `isInside` both ways) or same
   repo (case-insensitive) as a registry entry; never changed. Cannot be added: not a git project,
   no GitHub remote, folder name cannot become an id, unreadable (an `fs` or git failure, or the
   scan's time limit). Can be added: the rest, ticked. Among new rows a repeated repo is unticked
   with "same repo as <name>"; a repeated or taken id gets `-2`, `-3`, ... This classification is a
   pure function; the writer checks again (ADR 0003 addendum for #96, rule 4).
7. **Limits.** At most 8 folders are examined at a time; a scan ends after 30 seconds, folders not
   finished by then are "unreadable" ("took too long"). One scan at a time: a second request while
   one runs gets the same result.
8. **Review store.** The server keeps each result in memory as a review: a random id, and per row an
   opaque row id with the real folder path and the entry it would write. At most 5 reviews, each
   for 30 minutes. "Add selected" sends `{ reviewId, rowIds }` only; an unknown or expired review
   answers "The list is out of date; click Find projects again." Only rows of group "Can be added"
   are written.
9. **What reaches the page.** Folder names (one segment, cut at 80), display names, repo, default
   branch, stack, AI-team flag, run words and `opens`, translations, group, reason and note. Never
   an absolute path, a remote URL or other text from project files. Messages and logs carry folder
   names and codes only (ADR 0003 addendum for #45, rule 5: `fs` errors are mapped to their code).
10. **Nothing is written to a scanned folder.** The only writes are the registry writer (ADR 0003)
    and the settings file (ADR 0007).

## Consequences

- Up to 5 git starts per folder; with 8 in parallel a folder of 200 repositories takes a few
  seconds on Windows. Plain folders cost no process start.
- A project whose `.git` folder belongs to another user is refused by git ("dubious ownership") and
  shows as "unreadable"; the owner fixes it with git, not Headquarters.
- Programs configured in a project's local `.git/config` can still run during the read-only git
  calls, as accepted in ADR 0007 rule 9; the scanned folders are the owner's own.
- Untracked translation files are not seen; the value is a suggestion the owner can edit.
- A server restart drops open reviews; the owner clicks "Find projects" again.
- The drift check compares `src/server/discover/`, `src/server/registry-writer.ts` and the
  discovery routes with this ADR.
