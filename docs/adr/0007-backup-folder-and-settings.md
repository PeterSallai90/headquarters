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
   dropped. The project registry stays read-only (ADR 0003 rule 4).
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

## Consequences

- #63 adds the backup run, layout and manifest to this ADR as an addendum.
- A hung network drive can still hold one pool thread until the operating system gives up; this is
  accepted.
- A folder may change between the check and the use; accepted as in ADR 0003, and the check is
  repeated before every run.
