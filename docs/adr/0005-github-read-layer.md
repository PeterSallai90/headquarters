# ADR 0005: GitHub read layer and production CSP

- Status: Proposed
- Date: 2026-12-11
- Issue: #38
- Elaborates: ADR 0001 (stack: `gh` CLI, no Octokit), ADR 0002 (request guard, section 6 CSP
  follow-up) and ADR 0004 (API answers). It changes nothing in them; it fixes how the server reads
  GitHub so #38 (issues), #39 (pull requests) and #40 (decisions) share one module and one set of
  rules.

## Context

M1 screens show data from each registered project's GitHub repository. ADR 0001 fixes the means:
the `gh` CLI through `execFile` with argument arrays, the token stays inside `gh`. Open points
were: which `gh` commands, how failures reach the owner, how tests avoid the network, and the
Content-Security-Policy that ADR 0002 promised for the first screen with GitHub text.

## Options

| Option | For | Against |
|---|---|---|
| A. `gh issue list` / `gh pr list --json ...` | Short commands, fields named by `gh`. | "Newest updated first" needs `--search sort:updated-desc` (search index, lags behind new issues); no total count, so `hasMore` needs a "limit + 1" trick; issue comments and PR checks come in different shapes per command. |
| B. `gh api graphql` with constant queries and variables | One call per screen; exact order (`orderBy: UPDATED_AT`), `totalCount` for `hasMore`, label filter, PR `statusCheckRollup` and `reviewDecision`, comments with authors: one adapter for #38, #39 and #40. | The query text is ours to keep correct; GraphQL errors come as `gh:` lines on stderr. |
| C. `gh api` REST (`repos/{o}/{r}/issues`) | Familiar REST. | Issues and pull requests are mixed in one list (a page of 100 may hold fewer issues); several calls for PR checks and reviews. |
| D. Octokit | Typed client. | Rejected by ADR 0001 (dependency, token handling). |

## Decision

**B.** All GitHub reads go through `src/server/github/`:

1. **Runner** (`gh.ts`): the only file that imports `node:child_process`. It calls `execFile`
   with an argument array, `shell: false`, `windowsHide: true`, a timeout of 30 s (callers may
   lower it, never raise it), `maxBuffer` 4 MiB by default and 16 MiB at most, and an environment
   of `process.env` plus `GH_PROMPT_DISABLED=1`, `GH_NO_UPDATE_NOTIFIER=1`, `NO_COLOR=1`. It never
   rejects: it returns an outcome (`done` with exit code, stdout and stderr; `missing`; `timeout`;
   `too-large`; `spawn-failed`). It is injected (`GhRunner`) into `createApp`, so tests use a
   fake and never reach the network.
2. **Queries** are string constants that start with `query` (never `mutation`) and contain no
   double quotes. Every value goes in as a GraphQL variable: strings only with `-f name=value`
   (raw text; `-F` would read `@file` and convert types), integers and booleans with `-F` only
   when they come from our code. The repository always comes from the registry, never from the
   request. Writes to GitHub are not part of this layer; they get their own ADR.
3. **Failures** map to one code, one plain message and one HTTP status (table below). The answer
   never contains `gh` output, a path, a token or the command; the server log gets the code only.
4. **Answers** are mapped field by field with runtime shape checks (ADR 0004 rule 8); a shape that
   does not match is `bad-output` for the whole answer, not a silently shortened list. Links are
   built by the server from validated values (`https://github.com/<registry repo>/issues/<n>`);
   the UI shows a link only when it is `https:` on `github.com`.
5. **No cache, no background polling**: every request (page open, "Refresh") calls `gh` once per
   project.

| Code | HTTP | Message (plain text shown to the owner) |
|---|---|---|
| `gh-missing` | 503 | The GitHub CLI (gh) is not installed. Install it from https://cli.github.com, then try again. |
| `not-logged-in` | 503 | The GitHub CLI is not logged in. Run gh auth login in a terminal, then try again. |
| `offline` | 504 | GitHub could not be reached (offline, or no answer within 30 seconds). Check the connection, then try again. |
| `repo-not-found` | 502 | The repository was not found on GitHub, or this GitHub account has no access to it. |
| `rate-limited` | 503 | GitHub's rate limit was reached. Wait a few minutes, then try again. |
| `bad-output` | 502 | GitHub's answer could not be read (unexpected or too large). |
| `failed` | 502 | GitHub could not be read. Try again later. |

### Production Content-Security-Policy

Sent by `secureHeaders` on every response of the production server (not the development server,
where Vite's client needs inline scripts):

```
default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self';
connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'self';
frame-ancestors 'none'; object-src 'none'
```

A screen that needs more (for example GitHub avatars, `img-src https://avatars.githubusercontent.com`)
widens it in its own technical plan, one source at a time.

## Consequences

- #39 and #40 add queries and mappers in `src/server/github/` and reuse the runner, the failure
  table and the fake runner helper; they do not add another way to call `gh`.
- Failure detection reads `gh`'s exit code (4 = authentication) and stderr wording; a `gh` update
  that changes the wording turns a case into `failed`, never into a leak. The patterns live in one
  function with one test per case.
- Inline `<script>` or `<style>` in `src/ui/index.html` or the build output breaks the production
  page; a build test checks the output for them.
- The drift check compares `src/server/github/`, the GitHub routes in `src/server/app.ts` and the
  CSP constant with this ADR.

## Addendum for #99 (version read)

1. One constant GraphQL query per project reads the newest 100 tags whose name contains "v"
   (`refs(refPrefix: $tagPrefix, query: $tagQuery, first: 100, orderBy: {field: TAG_COMMIT_DATE,
   direction: DESC})`) and the two version files on the registry's `defaultBranch` (`object(expression:)`,
   `... on Blob`). Timeout 5 seconds, output at most 2 MiB. The repo and branch come from the registry.
2. The released version is the highest strict `vX.Y.Z` among those tags, compared numerically. A
   release tag older than the 100 newest tags is not seen; accepted (release tags are rare in these
   projects, and the newest release is almost always among the newest tags).
3. Blob text is untrusted: only the version field is extracted; binary, truncated or over 1 MiB is
   "cannot be read". Nothing of the file is shown or logged.
4. Exception to rule 5: this read is cached in memory per project, repo and branch, for 5 minutes after
   success and 30 seconds after a failure; concurrent requests share one call. No background polling.
5. A failure of this read never fails the page: the released version shows "unknown (GitHub not
   reachable)"; the server log gets the failure code only.
6. The local "On this PC" read is not part of this layer; it uses ADR 0003 (`resolveInProject`) and ADR
   0007 rule 9 (read-only git) unchanged.
