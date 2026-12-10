# Vision

## One line

Headquarters (codename) is the owner's single cockpit for every project run by an AI agent team:
see what each team is doing, give it input, read its output, and edit the project's content
(story, translations, assets) without opening a terminal or an IDE.

## Who it is for

One person: the product owner of several AI-built projects (today Cozy Aquarium and Don't Give
Up). The owner is product owner, BA and playtester, not a developer. Every screen must make sense
without knowing git, ink or the file layout.

## Form

A local web app: a Node + TypeScript server on the owner's PC and a browser UI, bound to
localhost only. It reads the project folders under C:\Dev and talks to GitHub. It may be wrapped
as a desktop app later.

## Core features (the basics)

1. **Projects:** a list of registered projects (name, folder, GitHub repo, how to run it) and a
   home screen per project.
2. **Team input and output, GitHub first:** see issues, the board, pull requests, BA decision
   digests and `needs:decision` questions; create issues, answer decisions, approve. Later: start
   and talk to agent sessions directly from the tool.
3. **Settings:** view and change project settings the owner is allowed to change.
4. **Translations, every project:** read and edit UI strings and story text side by side per
   language, with missing and empty entries highlighted. Works for every managed project through
   a format adapter per project: Don't Give Up (src/i18n/*.json, story/<lang>/*.ink), Cozy
   Aquarium (.po files) and later projects (a new adapter when needed).
5. **Story studio (Don't Give Up):** the ink story as a graph (knots, stitches, choices,
   diverts); edit texts, add new points and branches, attach an example picture to a point.
6. **Library browser:** browse the project's files and open them from the UI in the default
   app.
7. **Run the current version:** open the latest build (for example the Pages link, the local dev
   server, or Godot) from the UI.
8. **Statistics:** project statistics as lists, tables and charts (issues, pull requests,
   milestones, story size, translation coverage, test results and more).

9. **AI statistics:** time and token use of the AI teams per project, task, role (the
   orchestrator, every team agent and every throwaway agent), model, effort and date, with
   filters, as lists, tables and charts. Covers Headquarters' own team too. Read from Claude
   Code's transcripts, so no project has to log anything (docs/ai-statistics.md).

The owner has more ideas; they come in as issues.

## Rules

- **Edits go through the target project's process.** The tool never commits to a target
  project's develop or main directly: story, translation and asset edits are saved to a new
  branch and opened as a pull request, so the target project's checks, review and owner gate run.
- **The target project's rules win.** Each project's CLAUDE.md and checks (for example English
  and Hungarian story parity) apply to edits made through the tool.
- **Safe by default.** Localhost only; no secrets, tokens, local paths or personal data in the
  repository; the GitHub token comes from the owner's existing `gh` login.
- **Plain language** in the UI, no jargon without an explanation.

## Proposed milestones (owner to confirm)

- **M0 Foundation:** repository, agent team, tech-stack ADR, app skeleton, project registry, AI
  usage collector (done: tools/ai-stats/collect.ts).
- **M1 Cockpit:** project list and home, GitHub issues, pull requests and decisions (read, create,
  answer), library browser, run the current version.
- **M2 Story studio:** graph view, text editing, new points and branches, pictures, save as PR.
- **M3 Translations:** side-by-side editor for UI strings and story text, save as PR.
- **M4 Statistics:** project and AI statistics as lists, tables and charts.
- **M5 Settings and agent sessions:** settings editor; start and talk to agent sessions.
