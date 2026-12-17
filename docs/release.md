# Release and version number

The number rule lives here and only here.

## The number

- Format `MAJOR.MINOR.PATCH` (semantic versioning), numbers without leading zeros, nothing after it (no `-beta`).
- 0.x until a real first release (1.0.0). A milestone release raises MINOR: milestone M1 is `0.1.0`,
  M2 is `0.2.0`. A release between milestones (a fix) raises PATCH. M0 was released without a number and stays untagged.
- One source of truth: the `version` field in `package.json`. It changes only in the release pull request.
- Tag `vX.Y.Z` (for example `v0.1.0`) on the release commit on main, plus a GitHub Release with the pull request text.
  Other tags are ignored by everything that reads versions.

## Release steps

1. The owner asks for a release.
2. The orchestrator creates the `release-<milestone>` branch from develop and merges main into it with `-s ours`
   (so the release pull request has no conflicts).
3. Choose the number and change the `version` field in `package.json` on that branch (this is the only place it changes).
4. Open the release pull request into main. The "Version check" job fails when the number is invalid or not higher than the
   highest `vX.Y.Z` tag.
5. The owner merges it. The "Release" workflow then creates tag `vX.Y.Z` and the GitHub Release. If the tag already exists it
   stops with "version not raised" and changes nothing.

Headquarters shows its own version in the page footer.
