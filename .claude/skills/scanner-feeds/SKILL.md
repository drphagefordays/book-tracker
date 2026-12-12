---
name: scanner-feeds
description: Use when changing Perihelion's weekly scan pipeline, build_feeds.py, the digest JSON, iCal or RSS feeds, Markdown views, email reply commands, or the scan brief.
---
# Scanner and feeds

## Where
- External weekly LLM scanner ('Antigravity', Tuesdays) edits `data/books.json` / `authors.json`, reads `data/scan-brief.md`, then runs `python scripts/build_feeds.py [--today YYYY-MM-DD] [--apply-feedback "<cmd>"]…`.
- `scripts/build_feeds.py`: orchestration only. `main(argv)`, `build_scored(books_data, authors_data, taste_data, today_iso, embedding_basis=None)`, `apply_feedback_commands`, `sort_for_feeds`, `track_release_dates`, `update_honor_alerts`, `recent_*`, `generate_ics`, `generate_rss`, `sync_markdown`. Writes `api/{upcoming,digest-latest,honor-alerts,taste,authors,scan-brief}.json`, `data/scan-brief.md`, `releases.ics`, `feed.xml`, `authors.md`, `seen_books.md`, `data/release_dates.json`, `data/honor_alerts.json`. Reads the optional extras via `scan_brief.load_extras(ROOT)`.
- `scripts/perihelion/feeds.py`: `score_books` (mirror of TS `scoreBooks`), `scan_model(books, authors, taste, today, embedding_basis=None, legacy_pairs=None)`, `ScanModel` (`source`, `reason`, `fingerprint`, `info()`), `SAVED_MODEL_REASONS`, `posterior_from_saved`, `breakdown_from_contributions`, `days_until`, `has_fresh_honor`, `email_threshold`, `DEFAULT_EMAIL_THRESHOLD = 73`, `apply_feedback_command`.
- `scripts/perihelion/scan_brief.py`: `build_brief(books, authors, taste, today, model?, scored?, extras?)`, `load_extras(root)`, `look_for`, `thompson_draw`, `triage_bits`, `iso_week`, `new_authors`, `announced_untracked`, `recall_summary`, `series_watch`, `render_markdown`, `write_brief`; CLI `python scripts/perihelion/scan_brief.py --today D [--root R]`.
- `scripts/recall_check.py` (B6): `python scripts/recall_check.py [--today D] [--root R] [--reference PATH]` → `api/recall.json`. `check`, `wilson_interval`, `norm_isbn`, `title_keys`, `scope_keys`, `run`, `main` (exit 1 when no reference list).

## How it works
**Model source** (`feeds.scan_model`, A2): always replays data/*.json with `build_model(..., legacy_pairs=LEGACY_PAIRS, today)` (no events = the slider prior). The app's saved posterior (`taste.json` `model`) is used only when `saved.fingerprint == model.fingerprint(replay)`, the saved `emb:*` count equals the books' embedding dims, and, if `data/embedding_basis.json` exists, equals its `k`, and the basis is not newer than the save (a saved `basis_id`, when present, must equal the basis `id`; without one, `fitted_on ≥ saved.as_of` counts as a re-fit after the save). Then it is drifted from `as_of` to today (prior variances rebuilt from `PRIOR_SD`). `ScanModel.reason` ∈ `fingerprint-match` (saved) | `no-saved-model` | `invalid-saved-model` | `fingerprint-missing` | `embedding-mismatch` | `fingerprint-mismatch` (all replay). `upcoming.json`, `digest-latest.json` and `scan-brief.json` report `model: {source, reason, events, as_of, fingerprint}` (the brief adds `rating_mean`).
- Why: the old rule ("saved when saved.events ≥ replay events") kept a stale save forever: `tune` is not an event, and the saved model counted legacy A/B picks the Python replay skipped, so email replies never reached the scores. Equal fingerprints mean the same posterior (to the 1e-6 rounding of `savePosterior`).

**Scoring** (`feeds.score_books`), per book exactly as TS: `match_score = round(100·pLike)`; `triggers_email` = not muted, not dismissed, and (core, or score ≥ `taste.email_threshold ?? 73`, or an honor detected/announced in the last 7 days); `matched_tags` = `defining_tags`; `breakdown` (TS ScoreBreakdown keys, sums to match_score); `prediction {rating, sd, pLike, utility, contributions}` rounded to 1e-3; `days_until_release` null for partial dates. `honor_alert` (ledger, last 7 days) is a separate flag. Feeds sort: soonest full date, then score, then id. Digest `top_upcoming` = top 10 by score, ties by id, each with `prediction_text`.

**Display text (G1/D1)**: feeds never show the 0–100 score. `feeds.format_prediction(prediction)` (mirror of TS `formatPrediction`, shared fixture `data/fixtures/format_prediction.json`) gives "4.2★ ± 0.6"; iCal descriptions and RSS items say `Predicted: 4.2★ ± 0.6`, `seen_books.md` has a `Predicted` column, and digest `top_upcoming[].prediction_text` is what the Tuesday email should quote. `match_score` stays in the JSON for sorting and the email threshold. `test_build_feeds_run.py` asserts no "Match Score" or "/100" in feed.xml, releases.ics, seen_books.md.

**Email reply commands** (`apply_feedback_command(cmd, authors_data, taste, today, books_data)` → `{status: applied|noop|ignored, message, entry}`), mirroring `web/lib/signals.ts` / `recordTune`:
- `promote|add <Author>` → core, `watch` → watchlist, `mute` → muted. Existing author (id, name or alias): tier + `affinity_for_tier`, log `author-move`. Unknown: added with `tags: []` (B7), log `author-add`.
- `boost|dismiss <title or id>` → `user_signal` liked/dismissed, log `boost`/`dismiss` with `book_id` (model: probit observations).
- `tune <subgenre key or label> [to|=] <w>` → slider set to w (clamped 0.2–2.0, snapped to the 0.05 slider step), logged as a `tune` with `deltas`, same-day tunes merged.
- `theme accept <t> [under <subgenre>]`, `theme reject <t>`, `theme rename <t> to <label>`, `theme merge <t> into <t|subgenre>` (plan F4): needs `themes_data` (build_feeds passes data/themes.json); the entry is `model.theme_decision_entry`, identical to the app's `recordThemeDecision` (golden parity). No-ops say why.
- Log entries are prepended (newest first). No command nudges `tag_weights` except `tune`. Idempotent: if the end state already holds, nothing changes or is logged. `main` saves only when something applied. Any applied command changes the fingerprint, so the scan replays (A2).

**Scan brief** (`build_brief`), deterministic given (data, extras, today), no clock:
- `look_for` (B1): one Thompson draw w̃ = μ + Lz (LLᵀ = Σ, z from `mulberry32(fnv1a("brief:" + ISO week))`, Box–Muller `gaussian`) per ISO week of `--today` (Thompson 1933; Russo et al. 2018). Probes: subgenre = e_bias + e_tag (all subgenres listed), author = a new book by them tagged like the author (top `LOOK_FOR_N = 8`, muted skipped). Rank = w̃ᵀx desc, ties by key. Each row: `draw`, `p_like`, `utility`, `utility_sd` (√xᵀΣx), `bits` = exact mutual information of one **triage** answer (ordinal probit, `NOISE["triage"] = 1.0`, cuts −0.25/0.35; `triage_bits`, BALD over 3 classes with a trapezoid rule on z ∈ [−8, 8], h = 0.1, Trefethen & Weideman 2014), not the Gaussian proxy. JSON adds `week`, `seed`, `method: "thompson"`, `bits: "triage-ordinal-probit"`.
- `new_authors` (B2): `data/candidates.json` author rows with `tracked: false` and not in authors.json, by `rank`, top `NEW_AUTHORS_N = 10`, with provenance `{via, label, edge, share}` (label resolves `author:<id>` to a name). Names are de-slugged ids (candidates.json stores no names).
- `announced_untracked` (B2): `data/forthcoming.json` rows without `matched_existing_id`, muted authors skipped, each scored as a probe book by its author (`p_like`), sorted by p_like, date, title; with `generated`, `age_days`, `source`, `authors_checked`. `None` when the file is missing.
- `frontier` (F5): active child themes and tracked authors with < 3 rated books, probes ranked by the same weekly draw (`FRONTIER_N` 8), each with `why` ("because you like <parent>" when μ_parent > 0). `theme_candidates`: candidate themes awaiting a decision (support desc), with cohesion, nearest, examples; the Markdown lists reply syntax.
- `scan_model(..., themes=)` and `score_books` handle child-theme features; the saved-posterior path takes merged-key `theme_sources` from the replay.
- `recall`: the last `api/recall.json`, misses capped at 10. `None` when missing.
- `data_gaps`: books (not muted/dismissed) missing pages / isbn (isbn or isbn13) / synopsis (< 60 chars) / tags / cover, by match score; authors (not muted) missing aliases / wikidata, core first.
- `award_season`: `award_catalog.award_season(today, 6)` plus tracked books nominated (not won) for each, year ≥ last year.
- `stale`: in watch window (unreleased or released ≤ 90 days) and `last_reported` > 28 days old or missing; date passed but status still announced; partial date whose period starts within 180 days; no usable date.
- `series_watch` (B5): explicit `series` (slug key), `state` watch (look for `#latest+1`) or next-announced (confirm date). `engaged` = a book in the series is read or rated; `missing_numbers` (backlist gaps) only when engaged, else `[]`. Also `finished`, `rated`, `core_author`. Order: watch first, engaged, core author, best match, key.
- `load_extras(root)` reads `data/candidates.json`, `data/forthcoming.json`, `data/embedding_basis.json`, `api/recall.json`; each is optional (missing or unparseable → None).

**Recall check** (B6, monthly, on David's machine): reference = `data/reference/forthcoming.csv` (columns `title, author, release_date, isbn13` optional; header case-insensitive) or `.json` (list or `{books: [...]}`). Scope = tracked non-muted authors (id/name/alias) + candidates.json author ids; the rest counts as `out_of_scope`. Match: ISBN-13 (ISBN-10 converted) against `isbn13`/`isbn`, then author key + normalised title (NFKD, accents/punctuation dropped, `&`→`and`, leading article dropped; full or main title before `:`/` - `). Output `{schema_version, generated, reference, n, hits, recall, wilson95: [lo, hi], matched_by: {isbn, title}, out_of_scope, misses}` (Wilson 1927; misses ≤ 50, sorted by date).
- How David fills `data/reference/`: once a month, copy the next ~3 months of a forthcoming-books listing that is independent of the scanner's sources (ISFDB's forthcoming books listing or Locus's monthly "Forthcoming Books") into a spreadsheet with those four columns, save as CSV, run `python scripts/recall_check.py`, then the weekly build shows the result in the brief. Whether to commit `data/reference/` is his call (it is input only).

## Invariants
- `score_books` output equals TS `scoreBooks` on the same inputs (fixture test). Change `web/lib/scoring.ts` or `web/lib/model` → regenerate `scripts/tests/fixtures/score_books_ts.json`: `cd web && npx vite-node ../scripts/tests/fixtures/gen_score_books_ts.ts`.
- The saved posterior is used only on a fingerprint match; any reply command, rating, slider move or new tag forces a replay.
- Reply commands never add tags or change tag weights (except `tune`) and are replay-safe.
- Same data + extras + `--today` → byte-identical `scan-brief.json` / `.md` and `recall.json`. The Thompson draw changes only when the ISO week changes.

## Pitfalls
- `scan_model` must use the same legacy pairs as the app (`LEGACY_PAIRS`, archetypes.ts) or the fingerprints never match; tests with the golden data pass `legacy_pairs=GOLDEN["inputs"]["legacy_pairs"]`.
- The fingerprint hashes feature *names*, not book vectors: a re-fitted basis with the same `k` leaves it unchanged. Until `savePosterior` writes `basis_id`, the `fitted_on ≥ as_of` date rule is the only guard (conservative: a same-day refit forces a replay, which is always correct).
- The draw's dimension order is the feature order; adding a feature reshuffles that week's ranking (still deterministic).
- `triage_bits` at the prior are ~0.076 for every subgenre: do not rank by them with no events.
- candidates.json author ids are slugs; the brief's names are guesses ("james-s-a-corey" → "James S A Corey").
- forthcoming.json comes from Open Library (B3) whose forthcoming coverage is partial: an empty section does not mean nothing is announced.
- `generate_rss`/`generate_ics` and `generated_at` still stamp `now()`: those outputs are not byte-reproducible (the brief and recall are).

## Known issues
- Python series watch uses explicit `series`/`series_number` only; TS cue detection (`series.ts`) is not mirrored. Follows live in the browser, so the brief cannot prioritise followed series.
- Recall needs a hand-made reference; with ~20 in-scope rows a month the Wilson interval is ±0.2 wide, so read trends over months.

## Open items (ids in `.claude/BACKEND_PLAN.md`)
- B4 wiring: once `scripts/perihelion/schema.py` exists, `build_feeds.main` validates + migrates books/authors/taste before anything is written and exits 1 listing the problems.
- C8: digest adds the week's wildcard and the highest-information calibration card (needs a Python `pickWildcard` mirror or the app writing the week's pick on sync).
- C7 (with weekly-enrichment): tag-repair flags shown in the brief.
- `savePosterior` should record the embedding `basis_id` so a re-fitted basis invalidates the save (data via preference-model; `scan_model` already checks `saved["basis_id"]` when present).
- Deterministic `DTSTAMP`/`pubDate`/`generated_at` from `--today`.

## Test
`python3 -m pytest scripts/tests -q`: `test_feeds_scoring.py` (TS parity, saved posterior on fingerprint match only, stale reasons, embedding dims, `tune`/`dismiss` replies change scores despite an older save with legacy picks), `test_feedback_commands.py` (B5/B7, idempotence), `test_scan_brief.py` (triage bits vs Monte Carlo, Thompson determinism per week, shipped-prior frequency over 52 weeks, new authors / announced / recall sections, B5 engagement), `test_recall_check.py` (Wilson values, ISBN-10→13, title/alias matching, scope, deterministic file), `test_build_feeds_run.py` (end-to-end `main` on a temp copy of data/: model block reasons, optional extras reach the brief).
