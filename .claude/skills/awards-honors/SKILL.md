---
name: awards-honors
description: Use when changing Perihelion's award catalog, how honors or author pedigree affect scores, honor detection (Wikidata, manual --add), or award alerts.
---
# Awards and honors

## Where
- Catalog: `scripts/award_catalog.py` ⇄ `web/lib/honors.ts` `AWARD_CATALOG` (keep keys in sync).
- `scripts/fetch_awards.py` — Wikidata P166 (won) / P1411 (nominated), or `--add` by hand.
- `scripts/build_feeds.py` `honor_score`, `update_honor_alerts` → ledger `data/honor_alerts.json`, `api/honor-alerts.json`, digest `email_honor_alerts`, RSS items.
- App: `collectHonorAlerts`, Award Watch bell, seen keys in `perihelion_honor_seen_v1`.

## How it works now
- `awards` = author pedigree strings, scored by substring match against `taste.award_boosts`.
- `honors` = the book's own: win 1.5× boost, finalist/shortlist 1×, longlist 0.5×; awardScore = max(pedigree, honors).
- Alert key = book|award|category|year|result, so nominee → winner alerts again.

## Limits
- Hand-set boosts; max() discards evidence; substring matching.
- Awards measure quality/consensus, not fit to this reader.
- Wikidata lags announcements by days to weeks; cloud sandbox can't reach Wikidata.
- Catalog duplicated in two languages.

## Planned direction (Phase 5)
- Honors become preference-model features with learned weights; today's boosts become the prior mean.
- One JSON catalog read by both TS and Python.
- Shortlist page parsers for the main awards in announcement season, recorded with `--add` + source URL.
- Ballots feed the discovery award graph.

## Test
`fetch_awards.py --fixture f.json`; alert ledger idempotent across runs.
