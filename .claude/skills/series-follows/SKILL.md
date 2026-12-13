---
name: series-follows
description: Use when changing Perihelion's series detection, following authors or series, or release-date alerts (announced, slipped, moved up).
---
# Series and follows

Read `.claude/skills/perihelion-backend/SKILL.md` and `.claude/BACKEND_PLAN.md` first.
This mechanic owns **only** `web/lib/series.ts` and `web/lib/follows.ts` (+ their tests).
Everything else below is context; changes there go under **Wiring needed**.

## Where (file:function)
**`web/lib/series.ts`** (pure, no clock)
- `seriesKey(name)` = `slugify` from `lib/scoring.ts` (same algorithm as `lib/model/features.ts slug` and Python `model.slug`). Follow keys and seen-alerts depend on it.
- `looseSeriesKey(name)`: seriesKey minus leading `the-` and a trailing generic noun; used **only** to match a cue against an explicit name inside `detectSeries`.
- `SERIES_CUES`, `SERIES_MIN_CONFIDENCE` (0.5), `parseSeriesNumber` (digits, decimals, one…twelve, Roman I–X).
- `detectSeries(book, {books?})` → `SeriesInfo | null` (may be below 0.5); `seriesOf(book, books?)` → same, filtered at 0.5.
- Internals: `RE` (regex table), `detectInText`, `fromTail`, `cleanName`, `sizeOf`, `FINAL_CUE`, `A_NOVEL_STOP`, `NAME_STOP`, `titleIndex`.
- Reading order: `seriesIndex(books)`, `seriesBooks(series, books)`, `nextUnread(series, books, today)`, `gaps(series, books)`, `seriesStatus(series, books, today)`, `isReleased(date, today)`.
- Model feature view: `seriesContinuation(book, books)` (mirrors `series:continuation`).

**`web/lib/follows.ts`** (pure except `loadFollows`/`saveFollows`)
- State: `FollowState`, `EMPTY_FOLLOWS`, `followsStorageKey` (`perihelion_follows_<profile>_v1`), `loadFollows` (validated through `normalizeFollows`: wrong-shaped fields → empty, wrongly typed entries dropped), `saveFollows` (swallows quota errors).
- Re-exports `seriesKey, seriesOf, seriesIndex, detectSeries` and types `SeriesInfo, SeriesGroup` (components import from here; a test pins it).
- Authors: `nameTokens`, `sameAuthor(a, b, roster?)`, `makeAuthorResolver(books, authors?)`, `authorIdOf` (author_id or slug).
- Follows/alerts: `isFollowed(book, f, resolve?, books?)`, `collectFollowAlerts(books, f, authors?)`, `snapshotFor`, `toggleAuthor`, `toggleSeries`, `markAlertsSeen`; internals `followedSince`, `daysBetween`, `dateAlertKind`.
- Reliability: `dateTrials(book, asOf?)`, `dataAsOf(books)`, `fitSlipPrior(stats)`, `dateReliability(book, books, {asOf?, authors?})`, constants `SLIP_PRIOR_STRENGTH_DEFAULT/MIN/MAX`, `SLIP_DAYS_PRIOR_N`.

**Callers (not owned)**
- `web/components/book-radar-workspace.tsx`: `loadFollows`/`saveFollows`, `makeAuthorResolver(booksData.books, authors)` for follow ids, `collectFollowAlerts(allScoredBooks, follows, authors)`, `toggleAuthor`/`toggleSeries(..., localIsoDate(), authors)`, `markAlertsSeen`, dossier uses `seriesOf(selectedBook, booksData.books)`.
- `web/components/following-panel.tsx`: `seriesIndex(books)` for suggestions, `seriesOf(b, books)`, `isFollowed(b, f, makeAuthorResolver(books, authors), books)`.
- **Not called anywhere in the app**: `nextUnread`, `gaps`, `seriesStatus`, `seriesContinuation`, `dateReliability` (and its helpers). They are tested library code only.
- Python: `scripts/build_feeds.py track_release_dates` (writes `release_history` + `data/release_dates.json` ledger), `recent_release_changes` (last 30 days, for feeds); `scripts/perihelion/scan_brief.py series_watch` (brief "Series watch"; groups via `detect_series`/`series_index`/`series_status`, a Python port of this file's detection and `seriesStatus`, H4); `scripts/perihelion/model.py series_key_of / finished_series` and `web/lib/model/features.ts seriesKeyOf / finishedSeries` (the model feature); `scripts/perihelion/enrich/claude.py apply_profile` (fills `series`/`series_number` from Claude at confidence ≥ 0.8, only when empty).

## How it works
### Series detection (`detectSeries`)
1. **Explicit fields win, never changed.** `book.series` → `{confidence 1, source "explicit"}`. A cue whose `looseSeriesKey` equals the explicit one may fill a missing `number` and add `size`; `final` from `FINAL_CUE` on the synopsis or the matching cue. With only `series_number` set, the best cue supplies the name and the explicit number overrides the cue's.
2. **Cues** over `title + "\n" + synopsis`; first match of each regex, highest confidence wins. Hand-set precisions (Hearst 1992, COLING, lexical patterns trusted by how rarely they misfire); **ordinal, not fitted**: no labelled corpus (28 books, most explicit). Tests pin the order and the 0.5 cut.

| cue | example | conf |
| --- | --- | --- |
| numberedNoun | "Book 5 in the X series", "Book III of the X Saga" | 0.95 |
| bracketed | "(X #3)", "(X, Book 1)" | 0.9 |
| ordinalNoun / openingNoun | "the third novel in the X trilogy" / "opening volume of the X cycle" | 0.9 |
| numbered (no noun) | "Book 2 of X" | 0.8 |
| launches | "kicks off a new X trilogy" (number 1) | 0.8 |
| sequelResolved | "sequel to <title in data>" → that book's series, number+1, conf = min(0.8, its conf) | 0.8 |
| opening (no noun) | "opening book in X" | 0.75 |
| aNovel | "A Culture Novel" (stoplist `A_NOVEL_STOP` of blurb adjectives) | 0.6 |
| ordinalArticle / ordinalBare | "the second book of the X" / "second book of X" | 0.6 / 0.4 |
| sequelUnresolved | "sequel to X" with X unknown (number 2) | 0.35 (reported, never a series) |

   Name grammar: capitalised word runs with joiners (of/the/and…); skips a possessive author ("Ian McDonald's"), ≤2 lower-case descriptors before/after; trailing " Series" stripped; numbers/pronouns rejected (`NAME_STOP`). "the second **novella** in X" gives no number. `size` from duology…octet anywhere in the text (`sizeOf`). Sequel resolution calls `detectSeries(hit, {books: undefined})`: one hop only, no chains.
### Reading order
- `seriesIndex`: groups `seriesOf(b, books)` by **strict** `seriesKey`; name = explicit spelling if any book is explicit; books sorted by number (missing = 999), then release_date (missing = "9999"), then id; groups sorted by name.
- `nextUnread`: first not-read/not-DNF entry with a whole or missing number; x.5 novellas only when no main entry is open. `released` from `isReleased`.
- `gaps`: whole numbers 1…(max **read** number − 1) not read/DNF: `announced` if the data has that number, else `unknown`. DNF books are not gaps; DNF does not raise the max.
- `seriesStatus`: `size` = max cue size, else the finale's integer number. `complete` if the finale (or the size-th entry) is released; else `next-announced` (soonest future date, `final` flag); else `ongoing`. `latestNumber` = max number.
- `isReleased`: "YYYY-MM" out after `YYYY-MM-31`, "YYYY" after `YYYY-12-31` (string compare; "-31" is fine lexically); unparseable → undefined. Python `scan_brief.is_released` mirrors it via `period_bounds`.
### Model feature
`seriesContinuation.value` = 1 iff another **read** book shares slug(explicit `series`): identical to `series:continuation` in TS and Python. `detectedKey` exposes the detection key, which the model does not use (parity).
### Authors
- `nameTokens`: NFKD accent fold, "Surname, Given" reordered (not for "X, Jr."), lower case, dots → spaces ("E.J." = "e j"), Jr/Sr/II–IV dropped.
- `sameAuthor`: equal ids; equal token lists over names+aliases; or initials-compatible (same token count ≥2, equal surname ≥2 letters, each given token equal or an initial of the other, ≥1 full given name). Initials match refused if the roster holds a third author either form fits (Fellegi & Sunter 1969: a wrong merge hides an author; a missed one only splits alerts). Dropped middle names and reordered names match only via `aliases`.
- `makeAuthorResolver`: book's own `author_id` always wins (keeps stored follow ids valid); else the unique canonical roster id it matches (roster = `authors` + ids seen on other books; id-less names join only for ambiguity); else `slugify(author)`. Cached per name.
### Follows and alerts
- Follow = author id → date, or seriesKey → `{name, followed}`. Series matching everywhere (`isFollowed`, `followedSince`, `snapshotFor`) uses `seriesOf(book, books)`, so a series known only from "sequel to <title in data>" is followable. Toggling re-runs `snapshotFor`: every currently followed book becomes `known`, and its date is acknowledged in `dates` if none yet.
- `collectFollowAlerts`: skips unfollowed, `is_cataloged`, `read`, and backlist books (`isBacklist`, plan B7: published last year, not an announcement). Unknown book → one `announced:<id>` alert (to = current date, date = `last_reported`). Known book → **at most one net** `date:<id>:<from>><to>`: from = acknowledged `dates[id]`, else (legacy state with no ack) the first `release_history` entry with `changed_on ≥` follow date; to = current `release_date`. No alert when from = to (moved and moved back) or both name the same day. `date` = last `changed_on` since the follow, else `last_reported`. Kind: `slipped` (shift > 0), `moved-up` (shift < 0), `dated` when either side isn't a full date. `via`/`since` = the earliest of the author and series follow. Sorted by `date` desc, then key.
- `markAlertsSeen`: adds keys to `seen`, books to `known`, and moves `dates[id]` to the current date.
- Scanner side (`track_release_dates`): ledger `dates[id]` = last run's date; on change appends `{date: old, changed_on: today}` to `release_history` (no duplicate of the last entry). History only records changes between **build_feeds runs**.
### Release-date reliability (`dateReliability`)
- **Trials** (`dateTrials`): sequence = history dates + current. Each superseded date is a failure, except (a) a partial date refined inside its period (`to.startsWith(from)`, e.g. "2027" → "2027-06-15") and (b) a 1st-of-month placeholder fixed within the month ("2027-02-01" → "2027-02-09"). Slips (shift > 0 days) are kept for delay. The current date counts as one *held* trial once its period end ≤ `asOf` (also for partial dates). Future dates are right-censored: not counted.
- **Prior**: author failure rate θₐ ~ Beta(κμ, κ(1−μ)), empirical Bayes (Efron & Morris 1975; Casella 1985). μ = (K+1)/(N+2) (pooled, Beta(1,1) hyperprior). κ by method of moments for unequal group sizes (Kleinman 1973, JASA): S = Σnᵢ(pᵢ−p̂)², ρ = (S/(p̂(1−p̂)) − (m−1)) / (N − Σnᵢ²/N), κ = 1/ρ − 1 clamped to [1, 50]; ρ ≤ 0 (no overdispersion) → 50. Fewer than 3 authors with data, p̂ ∈ {0,1}, or degenerate denominator → `fit: "default"`, κ = 5.
- **Posterior**: α = κμ + failedₐ, β = κ(1−μ) + heldₐ; `pHold` = β/(α+β), or 1 once the current date is past `asOf`. `meanSlipDays` = (Σ own slips + 3·pooled mean) / (own count + 3).
- **Constants and why**: κ default 5 = an author's record outweighs the pool after five resolved dates; κ min 1 = never judged on one date alone; κ max 50 = beyond that the pool swamps any realistic author record; `SLIP_DAYS_PRIOR_N` 3 = slip sizes range days→years, so one slip mustn't define an author.
- `asOf` defaults to `dataAsOf(books)` = latest `last_reported` / `changed_on` in the data, never the clock. Every call refits the prior over all books (O(n) per call).

## Invariants
- `seriesKey` format and alert keys (`announced:<id>`, `date:<id>:<from>><to>`) are stable: localStorage `seen` depends on them. Author matching must never change a key.
- Explicit `series`/`series_number` are never overridden; detections < 0.5 never create a series, a follow match or a group.
- `series:continuation` uses explicit `series` only (TS/Python parity, `data/fixtures/model_golden.json`).
- No function reads the clock; `today`/`asOf` are parameters. Same data → same output.
- A book's own `author_id` beats any name match.

## Tests
- `cd /home/user/<worktree>/web && npx vitest run lib/series.test.ts lib/follows.test.ts` (96 tests, all pass as of 2026-12-13).
  series: cue positives/negatives tables ("the first contact" etc.), explicit precedence, finale/size, novella numbering, sequel resolution, numbers, `isReleased` partial dates, nextUnread/gaps/status, continuation parity with `finishedSeries`.
  follows: `sameAuthor` table + roster ambiguity, resolver, stable keys, seen/re-follow, series follow, alias follows, re-exports, one net date alert (A→B→C, moved back, re-ack, no-ack fallback, same-day, partial), sequel-only series follow, `loadFollows` shape validation, trials, `dataAsOf`, prior fit (default vs moments), reliability ordering, determinism.
- Python touching this mechanic: `python3 -m pytest scripts/tests -q -k "series or release"` (`test_series_watch`, `test_series_gaps_need_engagement`, `test_period_bounds_and_is_released`, `test_finished_series_before`, enrich `test_apply_profile_fills_series_gaps_only_when_confident`). `test_series_parity.py` (Python port vs `scripts/tests/fixtures/series_ts.json` from `gen_series_ts.ts`), `test_release_tracking.py` (`track_release_dates`, `recent_release_changes`, H4).
- Checks: `cd web && npx next typegen && npx tsc --noEmit && npx eslint lib/series.ts lib/follows.ts lib/series.test.ts lib/follows.test.ts`.

## Pitfalls
- **Strict vs loose keys.** Grouping, follows and the model use strict `seriesKey`; only `detectSeries` uses `looseSeriesKey`. "Expanse" (detected) and "The Expanse" (explicit, on another book) become two groups and two follow keys.
- **Always pass `books` to `seriesOf`/`isFollowed`** when a catalogue is at hand; without it "sequel to <title>" can't resolve and that book silently isn't followed via its series.
- **Date alerts are net, not per step.** An unseen A>B key from before H2 is not shown any more once the date moves on to C; the A>C alert replaces it. Keys keep the `date:<id>:<from>><to>` format.
- **The scanner edits dates between runs.** `release_history` only sees what differs between two `build_feeds.py` runs; a change made and reverted in between is invisible. The browser `dates` ack is the backstop.
- Same-day changes (shift 0, e.g. a time suffix) produce no alert, and the ack is not moved; `dated` when either side is partial.
- **Partial current dates count as held trials** once their period ends, though the header says "exact dates". Superseded partial dates that aren't refinements ("2027-05" → "2027-07-01") count as failures.
- `isReleased` and Python `is_released` must stay identical; change both together (scanner-feeds owns the Python).
- **Any change to `series.ts` detection or `seriesStatus` breaks the Python port** (scanner-feeds `scan_brief.py`): regenerate `scripts/tests/fixtures/series_ts.json` with `cd web && npx vite-node ../scripts/tests/fixtures/gen_series_ts.ts` and tell scanner-feeds; `test_series_parity.py` fails until both agree. New cue blurbs from `series.test.ts` belong in the generator too.
- `detectSeries` takes the **first** match of each regex only; a synopsis that mentions another series earlier wins.
- Adding a cue: give it a precision relative to the table, add positive and negative blurbs, keep `A_NOVEL_STOP` in sync with new blurb adjectives.
- `dateReliability` refits per call: call it once per render for a list, not inside a per-book loop over large catalogues (fine at 28 books).
- Header comment in `series.ts` says explicit fields come from "Wikidata P179 + P1545, Open Library"; today they come from the external scanner and Claude enrichment (C3 not built).

## Thin-data limits (2026-12-12)
- Data: 28 books, 13 with explicit `series` (12 distinct names), 9 with `series_number`, 4 `release_history` entries in total, no ratings.
- Cue precisions are judgements; with this few pattern-only books, fitting them is impossible (would need ~100+ labelled blurbs per cue).
- Reliability: few resolved dates and almost no failures, so `fitSlipPrior` returns `default` (κ = 5) and `pHold` ≈ pooled μ for every author; the per-author term matters only after a few dozen resolved dates across ≥3 authors. `meanSlipDays` is undefined until a slip is recorded.
- `series:continuation` has no effect until books are rated/read.

## Open items (BACKEND_PLAN ids)
- **C3** (todo, with weekly-enrichment): series from Wikidata P179/P1545 and Open Library in the scanner; then mirror or retire cue detection.
- **B5** (done, PR #19, scanner-feeds): `series_watch` lists missing numbers only for engaged series (read or rated a book).
- **E1** (doing): this file brought to the E1 format.
- New, unnumbered (propose ids when adding to the plan):
- **H2** (done, pending merge): one net date alert per book (ack → current).
- **H3** (done, pending merge): `books` threaded through `isFollowed`/`followedSince`/`snapshotFor`, dossier and following panel.
  - Group/follow by `looseSeriesKey` or alias explicit names, with a migration for stored follow keys.
  - Done (H4, scanner-feeds, pending merge): `series_watch` mirrors `seriesStatus` (complete / finale / size) and groups detected series like `seriesIndex`, with a TS parity fixture.
  - Surface `nextUnread`/`gaps`/`seriesStatus`/`dateReliability` in the app or digest (UI: integrator; feeds: scanner-feeds).
  - Feed `series:continuation` from detection now that Python mirrors `detectSeries` (`scan_brief.detect_series`; preference-model would move it into `model.py` + golden fixture).
