---
name: series-follows
description: Use when changing Perihelion's series detection, following authors or series, or release-date alerts (announced, slipped, moved up).
---
# Series and follows

## Where
- `web/lib/follows.ts` — `seriesOf`, `seriesIndex`, FollowState (localStorage `perihelion_follows_<profile>_v1`), `collectFollowAlerts`, `toggleAuthor/Series`, `markAlertsSeen`.
- `web/components/following-panel.tsx`, `award-watch.tsx` (Following tab).
- `scripts/build_feeds.py track_release_dates` → `release_history` + ledger `data/release_dates.json`.

## How it works now
- Series = `book.series`/`series_number` if set, else two synopsis regexes ('Book 5 in the X series', 'opening volume of X').
- Follow by author id slug or series key; following snapshots current books as known and their dates as acknowledged.
- Alerts: `announced` (book not known), `slipped` / `moved-up` / `dated` from release_history after the follow date, plus a browser-noticed change vs the acknowledged date. Shelved/read books skipped.

## Limits
- Regexes miss most phrasings; no next-unread, no gap detection.
- Author matching by slug: pen names / initials split authors.
- No estimate of whether a date will hold.

## Planned direction (Phase 5)
- Scanner fills series from Wikidata P179 (part of the series) + P1545 (series ordinal) and Open Library.
- 'Next unread in series', 'you skipped book N', series continuation as a preference-model feature.
- Author `aliases` + Wikidata QID for matching.
- Per-author slip rate (share of announced dates that later slipped) shown with the date.

## Test
Fixture books with release_history; alert keys stable; marking seen clears; re-follow doesn't re-announce known books.
