# AI statistics

Headquarters shows how much time and how many tokens the AI teams use: per project, per task, per
role (the orchestrator, every team agent and every throwaway agent), per model and per effort,
over any date range, as lists, tables and charts.

## Data source

Claude Code's own session transcripts, read from every Claude config folder in the user's home
(`.claude`, `.claude-*`, and `CLAUDE_CONFIG_DIR`), under `projects/<project>/`:

- `<session>.jsonl`: the main session (the orchestrator). Every response carries its model, its
  effort and its token usage.
- `<session>/subagents/agent-<id>.jsonl` and `.meta.json`: one pair per agent run, including
  throwaway agents. The meta file holds the agent type, the task description and whether the run
  used the agent's default model and effort.

No project has to log anything itself. The `agent-runs.jsonl` hook logs in Don't Give Up record
only the launch of a background agent (no tokens, model or effort), so they are not used.
Cozy Aquarium's own report (tools/scripts/agent_stats.py, its issue #176) reads the same
transcripts for one project and one config folder; Headquarters covers every project and
folder, adds effort, throwaway agents and the ledger, and keeps the same per-field-maximum rule.

## Ledger

`tools/ai-stats/collect.ts collect` scans the transcripts and merges the result into
`data/ai-usage.json`. Rows from transcripts that Claude Code has since deleted stay in the
ledger. The ledger contains local paths and task descriptions, so it is gitignored. The
collector runs when a Headquarters session starts and ends (hooks in .claude/settings.json); the
app also runs it when it opens.

Claude Code deletes transcripts after `cleanupPeriodDays` (30 days unless set). Run the collector
at least once in that period, or raise the setting, or older data is lost.

## Row

One row per project, session, run, model, effort, UTC day and git branch.

| Field | Meaning |
| --- | --- |
| project | the folder name of the project (`dont-giveup`, `cozy-aquarium`, `headquarters`) |
| run, role | `main` / `orchestrator` for the main session; else the agent id and agent type |
| kind | `orchestrator`, `team` (an agent defined in `.claude/agents`) or `throwaway` (a built-in agent such as general-purpose, Explore or fork) |
| description | the task description the agent was started with |
| task | the issue number, taken from the branch (`<N>-slug`) or from `#N` in the description |
| model, effort | as used for the API call; a change during a session or for one task shows as separate rows |
| overridden | the agent ran with a model or effort other than its defaults |
| calls | API responses |
| input, output, cacheRead, cacheWrite | tokens by type, as reported by the API |
| activeMs | active time: the gaps between transcript events, skipping pauses longer than 5 minutes |

## Measures

- **Total tokens:** the sum of all four types. Mostly cache reads, which are cheap.
- **Weighted tokens:** all types in input-token cost units: input 1, cache write 1.25, cache read
  0.1, output 5 (list-price ratios). Use this one to compare cost. It does not include the price
  difference between Haiku, Sonnet and Opus; the app adds that with a price table.
- **Active minutes:** see `activeMs`. Background agents of one task overlap in time, so minutes
  are summed, not wall-clock.

## Command line (until the app exists)

```
node tools/ai-stats/collect.ts report --by project,kind
node tools/ai-stats/collect.ts report --project dont-giveup --task 77 --by role,model,effort
node tools/ai-stats/collect.ts report --since 2026-12-01 --by day,project --json
```

Filters: `--project --role --task --model --effort --since --until` (`--role` also accepts a
kind). Group keys for `--by`: project, role, kind, task, branch, model, effort, day, session.

## Limits

- The orchestrator works on several tasks in one session; its rows are split by git branch, so a
  turn on `develop` has no task.
- Transcripts deleted before the first collection are gone for good.
