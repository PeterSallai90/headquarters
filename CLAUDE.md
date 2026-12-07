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

## Team

The agent team, workflow, hooks and orchestrator instructions are set up in M0, adapted from
Don't Give Up. Until then the main session works only on M0 setup tasks the owner approves.
