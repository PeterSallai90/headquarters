# ADR 0019: Exam practice, content format and stored results

- Status: Proposed in the pull request of #167; accepted with it.
- Date: 2026-12-23
- Issues: #167; used by #168 to #173; section 6 added with #175 (2026-12-24),
  section 7 with #174 (2026-12-25)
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

### 6. The saved round (#175)

A running quiz of any kind is saved in `<noBackupFilesDir>/exam-practice/<exam id>.round.json`, at most one
per exam, written like the results. An exam id has no dot, so the names never clash.

```json
{
  "version": 1,
  "mode": "exam",
  "mock": 1,
  "seenBefore": false,
  "repeat": false,
  "domains": ["<domain id>"],
  "index": 11,
  "optionsHash": "<SHA-256, hex>",
  "questions": [
    { "id": "<question id>", "order": [2, 0, 3, 1], "ticked": [2],
      "explained": false, "gaveUp": false, "flagged": true }
  ],
  "clock": { "left": 5530000, "elapsed": 91200000, "at": 1798099200000, "boot": 41 },
  "ended": null
}
```

`ended` is null while the quiz runs (its keys: "The end" below).

- `mode` is `practice` or `exam`; `mock` is null for any other quiz; `clock` is null without a time limit.
  `order` and `ticked` are places in the content file. There is no question or answer text in it.
- **When:** at the start and after every change of the round. Leaving or discarding deletes the file.
- **Unreadable:** a file that cannot be parsed, has another `version` or does not fit together is renamed to
  `.bad`, with a notice. A round lives for hours, so an old version is not converted. A new key with a
  default keeps the version.
- **Changed questions:** `optionsHash` covers, for the questions in round order, the id, `select` and each
  option's text and `correct` in file order. If a question or domain is missing or the hash differs, the
  round is discarded with a notice. Scenario, reasons and source are not in the hash.
- **The clock:** `left` is the time left at the save, `elapsed` the clock since the phone's start, `at` the
  wall clock and `boot` Android's `Settings.Global.BOOT_COUNT` (no permission). In the same boot the time
  passed is the difference of `elapsed`, so the phone's time does not matter. After a restart (another
  `boot`, or `elapsed` smaller than saved) it is the largest of the difference of the wall clock, the time
  since the start of the phone, and 0. So the time left never grows. After a restart the round is saved again
  at once with the new readings; from then on the phone's time does not matter again.
- **The end** takes three steps, in this order: (1) the file is saved with
  `"ended": {"at", "timeRanOut", "right": {"<question id>": true}, "score": {"<domain id>": {"correct": 8,
  "total": 11}}}`, where `right` has the results not stored yet and `score` counts all questions of the round;
  (2) these results and `mocksTaken` go into the results file in one write, and then the round goes into the
  history (section 7), whether or not the results were written; (3) the round file is deleted. A round file
  with `ended` is never offered: at the next opening steps 2 and 3 are done again from it, with the same `at`,
  so repeating them changes nothing. This needs no content.
  If step 1 fails, 2 and 3 are still done, and a failing history write does not keep the file, because it would
  offer the round again. If a write of step 2 fails, the file stays for the next opening.
  Before a new round of that exam replaces the file, step 2 is tried once more in the same write job; if it
  fails again, what was not written is lost. A try from the file never replaces a result as new as `ended.at`
  or newer.
  `score` has an empty default, so the version stays 1; an ended round without it (from an earlier app) adds
  nothing to the history. A round saved by an earlier app and ended now is added like any other.
- **"Check" in Practice mode** stores the result first and saves the round second. If the app ends between
  the two, the question is open again and its next result replaces the first.

### 7. The history (#174)

`<noBackupFilesDir>/exam-practice/<exam id>.history.json`, one per exam, written and set aside like the
results:

```json
{
  "version": 1,
  "rounds": [
    { "at": 1798099200000, "mode": "exam", "mock": 1, "seenBefore": false, "repeat": false,
      "timeRanOut": false, "domains": { "<domain id>": { "correct": 8, "total": 11 } } }
  ]
}
```

`at` is `ended.at` and identifies the round: a known `at` is not added again. `domains` has only the domains
with questions in the round. All rounds are kept, in no required order. Another `version` counts as damaged;
unknown keys are ignored (and dropped at the next write). There is no question, answer or domain text: the names
come from today's content, and a domain that it no longer has counts in the total of its round only. There is
no history of earlier rounds, because the results keep only the last answer per item.

### 8. Reports of doubtful items (#176)

`<noBackupFilesDir>/exam-practice/<exam id>.reports.json`, one per exam, written and set aside like the
results:

```json
{
  "version": 1,
  "reports": [ { "id": "<card or question id>", "kind": "question", "at": 1798099200000, "note": "" } ]
}
```

`kind` is `question` or `card`, `at` the last save, `note` at most 500 characters; at most one entry per id.
Another `version` or a file without `reports` counts as damaged. There is no item text, so a report of an item
that the content no longer has stays with its id. The section still sends nothing: the report text (app version,
ids, kinds, dates, notes) leaves the app only when the owner copies or shares it.

## Options rejected

- One large file per exam: merge conflicts between parallel writers.
- Kotlin source instead of JSON: content mixed with code.
- Android assets: a second reading path that the JVM tests do not cover.
- A database: a new dependency.
- Encrypted results: there is nothing secret in them.
- Reports sent over the phone channel or filed as a GitHub issue: the section would send something, or the
  note would be public.
- The saved round inside the results file: every tick would rewrite the results, and a damaged round would
  take them along.
- The id of the last ended round in the results file, instead of `ended`: it covers one file only, not the
  history as a second one.
- Detecting a restart by comparing the wall clock with the time since the start: a changed clock looks the
  same.

## Consequences

- An id is never reused.
- A new official host is one line.
- A later history gets its own file.
