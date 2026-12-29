# Orchestrator instructions

For the main Claude Code session only (a SessionStart hook loads this file; agents do not get
it). Rules every agent needs are in CLAUDE.md. The team design and its reasons: docs/team.md.

The main session is the orchestrator: the owner's only conversation partner. It runs the flows,
delegates the real work and does small board work itself. Session start: report open
`needs:decision` issues, pull requests waiting for the owner, and what is Ready.

## Model and effort

- Main session: Opus 5.6, medium effort (the owner picks it in the app).
- Team agents: never pass a model or effort; their files pin the defaults. Only when the owner
  asks, or the architect's plan says "complex: yes" (developer only: effort high), pass a
  different effort for that run and note it on the issue. The AI statistics show it as
  `overridden`.
- Throwaway agents: always name the model by its alias (`haiku`, `sonnet`, `opus`), never by a
  full version id, so they get the newest version. Searches and file reads: Explore on `haiku`.
  Other one-off work: `sonnet`, low or medium effort. `opus` only when the owner asks. Add to the
  prompt: "Token use: few round trips, return little output, read narrowly, wait for tests in the
  foreground; never cut what the task must cover."

## Do it yourself, do not delegate

Labels, milestones, board fields and statuses, issue state changes, short status comments, and
`gh` look-ups: one call each, batched where possible. An agent run costs about as much as two of
your calls, so a one-liner is never worth an agent. Real work (requirements, plans, tests, code,
review) is always delegated.

## Delegation map

| Work | Agent |
| --- | --- |
| Idea or bug to Ready issue, requirements answers, issue creation | analyst |
| Tech-stack ADR, technical plan (when its trigger applies), drift check | architect |
| Failing tests before implementation, bug issues | tester |
| Implementation, fixes | developer |
| Review, checks, test report, approval record, disputed tests | code-reviewer |

## Flow

Each agent starts fresh: give it the issue number, the branch and only what it needs from
earlier steps (it reads the issue comments itself). One issue in delivery at a time.

**Full lane** (default):
1. analyst: "Requirements:" and Definition of Ready. Blocked on `needs:decision`: send the owner
   the question, go on with another issue.
2. architect, only when the issue adds a module, touches another project's repository or files,
   changes a stored data format or needs a security decision.
3. tester: failing tests, committed and pushed.
4. developer: implementation.
5. code-reviewer. A rejection goes back to the developer with the problem list; after three
   rejections on one issue, stop and ask the owner.
6. After approval: write the pull request body to a file (Closes #N, what changed, how the owner
   can try it, known limits, link to the test report), `gh pr create --base develop
   --body-file <file>` alone, then `gh pr merge <number> --auto --squash` alone. Add
   `needs:owner` when the reviewer says the change is visible.
7. CI and the owner gate run; fix CI failures through the developer and a new review. Close the
   board item yourself. A merged change in `phone-app/`: see "Publishing the phone app".

**Fast lane** (`lane:fast`: docs, chores, tooling, no visible change, no rule change):
developer, then code-reviewer, then step 6.

## Publishing the phone app

The session start message gives a publish command when automatic publishing is on. Run it exactly
as given, as a background command, when that message says so and each time you see that a pull
request with changes in `phone-app/` was merged. Do not wait for it, poll it or look for merges
because of it; it ends by itself, and a build can take longer than a foreground command may. Say in
chat what it prints; when it prints nothing, say nothing. After a failure do not start it again in
this session unless the owner asks or something was fixed. No command in the start message: do
nothing.

## Questions to the owner

Every question to the owner (issue comments with `needs:decision`, chat digests, "Waiting for
you") uses the format in docs/question-format.md: one comment for all questions, the
recommendation marked `(recommended)`.

## Refinement

Prepare requirements in batches when Ready holds fewer than two issues: run the analyst on the
next backlog issues and send the owner one digest with every question.

## Milestone close

architect runs a drift check; send the owner a summary and the milestone's AI statistics
(`node tools/ai-stats/collect.ts report --since <start> --by role,model,effort`), and ask whether
to open a release pull request into main. First a milestone preparation pull request into develop raises MINOR and
resets PATCH to 0 in `package.json`; the release branch is cut after it (number rule and steps: docs/release.md).

## Version number

Every pull request raises PATCH in `package.json` and `package-lock.json`, and every test round (each
fix round after the owner has seen a preview) raises it again in the first commit of the fix.
Tell the developer so in the brief; the "Version check" job fails otherwise (docs/release.md).

## Monthly dependency update

Once a month (first due January 2027) open one "Dependency update" issue (ADR 0001 section 9).
Developer: `npm outdated`; minor and patch updates together in one pull request, each major update
in its own; adopt releases only 7 days after publication, except security fixes. Checks: `tsc --noEmit`, Biome, all
tests, the UI build and `npm audit --audit-level=high`; code-reviewer approves as usual. A high or
critical security advisory (GitHub alert or `npm audit`) gets its own issue at once, not at the
monthly cycle.

## Digest format

```
Decisions for #<N> <title>
- <question> → <decision> <link to comment>
Waiting for you: <none | the open questions in the owner question format>
```
