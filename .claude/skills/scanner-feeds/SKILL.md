---
name: scanner-feeds
description: Use when changing Perihelion's weekly scan pipeline, build_feeds.py, the digest JSON, iCal or RSS feeds, Markdown views, or email reply commands.
---
# Scanner and feeds

## Where
- External weekly LLM scanner ('Antigravity', Tuesdays) edits `data/books.json` / `authors.json`, then runs scripts.
- `scripts/build_feeds.py` — score_book (mirror of TS), track_release_dates, update_honor_alerts, apply_feedback_command (`--apply-feedback 'promote X'`), generate_ics, generate_rss, sync_markdown, writes `api/{upcoming,digest-latest,honor-alerts,taste,authors}.json`, `releases.ics`, `feed.xml`, `authors.md`, `seen_books.md`, `data/runs.json`.
- Email reply commands: promote / watch / add / mute <Author>.

## How it works now
- Books sorted by soonest release then score; digest `top_upcoming` = top 10 by score; `triggers_email` = core or score ≥ 85, or a fresh honor.
- Release-date ledger appends old dates to `release_history`.

## Known bugs
- B5: feedback commands nudge all author tags, +0.03 watch, no `deltas` (TS: top 3, +0.02, deltas).
- B7: `add` invents tags space-opera/hard-sf.
- Threshold on an uncalibrated score.

## Planned direction
- Phase 1: write only catalog files; feedback commands append events to `data/user/events.jsonl`.
- Phase 2: score = μᵀx from the saved posterior; email threshold on P(≥4★); core alert rule kept.
- Phase 4: candidate generation (award-ballot PPR, author expansion, publisher sweep), embeddings + PCA, dedupe by ISBN.
- Digest adds the week's wildcard and the highest-information calibration card.

## Test
`python scripts/build_feeds.py` on fixtures; pytest + golden scoring vectors shared with TS.
