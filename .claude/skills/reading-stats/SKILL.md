---
name: reading-stats
description: Use when changing Perihelion's reading pace, time-to-finish, to-read queue, year recap, reading-hours estimate, or DNF page accounting.
---
# Reading stats

## Where
- `web/lib/reading-stats.ts` — `pageSpans`, `weeklyPages`, `pagesPerWeek`, `finishDurations`, `estimateFinish`, `toReadQueue`, `rankQueue`, `yearRecap`, `recapYears`. Reuse these; don't duplicate.
- `web/lib/reading-time.ts` — 260 wpm (Brysbaert 2019) × 275 words/page.
- UI: `web/components/reading-log.tsx`.

## How it works now
- A finished book's pages are spread evenly over start→finish days (on finish day if no start). DNF counts pages read up to dnf_date; in-progress counts current_page up to today.
- Pace = pages in trailing 8 weeks ÷ 8.
- Finish = remaining ÷ (pace/7) days; fallback median start→finish duration.
- Queue = want-to-read by queue_rank, then score. Recap counts by tags[0].

## Limits
- Divides by 8 weeks even with 1 week of history → underestimates new readers.
- Concurrent books share reading time, but each estimate uses full pace.
- Point estimates only; recap by first tag only; mean rating without error.

## Planned direction (Phase 5)
- Pages/day as Gamma–Poisson with a prior from 260 wpm; exponentially weighted recency; shrink to prior when history is short.
- Finish estimate divides pace by books in progress; 80% interval from the pace posterior.
- Recap counts fractional tag mix; rating mean ± standard error.

## Test
Pure functions: fixture BookRecords with dates; check DST-safe day indexing.
