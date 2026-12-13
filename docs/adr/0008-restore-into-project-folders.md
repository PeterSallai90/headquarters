# ADR 0008: Restore of ignored files into project folders

- Status: Proposed
- Date: 2026-12-13
- Issue: #67
- Elaborates: ADR 0003 (path containment), ADR 0007 (backup folder, manifest v1, run lock). Records the
  third exception to D4, approved by the owner on #63 (Q1 a), decision D15 in docs/decisions.md.

## Context

After a disk loss the owner clones a project again and needs the files GitHub never had (previews,
local AI-team state, local settings). These files are ignored by git, so a branch and pull request
cannot carry them. Restore is the first feature that writes files directly into a managed project's
folder, so it needs its own rules. The backup (#63) holds three kinds of files (`source` in the
manifest): `ignored`, `tracked` and `untracked`. The owner's approval covers only ignored files.

## Options

1. Write only manifest entries with `source: "ignored"` that git still ignores, after a confirmation
   screen (chosen).
2. Also write `tracked` and `untracked` entries. Rejected for now: it would widen D15 to files git
   tracks (escalation trigger); the owner can ask for it later.
3. Restore only into a fresh clone (never overwrite). Rejected by the owner on #63 (Q1 b).

## Decision

1. **What may be written.** Only a manifest entry with `source: "ignored"`, of a backup whose manifest is
   valid for this project (ADR 0007 rule 10; never another project's backup), and only when all hold:
   (a) the path is canonical: `normalizeRelative(path).join("/") === path` (relative, no `.`, `..`,
   empty segment, backslash, drive, control or reserved name), no segment equal to `.git` (any case),
   and no other entry with the same path ignoring case; (b) git ignores it now (rule 3); (c) no
   existing segment of the target is a link or junction, and the target itself is a regular file or
   missing (the no-link rule of ADR 0007 rule 11, stricter than "no link out of the project"). Any
   other ignored entry is `refused` with a reason. `tracked` and `untracked` entries are shown as a
   reference ("in git" / "not in git", with the backup's `files` folder path, allowed by D11) and are
   never written.
2. **The project must already be a clone.** The project folder must exist and `git rev-parse
   --show-toplevel` must equal its real root (the same check as the backup). Otherwise nothing is listed
   or written ("Clone the project first"); the project folder is never created. Missing subfolders
   below it are created one segment at a time (`mkdir` without `recursive`), each re-checked by the
   no-link rule.
3. **Git asks, git answers (read only).** `git --no-optional-locks -c core.fsmonitor=false -C <real
   root> check-ignore -z --stdin --verbose --non-matching`, paths on stdin, NUL-separated, through the
   existing runner. A path is ignored when its record has a pattern that does not start with `!`.
   The answer must hold exactly one record per path, in order, with the same path; otherwise the whole
   review fails (`git-failed`). Exit codes 0 and 1 are normal. Tracked files are never reported as
   ignored, also when an ignore pattern matches them. `--literal-pathspecs` is not supported by
   `check-ignore`; the lexical rule already refuses `:`, `*` and `?`, so no pathspec magic reaches git.
   No git command that writes runs.
4. **Review before write.** A review (in memory, one at a time, 30 minutes) classifies every entry:
   `new`, `overwrite` (exists, size or SHA-256 differs), `identical` (skipped), `refused`, `unreadable`
   (the backup file is missing, a link, not a regular file or of another size), `in-git`, `not-in-git`.
   It records size and modification time of every existing target. A review reads only; nothing is
   written before the owner confirms the exact numbers.
5. **Writing one file.** Re-checks at write time: the backup folder (`checkBackupFolder`), the manifest
   (same SHA-256 as at review), the clone check, `check-ignore` for all ticked paths, the no-link rule,
   and the target state (`new`: still missing; `overwrite`: same size and modification time as at
   review). Then: stream the backup file through SHA-256 into `<name>.hq-restore-<8 hex>.tmp` in the
   target's folder (opened `wx`), compare size and hash with the manifest, set the manifest's
   modification time, `sync`, close, `rename` onto the target (retried 3 times on `EPERM`, `EBUSY`,
   `EACCES`). Any failure removes the temporary file and marks only this file `failed`; the next file
   goes on. Files are written one after another.
6. **One lock with the backup.** A restore that is reviewing or writing and a backup run exclude each
   other (backup start, backup prune and the backup folder save refuse while a restore is active, and
   the other way round). The check and the set happen in the same tick, before any `await`.
7. **Routes.** `GET /api/restore` and `GET /api/restore/reviews/:id[/files]` refuse cross-site requests;
   `POST /api/restore/reviews` and `POST /api/restore/reviews/:id/apply` use the write route rules of
   ADR 0006 rule 4 plus same origin. The review id is single use: a second apply gets 409. Other
   methods on `/api/restore*` answer the plain 404.
8. **Local log.** `data/restores.jsonl` (gitignored): a `start` line before the first file is written
   (if it cannot be written, nothing is written and the owner is told) and an `end` line with time,
   project, backup id, counts and, for every manifest entry, its relative path and result (`new`,
   `overwritten`, `skipped` with reason, `failed` with reason). Never file contents and never an
   absolute path.

## Consequences

- An interrupted restore can leave a `*.hq-restore-*.tmp` file next to a target; it never replaces a
  file half-written. In a folder that git does not ignore as a whole, such a leftover shows as an
  untracked file until the owner deletes it.
- A file can change between the last check and the rename; accepted as in ADR 0003.
- Overwriting a read-only file fails with `no-permission`; attributes are never changed.
- A path inside a submodule makes `check-ignore` stop; the review then fails as a whole with
  `git-failed`. The managed projects have no submodules today.
- Restoring tracked or untracked files needs a new owner decision that widens D15.
