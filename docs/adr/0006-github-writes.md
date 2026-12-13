# ADR 0006: GitHub writes (create issue, answer decision)

- Status: Proposed
- Date: 2026-12-11
- Issue: #42 (first write); reused by #43
- Elaborates: D10, ADR 0002 (request guard), ADR 0004 (API answers) and ADR 0005 (`gh` runner,
  failure table). It narrows nothing that the owner decided; it fixes how the two writes allowed by
  D10 are sent, guarded, made idempotent and logged, so #42 and #43 share one write path.

## Context

D10 allows exactly two direct writes to a managed project's GitHub: create an issue, and answer a
decision (one comment plus removing `needs:decision`). Each needs a confirmation screen and a line
in a local log; approving, closing, merging and other label edits stay out. ADR 0005 covers reads
only and says writes get their own ADR. ADR 0002 asks the first plan with a write route to
reconsider a per-launch secret (its option C).

Facts that shape the choice:

- An issue body may hold 60,000 characters. Windows limits a whole command line to 32,767
  characters, so the text cannot travel as a `gh` argument.
- GitHub's REST endpoints take label names and may create a label that does not exist; the tool
  must never create labels (#42 criterion 10).
- A write that times out may still have happened on GitHub. "Try again" must not create a second
  issue or a second comment.

## Options

Transport:

| Option | For | Against |
|---|---|---|
| A. `gh issue create --title ... --body ... --label ...` | Short, familiar. | Text in argv (length limit on Windows, quoting by the OS layer); label and milestone by name; a second shape for #43 (`gh issue comment`, `gh issue edit --remove-label`). |
| B. `gh api repos/{o}/{r}/issues --input -` (REST, JSON on stdin) | Text on stdin, one call. | Labels by name (may be created if missing); different endpoints and error shapes for #43. |
| C. `gh api graphql --input -` with a constant mutation and JSON variables on stdin | Text never in argv; labels, milestone, issue and repository by node ID read in the same request, so nothing is created by name and a deleted label fails instead of being re-created; same error parsing as ADR 0005; #43 adds two mutations to the same path. | Needs stdin support in the runner; mutation text is ours to keep correct. |

Per-launch secret (ADR 0002 option C): any program running as the owner can already call `gh`
with the owner's token directly, so a secret in Headquarters protects nothing more on a one-user
PC; browsers are stopped by the Origin rule plus JSON-only bodies.

## Decision

**C, ADR 0002 option C stays not adopted.** The rules:

1. **Allowlist.** Every GitHub write goes through `src/server/github/write.ts`, which sends only
   mutation string constants from one exported list: `createIssue` (#42); `addComment` and
   `removeLabelsFromLabelable` (#43, label `needs:decision` only). A test fixes the list; adding a
   mutation needs a new decision row, not just code. ADR 0005 rule 2 (reads never use `mutation`)
   stays.
2. **Transport.** `gh` arguments are exactly `["api", "graphql", "--input", "-"]`; the request
   `{ "query": <constant>, "variables": {...} }` is `JSON.stringify`d and written to stdin. The
   runner (ADR 0005 rule 1) gains an optional `input` string written to stdin; without it stdin is
   closed at once. No user text is ever in argv.
3. **Targets come from the server.** The repository comes from the registry. Node IDs (repository,
   labels, milestone, issue) come from a fresh read in the same request, never from the browser;
   the browser sends names and numbers, which the server checks against that read.
4. **Route rules** (on top of ADR 0002, stricter, never looser): writes are POST only, the request
   must carry an `Origin` (same-origin per ADR 0002 rule 3; a missing Origin is 403 on write
   routes), `Content-Type` must be `application/json` (else 415), the body is limited to 512 KiB
   (Hono's built-in `bodyLimit`, else 413), and the JSON object must have exactly the known keys
   (else 400). ADR 0004 rule 5 (other methods on `/api/projects/*` are 404) stays for every path
   not listed here: `POST /api/projects/:id/issues` (#42), `POST /api/projects/:id/decisions/:n/answer`
   (#43).
5. **One write per confirmation.** The browser makes a `confirmationId` (UUID v4) when the owner
   reaches the confirmation screen and sends it with the write. The server keeps an in-memory store
   per app (`src/server/writes/confirmations.ts`): the id is claimed before the first `await`; a
   second request while sending gets 409; after success the same answer is replayed without
   calling `gh`; the same id with different content is 409. A failure that proves nothing was
   written frees the id for "Try again". An unclear outcome (timeout, connection lost after
   sending, unreadable answer) marks the id `unknown`; the next attempt with it first looks on
   GitHub for the result (#42: the viewer's issues created since the first attempt with the same
   title and body; #43: the viewer's comment with the same text) and only writes when none is
   found.
6. **Log.** Every attempt that passes the request checks is appended to `data/github-writes.jsonl`
   (gitignored, JSON Lines, created on first use): a `start` line before `gh` is called and an
   `end` line after. Fields: time, project id, repo, action, confirmation id, phase, result code,
   issue number, and for `create-issue` the title. Never the body or answer text, a token, `gh`
   output or a local path. If the `start` line cannot be written, nothing is sent and the owner is
   told; if the `end` line cannot be written, the GitHub result is shown truthfully with a notice.
7. **Failures** reuse the ADR 0005 table and add write codes (`invalid` 400, `forbidden` 502,
   `choice-gone` 409, `missing-labels` 409, `issues-disabled` 409, `in-progress` 409, `mismatch`
   409, `unknown-outcome` 504, `log-failed` 500), each with one plain sentence; never `gh` output,
   a path or a token.

## Consequences

- #43 adds its two mutations, its request parser and its look-up for rule 5; transport, store,
  log, route guard and failure mapping are reused unchanged.
- The confirmation store lives in memory: a server restart forgets it. A browser reload never
  repeats a `fetch` POST, so the gap is a restart between an unclear outcome and "Try again".
- A timeout that GitHub completes after the look-up ran can still leave a duplicate; accepted
  (rare, visible in the issue list and the log).
- The drift check compares `src/server/github/write.ts`, `src/server/writes/`, the write routes in
  `src/server/app.ts` and the runner's `input` handling with this ADR.

## Addendum for #43 (answer a decision)

Fixed in the technical plan of #43; it adds to the rules above and loosens none of them.

- **Two steps, one route.** `POST /api/projects/:id/decisions/:n/answer` takes exactly
  `{ "confirmationId", "text", "step" }` with `step` `"answer"` (comment, then label) or `"label"`
  (label only, for "Try removing the label again"). The label name and the action never come from
  the browser; any other key is 400.
- **The comment is the unit of rule 5.** The confirmation id is marked `done` with the comment's
  URL as soon as the comment is posted, before the label is touched, so no later request with that
  id can post it again. Removing a label that is already gone is harmless, so the label step may
  repeat.
- **Label only with a posted answer.** `step: "label"` removes `needs:decision` only when the
  answer is proven posted: the store holds the id as `done`, or (after a server restart) the issue's
  last 30 comments hold one by the `gh` account with the same text. Otherwise 409, nothing sent.
  It never calls `addComment`.
- **Variables are checked per mutation** in `write.ts`: exact keys, and `removeLabelsFromLabelable`
  gets exactly one label ID, which is the ID of the issue's own `needs:decision` label from the
  fresh read.
- **Log.** `answer-decision` lines carry `step`, `comment` and `label` results besides `result`;
  no title, never the answer text.
- **Wording.** Failure messages name the action (`create-issue` or `answer-decision`); codes and
  statuses stay as in rule 7, plus `already-answered` (400) and `not-answered` (409).

## Addendum for #64 (board, Status and Priority)

Allowed by the decision row of #64; adds to the rules above and loosens none of them.

- **Follow-up steps.** After the issue exists, the create-issue route may run steps of its own
  allowlist: `addProjectV2ItemById` (the chosen board, which must be an open board linked to the
  registry repository in a read of the same request) and `updateProjectV2ItemFieldValue` through
  one wrapper. That wrapper sets only the board's single-select "Priority" field to one of its
  options, or its "Status" field to the option "Backlog". Status is set only when Headquarters
  added the item itself and the board's "Item added to project" workflow is off. Boards, fields and
  options are read at run time; no board number, id or title is stored.
- **Check before add.** The board step reads the issue's board items first and adds only when the
  board is missing; after a failed or unclear add it reads once more. No wait on the auto-add
  workflow (its filter is not readable, so "enabled" proves nothing).
- **Partial success.** A request whose issue exists answers `ok: true` with one result per step,
  in the order board, Status, Priority. The confirmation id then stays `sending` or `done`, never
  `failed` or `unknown`; a `done` entry with a failed step is claimed as `resume`, which repeats
  only the failed steps. A step that ended `done` is never repeated. A request carrying `issue`
  never creates an issue; when the store does not know the id it first proves on GitHub that issue
  `n` is the viewer's with the same title and body (`not-created` otherwise).
- **Scope.** Projects need the `project` token scope; without it the form works without board and
  priority (`missing-scope`). Headquarters never changes the token.
- **Reads before the start line.** The boards are read before the start log line (a read, so
  rule 6 is kept: no write precedes the line) because the start line records the planned Status.

## Addendum for #66 (parent issue)

Allowed by D14 ("link a parent issue (sub-issue), parents from open `type:epic` issues"); adds to
the rules above and loosens none of them.

- **One more mutation.** The allowlist gains `addSubIssue` with exactly the variables `issueId`
  (the epic) and `subIssueId` (the new issue), two different non-empty node IDs. `replaceParent`,
  `subIssueUrl` and every other sub-issue mutation (remove, reprioritize) stay out, so an issue that
  already has a parent is never moved. One wrapper in `issue-steps.ts` is its only caller.
- **The parent is checked when it is linked.** The browser sends only the parent's number. The
  parent step reads, in one query, the new issue's node ID and current parent and the parent's node
  ID, state, labels and sub-issue count. It links only when the parent is an open issue of the
  registry repository with the label `type:epic`, the new issue has no parent yet and the parent is
  below GitHub's sub-issue limit; otherwise the step fails without a write. The issue is never held
  back because of the parent (#66 criterion 4).
- **Check before link.** A new issue that already has this parent counts as linked (`already`);
  one with another parent fails (`mismatch`). After a failed or unclear link the step reads once
  more. Retry runs through the resume rules of the #64 addendum: a `done` step is never repeated
  and a request carrying `issue` never creates an issue.
- **Epic reads.** The new-issue options carry up to 100 open `type:epic` issues (number and title,
  no ID); a read failure hides only the parent field. More epics are found through one read-only
  route, `GET /api/projects/:id/epics?q=`, which searches only the registry repository and keeps
  only open issues of that repository with the label `type:epic`, whatever the search returns.
  Epic titles are shown as text and never logged; the log holds the parent number only.
