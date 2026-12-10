# Changelog window after an update

After an update installs, the first launch shows a window with the release
notes for every version since the last one the DM ran. A "Don't show this
again" checkbox on the window turns the behaviour off; Settings → Updates
has the matching switch to turn it back on.

## Decisions

- **Notes come from the GitHub releases feed, not the bundled CHANGELOG.**
  The updater already fetches that feed (with retries and ETag revalidation),
  and release-please writes the same notes into each GitHub release body.
  Bundling `CHANGELOG.md` would work offline but duplicates the source and
  has to be parsed out of a file whose shape release-please owns. The cost
  of the feed: if GitHub is unreachable on the first launch after an update,
  the window waits for a later launch (the stored version only advances
  after a successful fetch, a dismiss, or a definitive "nothing to show").
- **"Last installed version" is a stored setting (`lastSeenAppVersion`),
  advanced on dismiss — not on display.** Closing the window without the
  checkbox still records the version, so the same notes never show twice;
  the checkbox only controls future versions.
- **First ever run shows nothing.** With no stored version there is nothing
  to diff against, and onboarding already has the floor. The stored version
  is seeded silently. One refinement: a profile that already has setup in
  it (music folder, speech model, or a past session) predates this feature —
  the field was never written by older builds — so it shows just the current
  version's notes once instead of seeding silently and skipping the update
  that introduced the window. Setup keys discriminate because onboarding
  (which writes its own skip flag) runs before the main UI mounts.
- **Range is (lastSeen, current], ascending in data, newest first in the
  window.** Skipped versions (launch skipped a release) each get a section.
  Tags above the running build are excluded, so a downgrade or a stray newer
  tag cannot produce notes from the future.
- **No markdown dependency.** Release bodies are release-please markdown
  (headings, bullets, commit links). The window renders a deliberately small
  subset — headings, bullet lists, link/code/bold stripped to text — instead
  of adding a renderer dependency for one window.
- **The preference is one boolean (`showChangelogOnUpdate`, default on).**
  Turning it off also advances the stored version, so re-enabling it later
  does not dump the accumulated backlog on the DM.

Channels, per the contract: `update:get-changelog`,
`update:dismiss-changelog` (arg: don't-show-again),
`update:get-changelog-pref`, `update:set-changelog-pref`.
