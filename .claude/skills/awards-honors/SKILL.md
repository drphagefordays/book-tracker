---
name: awards-honors
description: Use when changing Perihelion's award catalog, how honors or author pedigree affect scores, honor detection (Wikidata, manual --add, CSV import), award-season timing, or award alerts.
---
# Awards and honors

Read `perihelion-backend/SKILL.md` and `.claude/BACKEND_PLAN.md` first. This mechanic owns
`web/lib/honors.ts`, `scripts/award_catalog.py`, `data/award_catalog.json`, `scripts/fetch_awards.py`.
It does **not** own the honor features (`web/lib/model/features.ts`, `scripts/perihelion/model.py`:
preference-model), the alert ledger (`scripts/build_feeds.py`: scanner-feeds), the brief's award section
(`scripts/perihelion/scan_brief.py`: scanner-feeds), the award graph (`scripts/perihelion/enrich/candidates.py`:
weekly-enrichment) or the Award Watch UI (`web/components/book-radar-workspace.tsx`: integrator).

## Data shapes
- `BookHonor` (`web/lib/types.ts`): `{award: catalog key, category?, year?, result: "won"|"nominated",
  stage?: "finalist"|"shortlist"|"longlist" (nominations only), announced?: ISO, detected?: ISO, source?: URL}`
  in `books[].honors`. Schema (`schema.ts`/`schema.py`) checks only `award` is a string and `result` is won|nominated.
- `books[].awards: string[]`: free-text **pedigree** labels (awards the author won for earlier work), stored per
  book, not on the author record. 18 of 28 books carry them; only 1 book has `honors` (2 wins) on main.
- `taste.award_boosts`: boost name → points (Hugo 12, Nebula 10, Arthur C. Clarke 10, Locus/BSFA/Philip K. Dick 8,
  Campbell Memorial/World Fantasy 7, British Fantasy/Kitschies/Le Guin/Booker/National Book Award/Pulitzer 6,
  Otherwise/Women's Prize 5). Hand-set; these are feature *scales*, the model learns the weights.

## Where (file:function)
- **`data/award_catalog.json`**: single source of truth, `{schema_version: 1, _about, awards: [...]}`; 17 awards,
  each `key, label, short, boost, patterns, default_stage, categories (informational), calendar
  {approximate, longlist_months, shortlist_months, winner_month, note}`. Edit the JSON, never the loaders.
- `web/lib/honors.ts` (imports the JSON; Turbopack root = repo root, see `web/next.config.ts`):
  - `AWARD_CATALOG_ENTRIES` (full rows), `AWARD_CATALOG` (key/label/short/boost), `awardInfo(key)`
    (unknown key → `{key, label: key, short: key, boost: key}`).
  - `isWin`, `honorStageLabel` (Won/Finalist/Shortlist/Longlist/Nominee), `honorTitle` ("Hugo Award · Best Novel · 2027"),
    `sortHonors` (won < finalist/shortlist/other < longlist, then newest year), `summarizeHonors`.
  - `honorScore(honors, taste)` **@deprecated**, used only by `scoring.ts:legacyScoreBook`.
  - `honorKey(bookId, h)` = `book|award|category|year|result` (display keys).
  - `honorAlertKey(bookId, h)` = `honorKey` + `|longlist` while a nomination is on a longlist;
    `honorAlertAliases(bookId, h)` = keys meaning "already alerted" (the alert key; the same with the year blank;
    for a longlist, the pre-stage `honorKey`).
  - `collectHonorAlerts(books)` → `HonorAlert[]` (`key`, `aliases`, `book`, `honor`, `date`), skipping backlist books (`isBacklist`, plan B7: their ballots are old news; mirrored in `build_feeds.update_honor_alerts`) and
    `tier: muted` and `user_signal: dismissed` books, dated `detected ?? announced ?? ""`, newest first, wins first
    on ties. `unseenHonorAlerts(alerts, seen)` (no alias seen) and `seenAlertKeys(alerts, seen)` (seen plus keys
    seen through an alias, for `award-watch.tsx`'s `seen.has(a.key)`).
  - `awardSeason(todayIso, weeks)` → `AwardSeasonEntry[]` (see below).
- `scripts/award_catalog.py`: `load_catalog`, `AWARDS`, `BY_KEY`, `STAGES`, `RESULTS`, `DEFAULT_STAGE`,
  `match_award(label)`, `honor_key`, `STAGE_RANK`/`stage_rank`, `honor_alert_key`, `honor_alert_aliases`, `honor_slot`,
  `same_honor`, `stage_label`, `honor_title`, `merge_honor`, `award_season`.
- `scripts/fetch_awards.py`: `titles_match`, `run_query` (SPARQL), `retry_delay`, `query_with_backoff`
  (`RateLimited`), `honors_from_bindings`, `_award_key`, `honor_field_errors`, `parse_honor_csv`, `main` (modes: Wikidata, `--fixture`, `--add`, `--from-csv`; `--book`, `--books`, `--today`, `--dry-run`).
- Consumers: `features.ts:featureVector` / `model.py:feature_vector` + `model.py:award_boost_of`;
  `scoring.ts:hasFreshHonor` / `feeds.py:has_fresh_honor` (email trigger); `build_feeds.py:update_honor_alerts`,
  `recent_honor_alerts`, RSS in `generate_rss`, markdown Honors column; `scan_brief.py:award_watch`;
  `candidates.py:build_graph` (award nodes); workspace `AWARD_BOOST_OF`, `collectHonorAlerts`, `unseenHonorAlerts`, `seenAlertKeys`, `HONOR_SEEN_KEY`.

## How it works
**Scoring (preference model, not here).** `awardBoostOf = (k) => awardInfo(k).boost` (Python `award_boost_of`,
same fallback to the key). `featureVector`:
- `honor:won` = max over the book's wins of `award_boosts[boost] ?? 5` / `AWARD_SCALE` (12, so a Hugo win = 1).
- `honor:nominated` = same max over nominations, ×0.5 for `stage: longlist`.
- `pedigree` = max over `book.awards` labels of boost/12 where `wordMatch(label, boostName)` (whole word, case-insensitive).
- Priors (`posterior.ts`): mean `honor:won` 0.3★, `honor:nominated` 0.15★, `pedigree` 0.15★; sd `honor` 0.2,
  `pedigree` 0.15. Weights are learned from ratings/triage like any other feature.
- Fallback 5 = the lowest boost in use; an unknown award still counts a little.

**Legacy score.** `honorScore`: max over honors of `round1(boost × factor)`, factor won 1.5 / longlist 0.5 / else 1,
unknown boost 5. `legacyScoreBook` combines it with substring (not whole-word) pedigree matching. No Python twin
exists any more (Python scores only through the model).

**Detection (fetch_awards.py).**
- Wikidata: one SPARQL per distinct author (`rdfs:label "<author>"@en`, P50), P166 → won, P1411 → nominated,
  year from qualifier P585, source from reference P854; 1 s sleep between authors. Skips `tier: muted` and
  `user_signal: dismissed` books. Other errors log and treat the author as empty.
- HTTP 429 (`query_with_backoff`): wait `Retry-After` seconds if numeric, else 15·2^k s (15, 30, 60; the last spans
  one full 60-s WDQS query-time window), capped at 120 s, and retry the same author up to `RATE_LIMIT_RETRIES` = 3
  times; then that author is skipped (honors kept as they are) and the loop continues. Circuit breaker: after
  `BREAKER_AUTHORS` = 3 consecutive authors give up, or when the `BACKOFF_BUDGET_S` = 600 s run budget is spent,
  the remaining lookups are skipped. Skipped authors are listed on stderr. No jitter (one client).
- `titles_match`: normalise with `fetch_covers.words` (NFKD, accents stripped, `&`→and, articles dropped); exact
  match, or equal main title before `:` with ≥4 chars. Deliberately stricter than covers' 75 % Jaccard.
- `match_award`: first catalog award (in order) whose pattern is a substring of the lower-cased label; the remainder
  after stripping a leading `for`/dash is the category ("Hugo Award for Best Novel" → `("hugo", "Best Novel")`).
- Nominations get `stage = DEFAULT_STAGE[key]`; a win and a nomination of the same honor (`same_honor`, so a
  year-less nomination pairs with a dated win) keep the win; dated rows are merged before year-less ones.
- `--add BOOK --award K --result R [--stage --year --category --announced --source]`: same checks as a CSV row via
  `honor_field_errors` (award key/label/short/pattern, result, stage ∈ STAGES and none on a win, year 1900–2100,
  announced `YYYY-MM-DD`, source http(s)); any error → stderr, exit 2, nothing written. Nominations without
  `--stage` get `default_stage`. Outcome "same" prints "already recorded" and is not a change (no write).
- `--from-csv`: header `book_id,award,result,stage,year,category,source,announced` (first three required, unknown
  columns are an error). Award = key, label, short or a pattern match. Stage ∈ STAGES or empty (defaults from
  `default_stage` for nominations); wins must have no stage; year 1900–2100; announced `YYYY-MM-DD`; source http(s).
  Any bad row → all errors printed to stderr, exit 2, nothing written. File read as `utf-8-sig` (Excel BOM).
- `merge_honor(existing, new, today)`: match = exact slot (award, lower(category), year), else a `same_honor` record
  (same award and category, a year missing on either side; newest year if several). A book is eligible for an
  award category in one year, so year-less and dated records of it are one honor. Match not a win and `stage_rank`
  higher (longlist 1 < shortlist = finalist = none 2 < won 3) → update fields, drop stage on win,
  `detected = today`, "upgraded". Otherwise fill missing year/source/announced → "updated" (written, no new
  alert), or "same". A win is never downgraded. No match → append with `detected` defaulted to today, "added".
- Writes `books.json` (with wall-clock `updated_at`) only if there were changes and not `--dry-run`.

**Alerts.** `build_feeds.py:update_honor_alerts` adds one ledger entry per `honor_alert_key` none of whose
`honor_alert_aliases` is in the ledger (skipping muted/dismissed); legacy longlist entries (stage-less key) are
renamed to the `|longlist` key first. So nominee → winner and longlist → shortlist each alert once, and filling in
a year later does not re-alert. Ledger at `data/honor_alerts.json` (sorted by alerted, key, descending) and `api/honor-alerts.json`.
`recent_honor_alerts` = alerted in the last `HONOR_ALERT_WINDOW_DAYS` (7) → digest `honor_alerts`,
`email_honor_alerts`, per-book `honor_alert`, and RSS items (first 20, guid `honor:<key>`). Separately
`triggers_email` fires on `hasFreshHonor` (detected, else announced, within 7 days). The app's Award Watch shows
`unseenHonorAlerts(collectHonorAlerts(releaseBooks), seen)` (releaseBooks = allScoredBooks without backlist books, B7) with `seen` from
`localStorage["perihelion_honor_seen_v1"]`; the drawer gets `seenAlertKeys(...)`.

**Award season.** `awardSeason` / `award_season`: for each catalog award, every longlist/shortlist/winner month
whose calendar month overlaps `[today, today + 7·max(0, trunc(weeks))]` (month granularity, current month
included, wraps the year). Events sorted by month then kind (longlist, shortlist, winner); awards by first month,
then catalog order. Only the date part of `todayIso` is read. `scan_brief.award_watch` uses `AWARD_SEASON_WEEKS = 6`
and lists tracked non-winning nominees from this or last year. Calendars are approximate general knowledge, never
used for scoring.

## Invariants
- **TS/Python catalog parity**: both read the same JSON. `EXPECTED_BOOSTS` (key → boost) is duplicated in
  `web/lib/honors.test.ts` and `scripts/tests/test_award_catalog.py`; change both together. Every `boost` must be a
  key of `data/taste.json` `award_boosts`.
- `honorKey` ≡ `honor_key`, `honorAlertKey` ≡ `honor_alert_key`, `honorAlertAliases` ≡ `honor_alert_aliases`
  (golden table `ALERT_KEY_GOLDEN` in `honors.test.ts` and `test_honor_alerts.py`), `honorStageLabel` ≡ `stage_label`, `honorTitle` ≡ `honor_title`, `awardSeason` ≡
  `award_season` (same golden table `SEASON_GOLDEN` in both tests). `match_award`/`merge_honor`/`same_honor` are Python-only.
- Alert keys of wins and non-longlist nominations equal `honorKey`: don't change that, or every stored seen-list
  and ledger entry re-alerts. A new stage below shortlist would need its own key suffix and alias.
- Honor features are identical in `features.ts` and `model.py` (preference-model's golden fixture enforces it).
- Pattern order matters: `international-booker` precedes `booker`; earlier, more specific patterns win.
- Keys are stable ids stored in user data; renaming a key orphans existing honors and alert keys.
- No clock reads in pure functions; scripts take `--today`.

## Tests
- `cd web && npx vitest run lib/honors.test.ts` (16 tests: catalog/boosts, calendar sanity, `awardInfo` fallback,
  `awardSeason` golden + wrap + purity, legacy `honorScore`, `honorKey`, `collectHonorAlerts`, honor features,
  alert-key golden, longlist → shortlist unread, legacy/year-less aliases, muted/dismissed skipped).
- `python3 -m pytest scripts/tests/test_award_catalog.py scripts/tests/test_fetch_awards.py scripts/tests/test_honor_alerts.py -q`
  (34 tests: catalog, `match_award`, season golden, fixture/dry-run/CSV modes, ledger idempotence, re-alert on win
  and on longlist → shortlist, legacy-ledger migration, year fill without re-alert, year-less merge and dedupe,
  `--add` defaults/validation/"same", 429 backoff + continue, circuit breaker). Brief side: `scripts/tests/test_scan_brief.py::test_award_season_window_and_nominees`.
- Checks: `cd web && npx next typegen && npx tsc --noEmit && npx eslint lib/honors.ts lib/honors.test.ts`.
- Never call Wikidata in tests; use `--fixture` (`{book_id: [SPARQL bindings]}`) and `--books`/`--today` on a tmp file.

## Pitfalls
- Renaming a boost in the catalog without renaming it in `taste.award_boosts` silently drops the honor to the
  fallback 5; the `EXPECTED_BOOSTS` tests exist to catch this.
- Several awards share a boost (`booker` and `international-booker` → "Booker"); `award_boosts` is keyed by boost, not award key.
- `pedigree` reads `book.awards`, not `authors.json`; `wordMatch` needs the boost name as whole words in the
  label (boost "Hugo" matches "Hugo Award winner"; boost "Arthur C. Clarke" does not match a label "Clarke Award").
- A legacy ledger/seen entry for a longlist that was *already* upgraded before H9 shares the shortlist's key, so
  that one upgrade is not re-alerted (unavoidable; no nominations on main). Renamed legacy longlist ledger keys
  change their RSS guid once.
- `same_honor` assumes one eligibility year per book, award and category; a genuinely second-year nomination of the
  same book with a missing year would merge into the newest dated record.
- Honors already duplicated in `books.json` (year-less + dated) are not cleaned up retroactively; new merges stop it.
- The first `build_feeds.py` run with a new or deleted ledger alerts every existing honor at once.
- Wikidata author lookup is an exact English label: pen names/aliases miss.
- Calendar months are approximate; never derive scoring or deadlines from them.

## Thin-data limits
- With 1 honored book, 0 ratings and 18 pedigree books, the honor/pedigree weights are their priors; no method
  for learning per-award weights (hierarchical per-award features, counting multiple honors) can be validated
  until there are dozens of rated honored books. `max()` over honors discards multiple honors on purpose (less
  variance with no data). Awards measure consensus quality, not fit to this reader.
- Wikidata lags announcements by days to weeks; the cloud sandbox cannot reach Wikidata (run on David's machine).

## Open items (BACKEND_PLAN.md)
- **C4** todo: shortlist/winner page parsers for Hugo, Nebula, Clarke, BSFA, Locus, Kitschies, PKD in award season, emitting `--from-csv` rows with source URLs; fixture-tested.
- **C10** todo (+ weekly-enrichment): ballot nominees not yet tracked into `award_catalog.json`/a ballots file and the PPR graph in `candidates.py`, so candidates reach untracked books.
- **E1** done for this skill (this rewrite).
- **G1** todo (feedback-signals/scanner-feeds): stars ± sd display; alerts and digest text here are unaffected.
- **I9** todo (scanner-feeds): `api/honor-alerts.json` `generated_at` from the clock; `fetch_awards.py` `updated_at` likewise.
- **H9** done (pending merge): year-less dedupe, stage-aware alert keys (TS + Python), `--add` validation, muted/dismissed
  filter in `collectHonorAlerts`, 429 backoff, stale comments.
- Untracked follow-up: remove `honorScore` with `legacyScoreBook`.
