---
name: scanner-feeds
description: Use when changing Perihelion's weekly scan pipeline, build_feeds.py, the digest JSON, iCal or RSS feeds, Markdown views, email reply commands, or the scan brief.
---
# Scanner and feeds

## Where
- External weekly LLM scanner ('Antigravity', Tuesdays) edits `data/books.json` / `authors.json`, reads `data/scan-brief.md`, then runs `python scripts/build_feeds.py [--today YYYY-MM-DD] [--apply-feedback "<cmd>"]…`.
- `scripts/build_feeds.py`: orchestration only. `main(argv)`, `build_scored`, `apply_feedback_commands`, `sort_for_feeds`, `track_release_dates`, `update_honor_alerts`, `recent_*`, `generate_ics`, `generate_rss`, `sync_markdown`. Writes `api/{upcoming,digest-latest,honor-alerts,taste,authors,scan-brief}.json`, `data/scan-brief.md`, `releases.ics`, `feed.xml`, `authors.md`, `seen_books.md`, `data/release_dates.json`, `data/honor_alerts.json`.
- `scripts/perihelion/feeds.py`: `score_books` (mirror of TS `scoreBooks`), `scan_model`, `posterior_from_saved`, `breakdown_from_contributions`, `days_until`, `has_fresh_honor`, `email_threshold`, `DEFAULT_EMAIL_THRESHOLD = 73`, `apply_feedback_command`.
- `scripts/perihelion/scan_brief.py`: `build_brief`, `render_markdown`, `write_brief`, CLI `python scripts/perihelion/scan_brief.py --today D [--root R]`.

## How it works
**Scoring** (`feeds.scan_model` → `feeds.score_books`): the preference model in `scripts/perihelion/model.py`.
- Model source: `taste.json` `model` (saved by the app on sync) when valid and it has seen at least as many events as the data hold; it is drifted from `as_of` to today (prior variances rebuilt from `PRIOR_SD` by feature name). Otherwise `build_model` replays the events in data/*.json from the slider prior (no events = the prior). `upcoming.json`/`digest-latest.json` report `model: {source, events, as_of}`.
- Per book, exactly as TS: `match_score = round(100·pLike)`; `triggers_email` = not muted, not dismissed, and (core, or score ≥ `taste.email_threshold ?? 73`, or an honor detected/announced in the last 7 days); `matched_tags` = `defining_tags`; `breakdown` (TS ScoreBreakdown keys, sums to match_score); `prediction {rating, sd, pLike, utility, contributions}` rounded to 1e-3; `days_until_release` null for partial dates. The old `score_breakdown` points field is gone.
- `honor_alert` (ledger, last 7 days) is a separate flag; it no longer forces `triggers_email` (the TS fresh-honor rule covers it when `detected` is set).
- Feeds sort: soonest full date, then score, then id. Digest `top_upcoming` = top 10 by score, ties by id.

**Email reply commands** (`apply_feedback_command(cmd, authors_data, taste, today, books_data)` → `{status: applied|noop|ignored, message, entry}`), mirroring `web/lib/signals.ts` / `recordTune`:
- `promote|add <Author>` → core, `watch` → watchlist, `mute` → muted. Existing author (id, name or alias): tier + `affinity_for_tier`, log `author-move`. Unknown: added with `tags: []` (B7), log `author-add`.
- `boost|dismiss <title or id>` → `user_signal` liked/dismissed, log `boost`/`dismiss` with `book_id` (model: probit observations).
- `tune <subgenre key or label> [to|=] <w>` → slider set to w (clamped 0.2–2.0, snapped to the 0.05 slider step), logged as a `tune` with `deltas`, same-day tunes merged.
- Log entries are prepended (newest first, as the app does). No command nudges `tag_weights` except `tune`. Every command is idempotent: if the end state already holds, nothing changes and nothing is logged. `main` saves only when something applied.

**Scan brief** (`build_brief(books, authors, taste, today, model?, scored?)`), deterministic given (data, today), no clock:
- `data_gaps`: books (not muted/dismissed) missing pages / isbn (isbn or isbn13) / synopsis (< 60 chars) / tags / cover, ordered by match score; authors (not muted) missing aliases / wikidata, core first.
- `look_for`: subgenres and authors by expected information of one rating, ½log₂(1 + xᵀΣx/0.8²) (Lindley 1956; MacKay 1992; = `gaussianInfoBits`). Subgenre probe x = bias + tag; author probe = a new book tagged like the author. With no events all subgenres tie (≈0.154 bits): tie-break fewest catalogue books, then key.
- `award_season`: `award_catalog.award_season(today, 6)` plus tracked books nominated (not won) for each, year ≥ last year.
- `stale`: in watch window (unreleased or released ≤ 90 days) and `last_reported` > 28 days old or missing; date passed but status still announced; partial date whose period starts within 180 days; no usable date.
- `series_watch`: explicit `series` (slug key, as the model), `state` watch (look for `#latest+1`) or next-announced (confirm date), `missing_numbers`, `engaged` (a read entry or a core author). Watch first, then engaged, then best match.

## Invariants
- `score_books` output equals TS `scoreBooks` on the same inputs (fixture test). Change `web/lib/scoring.ts` or `web/lib/model` → regenerate `scripts/tests/fixtures/score_books_ts.json`: `cd web && npx vite-node ../scripts/tests/fixtures/gen_score_books_ts.ts`.
- Reply commands never add tags or change tag weights (except `tune`) and are replay-safe.
- Same data + `--today` → byte-identical `scan-brief.json` / `.md`.

## Known issues
- `data/taste.json` still stores `email_threshold: 85` (the old points cut-off); with the model only core books and fresh honors email until it is set to 73 (data-layer).
- Python series watch uses explicit `series`/`series_number` only; TS cue detection (`series.ts`) is not mirrored. Follows live in the browser, so the brief cannot prioritise followed series.
- With 0 events, `look_for` is mostly ties: the information ranking only becomes useful once ratings land.
- `generate_rss`/`generate_ics` still stamp `now()` (DTSTAMP, pubDate): feeds are not byte-reproducible.

## Planned direction
- Digest adds the week's wildcard and the highest-information calibration card.
- Candidate generation (award-ballot PPR, author expansion, publisher sweep), embeddings + PCA, dedupe by ISBN (weekly-enrichment).

## Test
`python3 -m pytest scripts/tests -q`: `test_feeds_scoring.py` (TS parity, saved posterior, drift), `test_feedback_commands.py` (B5/B7, idempotence), `test_scan_brief.py`, `test_build_feeds_run.py` (end-to-end `main` on a temp copy of data/).
