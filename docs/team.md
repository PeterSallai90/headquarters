# Team

Adopted 2026-12-10; agent files in .claude/agents, orchestrator rules in .claude/orchestrator.md.

The Headquarters team is designed for the least tokens at the same quality. It is not a copy of
the Cozy Aquarium or Don't Give Up setup: the numbers below come from their transcripts
(`node tools/ai-stats/collect.ts report --by role`, 2026-12-08).

## What the data says

Weighted tokens per run (input-token cost units, docs/ai-statistics.md), both projects:

| Role | Model, effort | Runs | Weighted per run |
| --- | --- | ---: | ---: |
| technical-artist | Opus high | 17 | 1,778,000 |
| orchestrator (per session) | Opus medium | 11 | 1,311,000 |
| tester | Sonnet medium | 22 | 446,000 |
| architect | Opus medium/high | 6 | 441,000 |
| code-reviewer | Opus high | 15 | 306,000 |
| product-ba | Sonnet medium | 29 | 218,000 |
| developer | Sonnet medium | 11 | 192,000 |
| narrative-designer | Opus high | 14 | 159,000 |
| requirements-reviewer | Sonnet medium/high | 12 | 148,000 |
| domain-ba | Sonnet medium | 7 | 109,000 |
| board-keeper | Haiku low/medium | 33 | 48,000 |

1. **Every agent run has a fixed start-up cost** (its instructions, CLAUDE.md, reading the issue).
   A board-keeper run costs about as much as two orchestrator calls, so a one-line `gh` command is
   cheaper done by the orchestrator than handed to an agent.
2. **The requirements flow takes three to five runs per issue** (BA, domain BA, reviewer,
   answers, board updates). For a tool with one user, one analyst gets the same result.
3. **The tester runs twice per issue** (tests first, then the final report). The final test run
   belongs in the code review, which has to run the checks anyway.
4. **Opus is worth it where a miss is expensive**: the technical plan and the review gate. A bug
   that passes review costs a full fix cycle plus CI.

## Roles

| Role | Model | Effort | Does | Why this model |
| --- | --- | --- | --- | --- |
| orchestrator (main session) | Opus 5.6 | medium | talks with the owner, runs the flow, routes work, does board, label and `gh` one-liners itself | wrong routing or a misread owner request wastes whole agent runs; medium because it delegates the deep work |
| analyst | Sonnet 5.6 | medium | turns an idea into an issue: user story, acceptance criteria, screen flow in plain words, Definition of Ready self-check, escalations | structured writing, not deep reasoning; replaces product-ba, requirements-reviewer and board-keeper |
| architect | Opus 5.6 | high | technical plan and ADRs; only for issues that add a module, touch another project's repository or files, change a data format or need a security decision | few runs, the costliest mistakes (Headquarters writes to other repositories) |
| tester | Sonnet 5.6 | medium | writes failing tests from the acceptance criteria before implementation | good tests need understanding, not Opus depth |
| developer | Sonnet 5.6 | medium | implements until tests, lint and build pass; fixes review findings | strong at TypeScript; the orchestrator may raise effort to high for an issue the architect marks complex |
| code-reviewer | Opus 5.6 | high | independent review with a security checklist (localhost only, path and command injection, tokens, writes to other repositories); runs `npm run check` and posts the test report | the quality gate; also takes over the tester's second run |

Throwaway agents: searches and file reads go to Explore on Haiku 5.5; other one-off work on
Sonnet 5.6 at low or medium effort; Opus only when the owner asks. The orchestrator always names
the model for a throwaway agent, and never for a team agent (its file pins the default).

Agent files and throwaway runs use the aliases `haiku`, `sonnet` and `opus` on purpose, not full
version ids, so every agent gets the newest version of its model without a file change.

There is no designer role: screen flows come from the analyst, and look-and-feel questions go to
the owner as a decision. A designer or security consultant can be added later if the statistics
or the reviews show a need.

## Flow per issue

- **Full lane:** analyst → (owner decision if needed) → architect (only when the trigger above
  applies) → tester → developer → code-reviewer → pull request into develop with auto-merge.
  Four or five agent runs, compared with eight to ten in the other projects.
- **Fast lane** (docs, chores, tooling with no visible change): developer → code-reviewer.

## Token habits (every agent and the orchestrator)

Taken from Don't Give Up, where they work: few round trips, independent calls together, long
output filtered for failures first, narrow reads, results handed over as issue comments so the
next agent reads only what it needs. Agent files stay short (under 60 lines), because every run
loads them.

## Checking the design

The AI statistics show runs whose model or effort differs from the default as `overridden`. After
the first milestone, compare weighted tokens per issue and review rejections per issue; change a
role's model or effort only with an owner decision.
