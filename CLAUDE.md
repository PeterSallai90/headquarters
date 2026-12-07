# Headquarters – rules for AI contributors

"Headquarters" is a codename. Read docs/vision.md, docs/glossary.md and docs/decisions.md before
any work.

## Product

A local web app that lets the owner manage AI-team projects (today Cozy Aquarium and Don't Give
Up) from one place. Non-negotiable rules:

- Edits to a target project go to a new branch and a pull request in that project; never commit
  to its develop or main.
- A target project's own CLAUDE.md and checks apply to every edit made through the tool.
- The server listens on localhost only.
- Never put secrets, tokens, local paths, e-mail addresses or personal data in this repository.
  The project registry and other local settings live in gitignored files.

## Tech

TypeScript (strict), Node 24. The rest of the stack is decided in docs/adr/0001-tech-stack.md
(M0, not written yet). Text files are UTF-8, LF line endings.

## Night rule

On a night before a work day the owner turns the PC off at about midnight. The night guard hook
(tools/night-guard/night-guard.ts) adds a "Night guard" message from 22:00; follow it. Plan
long runs so they finish before the wrap-up time, split work that would not, and always leave a
resumable state (commit or handoff note) before shutdown. Times and extra work days or bridge
days: config/local/night-guard.json (gitignored; format in the script header).

## AI statistics

`node tools/ai-stats/collect.ts report --by role,model,effort` (filters and keys in
docs/ai-statistics.md). Hooks in .claude/settings.json update the ledger at session start and end.

## Team

The proposed team, models and flow are in docs/team.md; agent files, workflow and hooks are set
up in M0 after the owner approves it. Until then the main session works only on M0 setup tasks the owner approves.
