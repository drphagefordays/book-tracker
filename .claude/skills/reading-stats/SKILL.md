---
name: reading-stats
description: Use when changing Perihelion's reading pace, time-to-finish, to-read queue, year recap, reading-hours estimate, or DNF page accounting.
---
# Reading stats

## Where
- `web/lib/reading-stats.ts` — `pageSpans`, `weeklyPages`, `pacePosterior`, `pagesPerWeek`, `finishDurations`, `estimateFinish`, `toReadQueue`, `rankQueue`, `tagMix`, `yearRecap`, `recapYears`; math helpers `gammaQuantile`, `betaQuantile`, `studentTQuantile`. Reuse these; don't duplicate.
- `web/lib/reading-time.ts` — 260 wpm (Brysbaert 2019) × 275 words/page; also sets the pace prior.
- Tests: `web/lib/reading-stats.test.ts`. UI: `web/components/reading-log.tsx`, `book-dossier.tsx`.

## How it works now
- **Spans.** Finished book: pages spread start→finish. DNF: current_page up to dnf_date (counts toward pace). In progress: current_page start→today. Missing start date → imputed (median duration, else pages at prior pace), no one-day spikes.
- **Days.** ISO dates parsed numerically to UTC day indices (`dayOf`): TZ/DST-independent; impossible dates rejected.
- **Pace = Gamma–Poisson posterior.** Event = one 30-min sitting (φ ≈ 28.4 pages; quasi-Poisson overdispersion). Prior: 30 min/day (ATUS-informed) ≈ 199 pages/week, strength 14 days. Exposure = days from first tracked span to today, weighted 2^(−age/28d). `pacePosterior` → weekly {mean, shape, rate, lo80, hi80, exposureDays, observedPages}. `pagesPerWeek` = rounded posterior mean, half-life = windowWeeks × 3.5; returns 0 when no page history (UI shows "—").
- **Finish.** Books in progress share pace by decay-weighted recent pages + one sitting of smoothing (equal when no data); a not-started book joins with share 1/n. Processor sharing: finished books pass their share on. `days = ceil(work / mean pages/day)`; `interval80` = Gamma–Poisson posterior predictive waiting time (T/(T+β) ~ Beta(work/φ, α)). Also `concurrent`, `share`. No page history → median start→finish duration (`basis: "median-duration"`, no interval).
- **Recap.** Genres = sum of per-book `tagMix` (own tags 0.8^i, normalised to 1), rounded to 1 dp. `ratingSE` = s/√n, `ratingCI95` = t-interval clamped to 1–5 (null for n < 2; t over bootstrap because n is small).

## Invariants
- Pure functions of (books, todayIso); never read the clock. Old export signatures unchanged.
- loDays ≤ days ≤ hiDays; lo80 < mean < hi80.

## Limits
- In-progress books have no page log, so "recent share" is their average rate since start.
- Reading untracked books looks like not reading (exposure counts every day since the first span).
- The finish interval ignores that the reader may start further books meanwhile.
- Identical ratings give a zero-width CI.

## Test
`cd web && npx vitest run lib/reading-stats.test.ts` — short histories, recency, DNF, concurrency/processor sharing, interval sanity, DST (TZ=America/New_York), recap mix and CI, back-compat.
