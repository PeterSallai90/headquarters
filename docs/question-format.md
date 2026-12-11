# Owner question format

The one standard for every question the team asks the owner: issue comments with `needs:decision`,
chat digests and "Waiting for you". Headquarters reads it to show each question with its options
and quick-answer buttons. This file is the single source for all projects.

## The standard

- One GitHub comment holds all open questions of the issue. First line: `Owner questions (N):`.
- Each question is a line `Q<n>. <question in one or two sentences>`. n counts from 1 without gaps.
- Options: one per line directly under the question, `a) text`, `b) text`, in order, lower-case
  letters a to z, at most 26. Longer text continues on indented lines.
- The recommended option ends with `(recommended)`: exactly one per question that has options. An
  optional line `Why: ...` gives the reason.
- A question without options (free text) has only the `Qn.` line. Headquarters offers only the
  custom button for it.
- A later comment with a new `Owner questions` block replaces the earlier one (the newest trusted
  comment wins).

### Answer text

Written by Headquarters or by hand: one block per question, `<n>. <letter>` (for example `2. b`)
or `<n>. CUSTOM RESPONSE <own words>`. Own words may continue on the following lines. A block ends
at the next line that starts with a number and a dot. Text before the first block is free.

## Example question comment

```text
Owner questions (3):

Q1. Which name should the new screen have?
a) Inbox (recommended)
b) Mailbox
Why: "Inbox" matches the word the owner already uses.

Q2. May the team file the follow-up issues now?
a) Yes, now
b) Yes, after this issue is merged (recommended)
c) No, the owner files them
   (the owner then gets a short list to copy)

Q3. Anything else the team should know before it starts?
```

## Example answer text

```text
Thanks, go ahead.

1. a
2. CUSTOM RESPONSE Yes, but only in Cozy Aquarium
for now.
3. CUSTOM RESPONSE Nothing else.
```

## Fallback

Comments in other shapes are still read as far as possible. Option lines at the start of a line:
`A.`, `A)`, `- B.`, `**A.**`, `Option A:`. Inline: `(a) first (b) second` and `a) first, b) second` (comma
or semicolon). A new question starts when the letters start again at a, or at a line `Question 2`, `Q2.` or `2.`
that is followed by options. `Option A` anywhere in a one-question comment counts too. Guard: options count only
when at least two consecutive letters starting at a are found (a lone `(a)` in a sentence, `4.5 cm` or `6 px` are
not options). "Recommended" in an option, or a line `Recommendation: b.`, marks the recommended option. Only the
standard guarantees quick answers.

## Adopting the format in other projects (proposal, nothing is edited here)

The doc is shared: other projects do not copy it. They link to `docs/question-format.md` in the
Headquarters repository by its GitHub URL and keep only a short template of the format in their
own agent rules (header, `Qn.`, `a)`, `(recommended)`, `Why:`, answer form).

Proposed follow-up issue for each of cozy-aquarium and dont-give-up, filed after the Headquarters
issue is merged (owner decision): "Adopt the owner question format". Update the rules that tell
product-ba, orchestrator and analyst how to ask the owner (their `.claude/` files and CLAUDE.md,
each with the project's own issue and review): add the link and the short template.
