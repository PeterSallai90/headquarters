# Release and version number

The number rule lives here and only here. The section "The number rule" is written so it can be copied unchanged into
the other projects; project details are in "Project-specific details".

## The number rule

- Format `0.MINOR.PATCH` (semantic versioning `MAJOR.MINOR.PATCH`), numbers without leading zeros, nothing after it
  (no suffix, no `-beta`). 0.x until a real first release (1.0.0).
- Every pull request into develop raises PATCH above the number on develop.
- Every test round raises PATCH again. A test round is when the pull request returns to `needs:owner` after the owner
  sent it back with a fix request; the fix commit carries the new number.
- A milestone release raises MINOR and resets PATCH to 0: milestone M1 is `0.1.0`, M2 is `0.2.0`.
  M0 was released without a number and stays untagged.
- The number is the `version` field in `package.json`. An agent edits it in the pull request and in each test-round
  fix commit. A check fails the pull request when the number is invalid or not higher than develop's, comparing number
  by number (0.1.10 is higher than 0.1.9).
- Two open pull requests with the same number: after the first one merges, the check fails for the second. The later
  one rebases onto develop and takes the next free number.

## Release steps

1. The owner asks for a release.
2. The orchestrator creates the `release-<milestone>` branch from develop and merges main into it with `-s ours`
   (so the release pull request has no conflicts).
3. Choose the number (a MINOR release resets PATCH to 0) and change the `version` field in `package.json` on that branch.
4. Open the release pull request into main. The "Version check" job fails when the number is invalid or not higher than the
   highest `vX.Y.Z` tag.
5. The owner merges it. The "Release" workflow then creates tag `vX.Y.Z` and the GitHub Release with the pull request text.
   If the tag already exists it stops with "version not raised" and changes nothing.

Only the release pull request into main gets a tag and a GitHub Release. Main may skip numbers, because the pull
requests in between raised PATCH. Other tags are ignored by everything that reads versions.

## Project-specific details

- Headquarters shows its own version in the page footer, and for each managed project the released version (highest
  `vX.Y.Z` tag), the version in development (on its develop) and the version on this PC.
- The check is `tools/release/check-version.ts`; `--against-ref origin/develop` for pull requests into develop,
  `--against-tags` for pull requests into main.
- Managed projects keep their number in their own file (`package.json`, or the Godot project file in Cozy Aquarium).
