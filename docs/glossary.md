# Glossary

- **Owner:** the person who uses Headquarters and owns every managed project.
- **Managed project / target project:** a project Headquarters manages (Cozy Aquarium, Don't Give
  Up, later more).
- **Project registry:** the local list of managed projects: name, folder, GitHub repo, how to run
  it. Local only, never committed.
- **Team:** the AI agent team of a project (orchestrator, BAs, architect, tester, developer,
  reviewers, board-keeper).
- **Decision:** a question an agent team escalated to the owner, marked `needs:decision` on GitHub.
- **Owner question:** a question to the owner in the standard format (`Owner questions (N):`,
  `Q1.`, `a)`, `(recommended)`); see docs/question-format.md.
- **Start fresh:** one action of the phone app: stop a session the phone's starter opened and start a new one
  with the same project, account and model, so that it begins with an empty context. The thread stays.
- **Story studio:** the Headquarters screen that shows and edits an ink story as a graph.
- **Point:** a place in the story graph the owner can see and edit; in ink terms a knot or a
  stitch.
- **Branch (story):** a choice that leads to different points. Not the same as a git branch.
- **Change PR:** the pull request Headquarters opens in a target project to deliver the owner's
  edits.
- **Backup (Headquarters):** a dated copy, in the backup folder the owner chose, of a managed project's
  gitignored files plus its AI-team files, docs and settings files. Nothing is written to the project.
  Restore is a separate feature.
- **Exam practice:** the section of the phone app for learning for a certification exam, without a PC or
  internet: knowledge cards and, later, a quiz. Its items are written by the team and are not real exam
  questions.
