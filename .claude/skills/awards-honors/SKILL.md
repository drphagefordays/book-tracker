---
name: awards-honors
description: Use when changing Perihelion's award catalog, how honors or author pedigree affect scores, honor detection (Wikidata, manual --add, CSV import), award-season timing, or award alerts.
---
# Awards and honors

## Where
- **Catalog: `data/award_catalog.json`** is the only source of truth for every award: key, label, short, boost, Wikidata label `patterns`, `default_stage`, `categories` (informational), and an **approximate** `calendar` (longlist/shortlist months, winner month, note). Edit the JSON and nothing else.
  - TS: `web/lib/honors.ts` imports it → `AWARD_CATALOG_ENTRIES` (full rows), `AWARD_CATALOG` (key/label/short/boost), `awardInfo`.
  - Python: `scripts/award_catalog.py` loads it → `AWARDS`, `BY_KEY`, `DEFAULT_STAGE`, `match_award`, `merge_honor`, `honor_key`.
- `scripts/fetch_awards.py`: Wikidata P166 (won) / P1411 (nominated), `--fixture`, `--add`, `--from-csv`; `--books`/`--today` override the file and the `detected` date.
- `scripts/build_feeds.py` (scanner-feeds owns it): legacy `honor_score`, `update_honor_alerts` → ledger `data/honor_alerts.json`, `api/honor-alerts.json`, digest `email_honor_alerts`, RSS.
- App: `collectHonorAlerts`, Award Watch bell, seen keys in `perihelion_honor_seen_v1`.

## How it works now
- **Scoring is the preference model's job.** `lib/model/features.ts`: `honor:won`, `honor:nominated` (strongest own honor, boost/12, longlist ×0.5), `pedigree` (author's `awards` strings, whole-word `wordMatch` against `taste.award_boosts`, boost/12). The boost names come from the catalog via `awardBoostOf = (k) => awardInfo(k).boost`; weights are learned.
- `honorScore` (TS) / `honor_score` (Py) are **legacy** (old match score only), marked `@deprecated`: win 1.5×, finalist/shortlist 1×, longlist 0.5×, unknown boost 5.
- `awardSeason(todayIso, weeks)` / `award_season(today_iso, weeks)`: awards with a list or winner announcement expected within the window (month-level: a month counts if any day of it is in `[today, today+7·weeks]`, current month included). Returns `[{key, label, short, events: [{kind: longlist|shortlist|winner, month: "YYYY-MM"}]}]`, earliest first then catalog order. Pure; for the weekly scan brief. Calendar months are from general knowledge, not official schedules.
- Wikidata title match uses the covers' shared normalisation (`fetch_covers.words`: NFKD, accents, `&`→and, articles dropped), but stays exact (or equal main title before `:`, ≥4 chars), stricter than covers' Jaccard.
- CSV import (`book_id,award,result,stage,year,category,source,announced`): award may be key, label or short; stage defaults from `default_stage` for nominations; wins must have no stage; year 4-digit; announced `YYYY-MM-DD`; source http(s). Any invalid row → exit 2, nothing written.
- `merge_honor`: same slot (award, category case-insensitive, year) upgrades nominee→winner or to a later stage, never downgrades a win; new entries get `detected`.
- Alert key = book|award|category|year|result, so nominee → winner alerts again; ledger is idempotent.

## Invariants
- Keys and boost names are fixed by `EXPECTED_BOOSTS` in both tests; every boost must exist in `taste.award_boosts`.
- Pattern order matters: "International Booker Prize" before "Booker Prize".
- No clock reads in pure functions; scripts take `--today`.
- `web/next.config.ts` must let Turbopack compile `../data/award_catalog.json` (`turbopack.root` = repo root).

## Limits
- Strongest-honor max() in the features discards multiple honors; boosts are hand-set priors.
- Awards measure quality/consensus, not fit to this reader; data is thin (a handful of honored books).
- Wikidata lags announcements by days to weeks; cloud sandbox can't reach Wikidata.
- The calendar is approximate (Hugo/Clarke/Campbell/Otherwise/Kitschies dates drift).

## Planned direction
- Shortlist page parsers for the main awards in award season, recorded via `--from-csv` with source URLs.
- Ballots feed the discovery award graph.

## Test
`cd web && npx vitest run lib/honors.test.ts`; `python3 -m pytest scripts/tests -q` (`test_award_catalog.py`, `test_fetch_awards.py` fixture + CSV modes, `test_honor_alerts.py` ledger re-alert/idempotence). Both sides share `EXPECTED_BOOSTS` and the `awardSeason` golden.
