# AI statistics

Headquarters shows how much time and how many tokens the AI teams use: per project, per task, per
role (the orchestrator, every team agent and every throwaway agent), per model, effort and account,
over any date range, as lists, tables and charts.

## Data source

Claude Code's own session transcripts, read from every Claude config folder in the user's home
(`.claude`, `.claude-*`, and `CLAUDE_CONFIG_DIR`), under `projects/<project>/`. A folder reached
in two ways is read once; a folder without a `projects` folder is skipped.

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
| configDir | the name of the Claude config folder the session was run from (never a path) |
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

## Copies of one session

A session present in two config folders (for example copied to another account) is counted once,
never summed. Per row, the copy with the most calls wins whole; on a tie, the folder with the most
calls in that session, then the folder name that sorts first. If the transcript of the folder
stored in the ledger is gone, another copy replaces the row only when it has more calls.

## Accounts

The account is the config folder a session was run from, not the model: an unattended local-model
run from the default folder counts under `company` (see `--by account,model`).

Default names: `.claude` is `company`, `.claude-<name>` is `<name>`, any other folder is its name
without the leading dot. To use other names, create the optional, gitignored file
`config/local/accounts.json`. Keys are folder names, not paths; several folders may share a name:

```json
{ "accounts": { ".claude": "company", ".claude-personal": "personal", ".claude-local": "local" } }
```

Names are worked out when the report is made, so a change applies to all rows, also to those whose
transcripts are deleted. The ledger stores folder names only. Only `report` reads the file; if it
is broken, one warning line is printed and the default names are used.

Rows collected before the account existed get one at the next collection if their transcript still
exists. Otherwise they stay `unknown`: an account is never guessed.

## Measures

- **Total tokens:** the sum of all four types. Mostly cache reads, which are cheap.
- **Weighted tokens:** all types in input-token cost units: input 1, cache write 1.25, cache read
  0.1, output 5 (list-price ratios). Use this one to compare cost. It does not include the price
  difference between Haiku, Sonnet and Opus; the app adds that with a price table.
- **Local models:** a model whose id does not contain `claude` has no list price. Its weighted
  value is 0; all other figures are kept, with token counts as reported by the local model server.
- **Active minutes:** see `activeMs`. Background agents of one task overlap in time, so minutes
  are summed, not wall-clock.

## Command line (until the app exists)

```
node tools/ai-stats/collect.ts report --by project,kind
node tools/ai-stats/collect.ts report --project dont-giveup --task 77 --by role,model,effort
node tools/ai-stats/collect.ts report --account local --by project,model
node tools/ai-stats/collect.ts report --since 2026-12-01 --by day,project --json
```

Filters: `--project --role --task --model --effort --account --since --until` (`--role` also accepts a
kind). Group keys for `--by`: project, role, kind, task, branch, model, effort, day, session,
account.

## Limits

- The orchestrator works on several tasks in one session; its rows are split by git branch, so a
  turn on `develop` has no task.
- Transcripts deleted before the first collection are gone for good.
- When two copies of a session were both continued, rows with the same key count only the larger.
- A renamed config folder's rows keep the old name until they get more calls; map both names to
  one account name.
