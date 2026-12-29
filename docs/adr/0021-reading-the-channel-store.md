# ADR 0021: Headquarters reads the channel store

- Status: Proposed in the pull request of #121; accepted with it
- Date: 2026-12-29
- Issues: #121 (Messages page, read only), epic #109
- Elaborates: ADR 0001 (section 6: `tools/` and the app), ADR 0002 (request guard), ADR 0004 (pages and API
  answers), ADR 0014 (rule 1: one store module). D22 stays: the server is not opened to the phone.

## Context

The Messages page shows this PC's channel messages. The rules for message states live in `tools/channel/store.ts`,
which the CLI and the relay run directly as TypeScript. The Headquarters server is compiled by `tsc` with `src` as
its root, and a file outside that root stops the build (TS6059). Emitted imports keep their relative path, so the
output must have the same folder layout as the source. The store is also the first data the server reads that is
neither in this repository's folder nor in a registered project.

## Options

| Question | Option | For | Against |
|---|---|---|---|
| Shared module in the build | A. The build root becomes the repository: `dist/src/...` and `dist/tools/channel/store.js` | Ordinary imports, checked by `tsc`; a change of two settings | The server's start file moves to `dist/src/server/main.js`. |
| | B. Move `store.ts` into `src/` | No build change | The relay and the CLI would depend on the app's folder, against ADR 0001 section 6. |
| | C. Load the `.ts` file at run time by its path | The output layout stays | The types must be written twice, or the import is not checked. |
| | D. Do not compile the server; run `src/server/main.ts` | No server build | Changes how the finished app runs, for one import. |
| Reading | A. Read and fold the file for each request | No state, always current | Repeats work: splitting and folding 5,000 messages (11 MB) already in memory was measured at about 25 ms; reading the file comes on top. |
| | B. Keep the folded messages in memory | Faster | Message text stays in memory; one more thing to keep current. |
| Thread id | A. The session name, encoded | Can be read back | The name is in the address and history; no fixed length. |
| | B. Part of a SHA-256 of the thread's key | Fixed length, allowed characters only, same after a restart | Found by comparing with the threads in the store. |

## Decision

Build A, reading A, thread id B.

### Build and import boundary

1. `tsconfig.build.json` has `rootDir` `.` and `outDir` `dist`. It includes `src/server` and `src/shared`; `tsc` adds
   only what they import from `tools/`. `npm start` runs `dist/src/server/main.js`. The page stays in `dist/ui`.
2. The project root in `src/server/config.ts` is the folder two levels up if it holds `package.json`, else the one
   above it, so it is the same from `src/server` and `dist/src/server`.
3. Code in `src/` may import from `tools/` only in `src/server/`, and only the files on a list in a test. Today that
   is `tools/channel/store.ts`, imported by one file. A file on the list has no side effect when it is imported and
   uses `node:` modules only. The page (`src/ui`) and `src/shared` never import from `tools/`.
4. A rule about messages that more than one program needs lives in `tools/channel/store.ts`. This now includes "is a
   task" and "at most 24 hours old" (D30): `listen`, `list --unreported` and the Messages page use the same functions.

### Reading

5. The server reads exactly one file outside the repository and the registered projects: the one named by
   `storePath()`. Nothing from a request takes part in the path. It opens it only for reading, takes no lock, creates
   no folder and starts no program. The store path is given to the app at start; without it the routes answer 404, so
   no test reads the owner's store by accident.
6. No file, or an empty one, means no messages. Any other read error means "unreadable": the answer is 200 with
   `ok: false` and a code (as ADR 0004 rule 6), and the log gets one line with the system's error code only, because
   the error's own text holds the path. `EPERM` and `EBUSY` are tried once more after 50 ms (the CLI may be replacing
   the file).
7. Lines that cannot be read, and messages whose fields have a wrong type, are left out and reported to the page as
   one yes/no value. An unfinished last line is a write in progress and is not reported.

### Ids and paging

8. Thread id: the first 32 hex characters of the SHA-256 of `session:` plus the normalized session name, or of
   `any:` plus the account letter (or nothing) for messages without a session. The page gets no list of names from it
   and the server keeps no table of ids.
9. A page holds 50 items. The cursor of the thread list is the time and id of the last thread shown; the cursor of a
   thread is the id of the oldest message shown. If that message was removed since, the answer is the newest page with
   `reset: true`, and the page replaces what it shows.
10. Long text is cut on the server, and "Show all" asks for one message.

## Consequences

- A change to `tools/channel/store.ts` reaches the finished app only after `npm run build`; the CLI uses it at once.
- An old `dist/server` from an earlier build stays until it is deleted; `npm start` does not use it.
- Reading costs grow with the store. The automatic cleanup (ADR 0014, #129) keeps it small; a cache can be added
  behind the same function if the measurement in `npm run test:perf` gets near 2 seconds.
- A session with another name is another thread, so an address stops working when all its messages are gone.
- The drift check compares `tsconfig.build.json`, `src/server/config.ts`, `src/server/messages/` and the import list
  test with this ADR.
