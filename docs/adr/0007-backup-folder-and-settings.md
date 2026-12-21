# ADR 0007: Backup folder and settings

- Status: Proposed
- Date: 2026-12-13
- Issue: #71 (split from #63); reused by #63, #67 and #68
- Elaborates: ADR 0002 (request guard), ADR 0003 (registry, path containment) and ADR 0004 (API
  answers). Narrows rule 8 of ADR 0004 in one place (rule 3 below), approved by the owner on #63
  (Q1 a, decision D11 in docs/decisions.md).

## Context

Backups need a folder the owner chooses. Headquarters therefore needs its first setting that it
writes itself, a check that keeps the backup away from the projects it protects, and a folder
browser, because a non-developer should not have to type a path.

## Decision

1. **Settings file.** `config/local/settings.json` (gitignored), for example
   `{ "version": 1, "backup": { "folder": "D:\\HQ-Backups" } }`. Headquarters writes it with a
   temp file, `sync` and `rename` (retried on `EPERM`, `EBUSY` and `EACCES`), one write at a time.
   The old file stays intact when a write fails. Reading never throws: a missing file means "not
   set"; an unreadable file or a wrong shape means "not set" plus a notice. Unknown keys are
   dropped. The settings file and the project registry are written by two separate writers with
   their own chains; the registry is written only by the registry writer of ADR 0003 (rule 4 and
   its addendum for #96), never by the settings code. (Amended for #96; before it the registry was
   read-only.)
2. **Backup folder rule.** The folder is never equal to, inside, or containing a managed project,
   Headquarters itself, or another backup folder. Overlap uses `isInside` (ADR 0003), never a
   string prefix, on real paths. It is checked on save and again before every backup run, by the
   same function (`checkBackupFolder`). A folder on the same drive as a project is allowed with a
   warning. The folder is saved as its real path. The write probe (a short-lived file in the
   folder) runs only on the save (POST), never on a GET, because a GET must not change anything.
3. **Exception to ADR 0004 rule 8.** The backup folder path (saved or typed) and the drive and
   folder names shown by the folder browser may reach the page. Project folder paths, the registry
   file path and the settings file path never do; messages name projects by display name. The
   folder browser refuses to list a managed project's folder.
4. **Folder browser.** It lists drives and folder names only, never files. Links and junctions that
   point to a folder are listed (OneDrive placeholders are such links); broken links and links to
   files are left out. Opening one is checked by its real path like any other folder. At most 2,000 names are returned (`truncated` says more exist). Reading a folder is
   limited to 5 seconds. On Windows each drive letter is probed with `stat`, raced against 2
   seconds; a drive that does not answer is listed as unavailable. At most one probe per drive
   letter is in flight, because a hung network drive holds one of the four libuv pool threads and
   repeated clicks would otherwise stall every other file access of the server.
5. **Read routes touch the file system only for the owner's page.** The folder browser accepts only
   drive-letter paths on Windows (absolute paths elsewhere), never UNC paths: a request from any
   website must not make the server contact a network share. (Typing a UNC path for the save stays
   allowed.) `GET /api/folders` and `GET /api/settings` refuse `Sec-Fetch-Site: cross-site`.
   The browser also refuses a folder whose real path (junctions, short names) is a project folder,
   and the settings read never returns a stored folder that lies inside or contains a project.
6. **Native folder dialog (#73).** On Windows the server may start Windows PowerShell to show the
   Explorer-style folder window: one fixed script (sent with `-EncodedCommand`, compiled C# for the
   Windows dialog, so the first window takes 1-2 seconds), an absolute path to `powershell.exe`, a
   constant argument array, `shell: false`, nothing from a request on the command line.
   `POST /api/settings/folder-dialog` takes only `{}` as a same-origin JSON request, one dialog at a
   time, 5 minutes at most, killed when the server stops. The answer is untrusted text (ASCII
   protocol, base64, length limits, then the normal folder check on save). A page that goes away
   does not end the dialog; the button reports it as busy until it closes or the limit ends it.
   `child_process` is imported only by `gh.ts` and `folder-dialog.ts`.
7. **Hidden system entries (#73).** The folder browser leaves out entries with both the Hidden and
   System attributes, read with the built-in `node:ffi` of Node (experimental; only in
   `win-attributes.ts`; two read-only kernel32 calls; local drives only). If it cannot be loaded,
   everything is listed as before.

## Consequences

- #63 adds the backup run, layout and manifest to this ADR as an addendum.
- A hung network drive can still hold one pool thread until the operating system gives up; this is
  accepted.
- A folder may change between the check and the use; accepted as in ADR 0003, and the check is
  repeated before every run.
- Node prints one "experimental" line for FFI the first time a folder is listed on Windows; if a later
  Node changes FFI, hidden entries show again until fixed (the Windows CI test reports it).
- The dialog needs PowerShell and the .NET compiler of Windows; if blocked, the page says so and typing
  and the in-page browser remain.

## Addendum for #63 (backup run)

Added by the pull request of #63. Rules 8 to 15 continue the numbering of the decision above.

8. **What is copied.** Per managed project: (a) every file git ignores, except the fixed exclusion list
   (rebuildable folders, build and test output, logs, operating system clutter); (b) the files that match the
   fixed always-included patterns (`CLAUDE.md` at any depth, `.claude/`, `docs/`, CI and tool settings),
   whether committed (`tracked`) or new (`untracked`); the exclusion list wins. Nothing else: source code,
   story, tests and assets stay with git and GitHub. Both lists are data in `src/shared/backup-rules.ts`,
   shown in the "What is backed up" panel, so the panel and the matching cannot differ. Patterns are
   case-insensitive, anchored at the project root unless they start with `**/`; `*` never crosses `/`; a
   trailing `**` means the contents of a folder (one or more segments).
   Build caches of Android projects (`.gradle/`, `.kotlin/`, `.cxx/`) are excluded; signing keys,
   `local.properties` and `keystore.properties` are ignored files and stay in the backup. Only project folders
   are read: the channel relay keys file, message store, presence files and Tailscale config live outside them
   and are not backed up (after a restore run `relay-server.ts --make-keys` and enter the new values in the app).
9. **Git commands (read only).** Every call starts with `git --no-optional-locks -c core.fsmonitor=false
   -C <real root>`: no refresh of `.git/index`, and the file system monitor program the project configured is switched off.
   Other programs configured in the project's local `.git/config` (for example clean filters) can still
   run, because git reads that file; the projects are the owner's own. Calls:
   `rev-parse --show-toplevel` (must equal the project's real root, otherwise `not-a-repo`),
   `status --porcelain=v1 -z --ignored=matching --untracked-files=all --no-renames --ignore-submodules=all`
   (`!!` ignored entries, `??` untracked files) and `ls-files -z --cached` (tracked files). Rejected:
   `ls-files --others --ignored --exclude-standard` without `--directory` (lists every file of
   `node_modules`), with `--directory` (also lists a parent folder whose contents are all ignored), and our
   own `.gitignore` parser (wrong in edge cases; git is the source of truth). The commands run through the
   existing runner (`execFile`, argument array, no shell, timeout and output cap). No GitHub call is made.
10. **Layout and manifest v1** (the contract for #67 restore and #68 automatic backup):
    `<backup folder>/<project id>/<YYYY-MM-DD_HHMMSS>/files/<relative path>` and, beside `files/`,
    `headquarters-backup.json` with `format`, `version` 1, `kind` (`manual` here, `auto` for #68), `project`,
    `backupId`, `createdAt`, `rules`, `files` (`path`, `source` = `ignored` | `tracked` | `untracked`, `size`,
    `mtime`, `sha256`), `excluded`, `skipped` and `totals` (with `bySource`). The folder name is local time;
    sorting uses `createdAt`. The manifest is written last, so a backup is complete only with a valid
    manifest whose `project` and `backupId` match its folders. Restore offers only `source: "ignored"`
    entries; tracked and untracked entries are a reference copy.
11. **Reading projects.** Never through a link. Folders are walked without entering links or junctions;
    every other path must resolve (through the project's real root, ADR 0003) to itself. Excluded folders
    are not entered. A file is copied by stream through SHA-256 and checked again afterwards: if its size or
    time changed it is copied once more, and if it changes again it is skipped as `changed`, so the manifest
    only holds sizes and hashes of complete copies. A file that cannot be read is skipped and listed.
    Limits: 200,000 files per project, depth 64. Nothing is written, touched or locked in a project.
12. **Writing the backup folder.** Only below the checked real backup folder: the project folder, a dated
    folder created without `recursive` (an existing one gives `exists` and is never written into or
    removed), `files/...` paths opened with `wx`, and the manifest. A failure on the backup side
    (`ENOSPC` gives `disk-full`, a lost drive `backup-folder-unreachable`, anything else `write-failed`)
    stops that project and removes the dated folder that this call made; earlier backups are never touched.
13. **Deleting a backup.** Only `removeBackup` (besides the cleanup in rule 12), and only when: the id has
    the shape `YYYY-MM-DD_HHMMSS`; it is a direct child folder of `<root>/<project id>`, not a link; its
    manifest is valid for this project and id with `kind: "manual"`; it is the oldest of the complete
    manual backups; more than 5 complete manual backups exist; no run is active. The owner answers a
    question that names the backup ("Remove the backup of <date>?"); no answer keeps everything.
14. **One run lock.** One backup run at a time per server (#68's scheduler will share it). A run that
    waits for the owner's answer about a large backup (over 1 GB, decimal) does not block: a new run
    replaces it, and after 15 minutes without an answer it is cancelled. Runs live in memory; a restart in
    the middle of a copy leaves a dated folder without a manifest.
15. **Local log.** `data/backups.jsonl` (gitignored): time, project, backup id, result, file count, size
    and skipped count per project and run, plus one line per removed backup. Never file names, paths or
    contents. If a line cannot be written the run summary says so.

Consequences of the addendum: a crash in the middle of a copy leaves a dated folder without a manifest; it
is never counted, listed or deleted automatically, and the owner can delete it by hand. Nested git
repositories inside an ignored folder are copied whole. A file that changes all the time (for example
`.claude/state` during an agent run) may end up listed as skipped `changed`. Backups hold secrets in plain
files: the Settings page warns about it, and folder permissions are left to the owner.

## Addendum for #68 (automatic backup)

Added by the pull request of #68. Rules 16 to 23 continue the numbering above. The owner asked for automatic
deletion without a question on #63; manual backups keep rule 13.

16. **Settings section.** The settings file keeps `version` 1 and gains an optional section, for example
    `{ "version": 1, "backup": { "folder": "D:\\HQ-Backups" }, "autoBackup": { "enabled": true,
    "frequency": "daily", "folder": "E:\\HQ-Auto", "keep": 5 } }`. `frequency` is one of `hourly`, `6-hours`,
    `daily`, `weekly` (1, 6, 24 and 168 hours after the last automatic backup, not a time of day); `keep` is a
    whole number from 1 to 99; defaults: off, `daily`, no folder, 5. Each section is read on its own: a wrong
    `autoBackup` section means "off" plus a notice and leaves the backup folder readable. Every write is a
    read-modify-write of the whole file inside the one write chain of rule 1, so saving one section never
    drops the other. An older Headquarters ignores the section and drops it on its next save.
17. **Two backup folders, never overlapping.** The automatic backup folder follows rule 2 and must also not
    be equal to, inside or containing the manual backup folder, and the other way round; both saves and
    every run pass the other folder to `checkBackupFolder` (one helper builds the context, so no call site
    passes an empty list by mistake). The automatic backup folder path may be shown in the UI like the
    backup folder (D11, rule 3). Switching automatic backup off never needs the stored folder to be
    reachable.
18. **Scheduler.** One in-memory scheduler (`src/server/backup/scheduler.ts`) runs only while the server
    runs. It checks once 10 seconds after the server listens, then every minute against the wall clock (so
    sleep and clock changes cannot stretch a timer), and at once after the automatic backup settings are
    saved. A project is due when `now >= max(last automatic backup, last attempt) + frequency`; "last
    automatic backup" is the `createdAt` of the newest complete `kind: "auto"` backup of the project in the
    current automatic backup folder (a time in the future counts as now), "last attempt" is kept in memory
    for runs that failed or found nothing. So a start after a long pause makes exactly one catch-up run,
    missed runs are never repeated, and a failed project is tried again one interval later. No cron
    library, no Windows task, no service.
19. **One lock for three actors.** Manual runs, automatic runs and restores share the lock of rule 14 and
    ADR 0008 rule 6 (check and set in the same tick, before any `await`). A manual start while an automatic
    run is active answers 409 (`auto-active`) and writes a log line. An automatic run that finds the lock
    taken (a manual run, also one that waits for the large-backup answer, or a restore) is deferred: one
    `deferred` log line per due cycle, tried again every minute. An automatic run never asks the owner
    anything (no large-backup question) and never replaces a waiting manual run. Saving either backup
    folder or the automatic backup settings answers 409 while any run or restore is active. A run works on
    the settings it read at its start.
20. **Automatic run.** Same scan, rules, copy, layout and manifest v1 as rules 8 to 12, with
    `kind: "auto"`, into `<automatic backup folder>/<project id>/<YYYY-MM-DD_HHMMSS>/`. Restore lists both
    folders and names the folder in its request.
21. **Automatic deletion.** Only `pruneAutoBackups`, only inside an automatic run that holds the lock, only
    for a project whose copy in this run ended `done` or `done-with-skips`, only in the checked real
    automatic backup folder, and only a folder that: has the id shape; is a direct child of
    `<root>/<project id>` and not a link or junction; has a valid manifest for this project and id with
    `kind: "auto"`; is not the backup this run just made. The just-made backup must itself be listed as
    complete, otherwise nothing is deleted. All such backups beyond the newest `keep - 1` others are
    removed, oldest first, each re-checked right before its `rm` (no `force`). Manual backups, damaged or
    unfinished folders (no valid manifest), other projects' folders and any other file are never deleted.
    A failed or empty run deletes nothing. Each removal is a `prune` log line with `kind: "auto"`.
22. **Failures without pop-ups.** A failure is kept per project in memory and shown on the home screen as
    one sentence without paths ("Last automatic backup failed: <reason>"); it is cleared by the next
    successful automatic backup of that project. After a restart the failure shows again at the catch-up run,
    because a failed project has no newer automatic backup.
23. **Log.** Every line of `data/backups.jsonl` gains `kind` (`manual` or `auto`; a line without it is
    manual). New results: `deferred`, `refused:auto-active`, `prune-failed`. Still never file names, paths
    or contents.

Consequences of this addendum: automatic runs can fill a disk (frequency times versions times size); the
Settings page says how many versions are kept, and a full disk stops automatic backups until the owner
frees space, because a failed run deletes nothing. A run cut off by shutdown leaves a folder without a
manifest in the automatic backup folder; it is never deleted automatically and shows as damaged in
Restore. Two Headquarters servers running at once each have their own lock; a clash on a dated folder ends
as `exists` and is retried at the next interval.

## Addendum for #96 (projects folder setting)

Added by the pull request of #96. Rules 24 to 27 continue the numbering above. The scan itself is ADR 0013.

24. **Settings section.** The settings file keeps `version` 1 and gains an optional section
    `{ "projects": { "folder": "D:\\Projects" } }` (example value only). It is read on its own like rule 16: a
    wrong section means "not set" (the default applies) plus a notice, and the other sections stay readable.
    Saving it is a read-modify-write inside the chain of rule 1, so no other section is dropped. Clearing it
    (`null`) removes the section and the default applies again.
25. **Default.** When the section is absent the projects folder is the parent folder of Headquarters' own
    folder (`path.dirname(ROOT)`), worked out at run time; nothing in the repository holds a local path. A
    setting or default that is not an existing folder means "Projects folder not found"; nothing is scanned.
26. **What may be saved.** A full drive-letter path on Windows (an absolute path elsewhere) of an existing
    folder; UNC and device paths are refused, so a scan never contacts a network share; a whole drive is
    allowed. The folder is saved as its real path. No overlap rule (rule 2 is for backup folders); the scan
    only reads.
27. **Shown on Settings only.** The projects folder path (saved or default) may be shown on the Settings page,
    like the backup folder (rule 3, D11). It never appears on any other screen, in a message or in a log;
    project folder paths still never reach the page. `GET /api/settings` keeps its `Sec-Fetch-Site` rule (rule 5).
