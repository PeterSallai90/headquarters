# ADR 0019: Exam practice, content format and stored results

- Status: Proposed in the pull request of #167; accepted with it.
- Date: 2026-12-23
- Issues: #167; used by #168 to #173
- Elaborates: D34, ADR 0016 (the Android app stack; no new dependency)

## Context

The phone app gets an offline section for exam practice (D34). Several agents write content in parallel,
more exams and a history follow later, and the items and the owner's results must survive app updates. The
repository is public, so the content is original and holds nothing private.

## Decision

### 1. Content: one file per skill and kind

```
phone-app/content/exams/
  exams.json                          {"exams": ["<exam id>"]}
  <exam id>/exam.json                 id, name, questions, minutes, mocks, domains with weight and skills
  <exam id>/cards/<skill id>.json     {"skill", "cards": [{"id", "front", "back", "source"}]}
  <exam id>/questions/<pool>/<skill id>.json
      {"skill", "pool", "questions": [{"id", "scenario", "select", "source",
       "options": [{"text", "correct", "reason"}]}]}
```

`<pool>` is `ordinary` or `mock-1` to `mock-<mocks>`. The app builds the file names from `exam.json`, so
there is no index. A missing file means "no items yet"; a file whose name fits no skill or pool fails a
test. `exam.json`'s `id` equals its folder name. Reading is strict: an unknown or missing key fails.

Rules for writers (those marked * are checked by `problemsOf` and the tests):

- * Ids are `<skill id>-c001` for cards and `<skill id>-q001` for questions, unique in the exam. Ordinary
  questions use q001 to q099, mock 1 q101 to q199, mock 2 q201 to q299 (the code reads no meaning from the
  number).
- An id is for ever and never reused. When the right answer of an item changes, it gets a new id, because
  the phone stores results by id.
- * Text is plain: no Markdown, no formatting HTML (a tag such as `<document>` that belongs to a prompt is
  fine), `\n\n` makes a paragraph, not empty, no spaces at either end.
- * A "select 1" question has 4 options, a "select 2" question 5; the right number is marked correct.
- * Options are shuffled, so no text points at another option ("option B", "all of the above").
- A reason does not start with "Right" or "Wrong".
- * No two cards have the same front, no two questions the same scenario.
- * Sources are `https` on one of the hosts in `OFFICIAL_HOSTS` (`Exam.kt`, the one list). Use
  the final address, not one that redirects.

### 2. Loading

The content folder is a resource folder of `:core` (`exams/**/*.json`), so the JVM tests and the phone read
it with the same code. It is read at the first opening of the section and kept until the app process ends.
`-PexamContent=<folder>` builds with other content.

### 3. Results

`<noBackupFilesDir>/exam-practice/<exam id>.json`:

```json
{
  "version": 1,
  "cards": { "<card id>": { "rating": "unsure", "at": 1798012800000 } },
  "questions": { "<question id>": { "result": "wrong", "at": 1798012800000 } },
  "mocksTaken": { "1": 1798012800000 }
}
```

`rating` is `knew`, `unsure` or `didnt-know`; `result` is `right` or `wrong`; `at` is milliseconds since
1970. It is written like the list of PCs: to a temporary file, synced, atomically replaced. An unreadable
file is renamed to `.bad`, and if that fails it is not overwritten. Entries of ids that are not in the
content are kept. It is not encrypted: it holds ids and ratings only.

### 4. The draw

A round smaller than what exists is shared by the weights of the chosen domains: each gets its share rounded
down, the missing ones go to the largest remainders (on a tie the earlier domain). What a domain cannot give
is shared again among the others. The items are random, the order too.

### 5. Security

No new permission, dependency, relay call or key. The section sends nothing. The browser is started in one
place only, with a `SourceLink`, which only a link to an official host over https can be. Content is shown
as plain text. File names come only from checked ids.

## Options rejected

- One large file per exam: merge conflicts between parallel writers.
- Kotlin source instead of JSON: content mixed with code.
- Android assets: a second reading path that the JVM tests do not cover.
- A database: a new dependency.
- Encrypted results: there is nothing secret in them.

## Consequences

- An id is never reused.
- A new official host is one line.
- A later history gets its own file.
