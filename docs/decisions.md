# Decision log

One line per owner decision. Agents read this before writing requirements; anything that
contradicts a row needs the owner (`needs:decision`). New rows go at the bottom.

| ID  | Date       | Decision                                                                                                              | Source     |
| --- | ---------- | --------------------------------------------------------------------------------------------------------------------- | ---------- |
| D1  | 2026-12-07 | "Headquarters" is the codename of an all-in-one owner tool for managing the AI-team projects (docs/vision.md).        | owner chat |
| D2  | 2026-12-07 | Form: a local web app (Node + TypeScript server, browser UI) on the owner's PC; a desktop wrapper may come later.     | owner chat |
| D3  | 2026-12-07 | Team input and output works through GitHub (issues, pull requests, decisions) first; direct agent sessions come later. | owner chat |
| D4  | 2026-12-07 | Edits to another project's story or translations are saved to a branch and opened as a pull request in that project. | owner chat |
| D5  | 2026-12-07 | Same AI agent team and process as Don't Give Up, adapted for a tool; public GitHub repository.                         | owner chat |
| D6  | 2026-12-08 | AI statistics are a base feature: time and tokens per project, task, role (orchestrator, team and throwaway agents), model and effort, with filters, as lists, tables and charts; Headquarters' own team included. | owner chat |
| D7  | 2026-12-08 | The Headquarters team need not copy the other projects; its roles, models (Haiku, Sonnet or Opus 5.5 only) and efforts are chosen for the least tokens at the best result and pinned as defaults (docs/team.md, after owner approval). | owner chat |
| D8  | 2026-12-10 | Team adopted as proposed in docs/team.md: orchestrator Opus medium, analyst Sonnet medium, architect Opus high (only when needed), tester Sonnet medium, developer Sonnet medium, code-reviewer Opus high; throwaway agents Haiku or Sonnet. | owner chat |
| D9  | 2026-12-10 | Tech stack: React + Vite, Hono, node:test (Vitest for UI components), Biome + tsc, tools/ stays node:-only, Node 26, npm with exact pins and lockfile, monthly updates; new tools may be added when they make the workflow better, more flexible or more secure ([ADR 0001](adr/0001-tech-stack.md)). | issue #2 |
| D10 | 2026-12-11 | Exception that narrows D4: Headquarters may write directly to a project's GitHub (no pull request) in exactly two ways, create an issue and answer a decision (comment plus removing `needs:decision`), each only after a confirmation screen showing the exact text and appended to a local log; approving (`owner-approved`), closing, merging and all other label edits stay out, and file edits still use a branch and pull request. | issue #41 |
| D11 | 2026-12-13 | Narrow exception to ADR 0004 rule 8: the backup folder path and the drive and folder names of the folder browser may be shown in the UI; project folder paths still never reach the page ([ADR 0007](adr/0007-backup-folder-and-settings.md)). | issue #63 (Q1 a) |
| D12 | 2026-12-13 | The server may start Windows PowerShell to show the native folder dialog: one fixed script with fixed arguments, no request data in the command line, same-origin JSON POST only, one dialog at a time, 5-minute limit. The folder browser hides entries with both the Hidden and System attributes, read with the built-in `node:ffi` of Node (experimental). ([ADR 0007](adr/0007-backup-folder-and-settings.md)) | issue #73 (Q1 a) |
