# ADR 0014: Phone channel relay (HTTP)

- Status: Proposed in the pull request of #112; accepted with it. Amended in #129 (last section).
- Date: 2026-12-21
- Issues: #112 (HTTP relay), epic #109; builds on #110 (`tools/channel/relay.ts`), used by #113
  (`tailscale serve` check) and the phone app (#114)
- Elaborates: D22 (separate relay process per PC on localhost, `tailscale serve` in front, read
  key, write code, attempt lockout), ADR 0001 (tools import only `node:` modules or files in
  `tools/`)

## Context

The owner's phone reads and writes channel messages through a small HTTP relay on each PC. D22
fixes the security model. Open technical points: how the relay writes (the store has one writer
path, the #110 CLI, with its file lock and the `HQ_CHANNEL_TRUST_FROM` origin rule), how long text
reaches the CLI on Windows (a command line holds about 32,000 UTF-16 characters, the CLI accepts
100 KB of UTF-8), how the relay reads, and what the long-poll cursor is, given that the store is
append-only except `delete --old`, which rewrites it.

## Options

Writes:

| Option | For | Against |
|---|---|---|
| A. Import the CLI's functions in the relay | No process start | The CLI's lock waits block the event loop (`Atomics.wait`); `from: phone` would no longer depend on an environment variable set only for a child. |
| B. CLI child process, text as an argument after `--` | Matches #110 as built | Text over about 32,000 characters fails on Windows; the text is visible in the process list. |
| C. CLI child process, text on standard input (`--stdin`), other values as validated arguments | 100 KB works on every OS; text never on a command line; one writer path stays | A small addition to the CLI. |

Reads: (A) CLI `list` per request; (B) the relay reads the store file read-only with the same fold
code as the CLI. Cursor: (A) time stamp; (B) event count; (C) byte offset plus a fingerprint of
the last complete line.

## Decision

Writes C, reads B, cursor C.

1. `tools/channel/store.ts` holds the store types, the complete-lines split and `fold`, shared by
   `relay.ts` and `relay-server.ts`, so both see the same message states.
2. `relay.ts` gets `--stdin` for `inbox` and `answer`: the text is all of standard input, strict
   UTF-8, at most 102,400 bytes; a positional text together with `--stdin` is an error.
3. The relay starts the CLI with `spawn(process.execPath, [cli, ...args])`, no shell, with
   `HQ_CHANNEL_TRUST_FROM=1` in the child's environment only. Arguments are constants or values
   the relay validated (id, session, account); ids follow a bare `--`.
4. The relay never writes the store itself. After a failed CLI call it re-reads the store to pick
   the status (unknown id 404, already answered or deleted 409, else 500); it never parses CLI
   error text.
5. Cursor `v1.<byte offset>.<16 hex>`: the offset is the end of the last complete line, the hex is
   the start of the SHA-256 of that line. A cursor whose line is not at its offset is looked up by
   fingerprint (after `delete --old`); if the line is gone the answer carries `"reset": true` and
   the phone reloads `/messages`. The cursor depends only on the file, so it survives a restart.
6. Secrets: compared as SHA-256 digests with `crypto.timingSafeEqual`; the keys file lives outside
   the repository (refused inside it), created exclusively with mode 0600 on POSIX; on Windows the
   user profile's default access rules apply.

## Consequences

- One process start per write (about 100 ms); writes are rare (a person typing on a phone).
- `/events` notices changes by checking the file's size and time every 250 ms while polls wait, so
  a change reaches the phone within about a quarter second; no timer runs when nobody waits.
- Paging `/messages` by offset can repeat or skip a message if new ones arrive between pages; the
  phone de-duplicates by id and takes new messages from `/events`.
- The lockout lives in memory; a restart clears it (needs local access to the PC).
- The drift check compares `tools/channel/relay-server.ts`, `tools/channel/store.ts` and the
  `--stdin` path of `tools/channel/relay.ts` with this ADR.

## Amendment (#129): notices, stored version, automatic cleanup

### Context

Every session message was stored as an open `question`, so replies stayed open for ever, and nothing
ran `delete --old`. #129 adds the kind `notice` and the state `closed`. A no-choice question written
before #129 must read as a notice, one written after it must stay open; the two lines looked the same.

### Options for telling old and new questions apart

| Option | For | Against |
|---|---|---|
| A. Cut-off date | No new field | The date differs per PC and checkout; wrong after a clock change. |
| B. A flag on questions only (`needsAnswer`) | Small | Says nothing about the format; the next change needs another flag. |
| C. A version number `v` on every new message event | One rule for later changes too; old readers ignore it | One more field per message. |

### Decision

C.

7. `message` events carry `"v": 2`. No `v` means version 1. A reader treats any number of 2 or more
   as "2 rules apply" and ignores event types and fields it does not know, so additive changes (a new
   event type, a new field on `seen`) do not raise `v`. It is raised only when the meaning of an
   existing line changes. `fold` strips `v`; it is not part of the CLI or HTTP output.
8. State is never stored; `fold` derives it. `kind: "notice"` is `closed`, or `deleted` after a
   `deleted` event; an `answer` event on it is ignored. A version 1 `question` without choices that is
   still `open` after all events reads as `kind: "notice"`, `state: "closed"`. No line is rewritten for this.
9. Cleanup removes all lines of a message that is `answered`, `deleted`, `closed` or `taken` when its
   newest event of any type is older than 7 days. `delete --old` runs it, and `listen` once at its start.
   It reads without the lock first and stops if nothing is removable (no lock, no folder, no write).
   Otherwise it takes the store lock, reads and decides again, writes a flushed temporary file, checks
   that the store still has the size and time it had when read, and renames.
10. In `listen` the cleanup waits at most 5 seconds for the lock, and any failure is one warning on
    stderr. The store stays as it was and the next `listen` tries again.
11. Cleanup touches the store file only. Other files in the channel folder are not messages and get
    their own rule where they are introduced (#118).

### Consequences

- An older relay process keeps working until its restart. It shows notices and old no-choice questions
  as `open` and answers 500 instead of 409 to an answer on a notice. It cannot damage the store, because
  every write goes through the CLI file on disk.
- An older checkout of the CLI writes questions without `v`; without choices they read as notices.
- `/events` does not announce removals. A cursor whose line was kept continues without a gap; if its
  line was removed the answer is `"reset": true`. A client that keeps messages drops removed ones only
  when it reloads `/messages`.
- Readers and the rename can collide on Windows, so the CLI retries both for a short time.
