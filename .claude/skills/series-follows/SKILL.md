---
name: series-follows
description: Use when changing Perihelion's series detection, following authors or series, or release-date alerts (announced, slipped, moved up).
---
# Series and follows

## Where
- `web/lib/series.ts` — `detectSeries` / `seriesOf` (confidence ≥ `SERIES_MIN_CONFIDENCE` 0.5), `seriesKey` (= slugify, stable: follow keys and the model use it), `seriesIndex`, `seriesBooks`, `nextUnread`, `gaps`, `seriesStatus`, `isReleased`, `seriesContinuation`.
- `web/lib/follows.ts` — FollowState (localStorage `perihelion_follows_<profile>_v1`), `collectFollowAlerts`, `toggleAuthor/Series`, `snapshotFor`, `markAlertsSeen`; author matching (`sameAuthor`, `nameTokens`, `makeAuthorResolver`); release-date reliability (`dateTrials`, `dataAsOf`, `fitSlipPrior`, `dateReliability`). Re-exports `seriesOf`, `seriesIndex`, `seriesKey`, `detectSeries` so components keep importing from here.
- UI: `web/components/following-panel.tsx`, `award-watch.tsx`. Scanner: `scripts/build_feeds.py track_release_dates` → `release_history` + `data/release_dates.json`.

## How it works
- **Series**: explicit `series`/`series_number` win and are never changed (a cue may only fill a missing number when it names the same series, or a missing name). Otherwise cues over title + synopsis, each with a hand-set precision in `SERIES_CUES` (Hearst-style lexical patterns; no labelled data to calibrate): numbered + noun 0.95 ("Book 5 in the X series", "Book Two of", "Book III", "#2.5"), bracketed "(X #3)" / "(X, Book 1)" 0.9, ordinal one…twelfth + noun 0.9, opening volume 0.9, numbered without noun 0.8, "kicks off a new X trilogy" 0.8, "sequel to <known title>" 0.8 (number + 1), "A X Novel" 0.6 (stoplist of blurb adjectives), ordinal without noun 0.6/0.4, unresolved "sequel to X" 0.35 (reported, not used). Names are capitalised word runs; possessive authors ("Ian McDonald's") and lower-case descriptors are skipped. "the second novella in X" gives no number. `final` from "finale"/"final book"; `size` from trilogy/quintet etc.
- **Reading order**: number, then release date, then id. `nextUnread` = first unread/un-DNF main entry (x.5 novellas last). `gaps` = whole numbers below the highest read that aren't read/DNF: `announced` if the radar has that book, else `unknown`. `seriesStatus(series, books, today)`: `complete` (finale or size-th entry out), `next-announced` (soonest future entry, with date and `final`), `ongoing`.
- **Model feature**: `seriesContinuation` equals `series:continuation` in `lib/model/features.ts` (key = slug of explicit `series` only, for TS/Python parity); `detectedKey` shows what detection would add.
- **Authors**: `sameAuthor(a, b, roster?)` — equal ids, equal normalised name/alias (accents folded, "Surname, Given", "E.J." = "E. J.", Jr./III dropped), or initials ("A. Tchaikovsky" ≈ "Adrian Tchaikovsky": same token count, same surname, initial-compatible given names, one full given name). Refused if the roster holds a third author the initials also fit. Dropped middle names and swapped name order only match via `aliases`. `makeAuthorResolver(books, authors?)`: a book's own `author_id` always wins; else the single roster author matched; else slug(author).
- **Follows**: by author id or series key; following snapshots current books as known and dates as acknowledged. Alerts: `announced:<id>` (not known), `date:<id>:<from>><to>` (`slipped`/`moved-up`/`dated`) from release_history after the follow, plus a browser-noticed change vs the acknowledged date. Shelved/read books skipped. Optional `authors` argument on `collectFollowAlerts`/`snapshotFor`/`toggleAuthor`/`toggleSeries` enables alias matching; keys never depend on it.
- **Date reliability**: each resolved exact date is a Bernoulli trial (held once `asOf` passes it; failed if superseded). Not failures: partial date narrowed in its period, 1st-of-month placeholder fixed within the month. Author failure rate ~ Beta(κμ, κ(1−μ)); μ pooled with a Beta(1,1) hyperprior, κ by Kleinman (1973) moments over authors (clamped 1…50; 5 when < 3 authors have data). `pHold` = posterior mean of holding (1 once resolved); `meanSlipDays` = author's slips shrunk to the pooled mean with 3 pseudo-slips. `asOf` defaults to `dataAsOf` (latest scan date in data), never the clock. Current data has no failures yet, so output ≈ pooled rate.

## Invariants
- Alert keys and `seriesKey` format are stable (seen-keys in localStorage).
- Explicit series fields are never overridden; detections below 0.5 never create a series.
- No function reads the clock; `today`/`asOf` are parameters.

## Limits / next
- Detected series names can differ from the scanner's later explicit name ("Expanse" vs "The Expanse") → different follow keys.
- `series:continuation` ignores detection-only series until Python mirrors `detectSeries`. (Components now pass `authors`: workspace `collectFollowAlerts`/`toggleAuthor`/`toggleSeries` and `makeAuthorResolver` for follow ids; following-panel `isFollowed(b, f, makeAuthorResolver(books, authors))`.)
- Scanner should fill series from Wikidata P179 + P1545 and Open Library; authors from Wikidata QID.

## Test
`cd web && npx vitest run lib/series.test.ts lib/follows.test.ts` — table-driven blurbs (positives + negatives such as "the first contact"), explicit-field precedence, sequel resolution, next/gaps/status, continuation parity with `finishedSeries`, `sameAuthor` table + roster ambiguity, alias follows, stable keys, seen/re-follow, slip trials, EB prior fit, reliability ordering.
