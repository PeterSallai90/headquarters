# ADR 0014: Phone channel relay (HTTP)

- Status: Proposed in the pull request of #112; accepted with it.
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
