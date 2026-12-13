---
name: reading-stats
description: Use when changing Perihelion's reading pace, time-to-finish, to-read queue, year recap, reading-hours estimate, or DNF page accounting.
---
# Reading stats

Pure, clock-free statistics over `BookRecord[]`: pages per week (a Gamma–Poisson
posterior), days to finish a book (with an 80% predictive interval), the
to-read queue, and the year recap (with a rating SE and t-interval). Not part
of the preference model; it reads no taste and writes no events.
Read `perihelion-backend/SKILL.md` and `.claude/BACKEND_PLAN.md` first.

## Files (owned)
- `web/lib/reading-stats.ts`: everything below except reading hours.
- `web/lib/reading-time.ts`: `TYPICAL_WPM = 260`, `WORDS_PER_PAGE = 275`,
  `TYPICAL_MIN_PER_PAGE = 275/260 ≈ 1.058` (≈ 57 pages/h; Brysbaert 2019, J. Mem. Lang. 109:104047),
  `readingHours(pages)`, `formatHours(h)` (< 1 h → "N min", < 10 h → 1 dp, else whole hours).
  `TYPICAL_MIN_PER_PAGE` also sets the pace prior and the sitting size.
- Tests: `web/lib/reading-stats.test.ts` (35 tests). No test file for `reading-time.ts`.

## Callers (not owned; don't edit)
- `web/components/reading-log.tsx`: `toReadQueue(books, b => b.match_score)`, `estimateFinish` per queue row
  and per in-progress book (shows `date`, `days`, "(typical)" for `basis: "median-duration"`),
  `weeklyPages(books, today, 12)`, `pagesPerWeek(books, today, 8)` (0 → "—"), `finishDurations`,
  `yearRecap`, `recapYears`, `median` (PaceView "Days / book" = `ceil(median(finishDurations))`, the same rounding as the "(typical)" ETA).
- `web/components/book-radar-workspace.tsx`: `rankQueue(books, orderedIds)` on reorder; `estimateFinish(selectedBook, …)` for the dossier.
- `web/components/book-dossier.tsx`: `FinishEstimate` type; hides it for `read`/`dnf` (`showFinish`, ~l.605); `readingHours`/`formatHours`.
- Computed but **not shown anywhere**: `pacePosterior`, `interval80`, `concurrent`, `share`, `ratingSE`, `ratingCI95`.

## Function map (`reading-stats.ts`)
| function | what |
| --- | --- |
| `dayOf(iso)` (private) | `YYYY-MM-DD` prefix → UTC day index; rejects bad month/day and rollovers (2026-02-31). Ignores anything after the date (a timestamp's time zone is not applied). |
| `median(xs)` (exported) | mean of the two middles for even n; null when empty |
| `durationImputer(books)` (private) | days a span of N pages with a missing endpoint took (see Spans) |
| `pageSpans(books, today)` | one `{bookId, startDay, endDay, pages}` per book, inclusive days, pages spread evenly |
| `weeklyPages(books, today, weeks=12)` | 7-day buckets oldest first, last ends today, rounded pages |
| `pacePosterior(books, today, opts)` | weekly-rate posterior `{mean, shape, rate, lo80, hi80, exposureDays, observedPages}` |
| `pagesPerWeek(books, today, windowWeeks=8)` | posterior mean, 1 dp; half-life `windowWeeks × 3.5` d; **0 when no span** |
| `finishDurations(books)` | `read` books with both dates: `max(1, read − start + 1)` days |
| `estimateFinish(book, books, today, windowWeeks=8)` | `FinishEstimate` or null |
| `toReadQueue(books, score)` / `rankQueue(books, ids)` | queue order / rewrite `queue_rank` 0…n−1 (want books only) |
| `tagMix(tags)` / `yearRecap(books, year)` / `recapYears(books)` | recap |
| `gammaQuantile`, `betaQuantile`, `studentTQuantile` (exported) | bisection (200 iters) on NR3e `gammaP` / `betaI` (Press et al. 2007 §6.1–6.4) |

## Spans (`pageSpans`)
- `read`: needs `read_date` and `pages > 0`; else skipped (still counts in `finishDurations` if dated).
- `dnf`: pages = `min(current_page, pages)`; skipped if 0 pages. With `dnf_date`: closed span ending there (start
  imputed backwards if missing). Without `dnf_date` but with `started_date` (H6): spread **forward** from the start
  over D(pages) days, end capped at today (`max(start, min(today, start + D − 1))`); a future start stays a future
  span (ignored by the pace). Neither date → skipped.
- `reading`: `min(current_page, pages)` from `started_date` (clamped ≤ today) to today; skipped without start or pages.
- No start date (read/dnf): start imputed as end − D(pages) + 1. Start after end → single-day span at end.
- D(pages) (`durationImputer`, H6, length-aware), `max(1, round(·))`:
  1. pages ÷ median per-book calendar pace (pages / (read − start + 1)) over `read` books with both dates and
     `pages > 0`. Median, not pooled Σpages/Σdays, so one stalled book can't drag it (Huber & Ronchetti 2009 §1.4).
     Equals "median duration × pages / median pages" for a constant-pace reader without a second median.
  2. else median `finishDurations` (dated books without page counts; length-blind);
  3. else `pages / prior pages-per-day` (≈ 28.4/day).
  D only places pages on days: the pace total is unchanged, only weekly shape and recency weights move.

## Pace model (`paceState`, `toPosterior`)
Event = one sitting of `SITTING_MINUTES = 30` min = φ = `PAGES_PER_SITTING` ≈ 28.36 pages (quasi-Poisson
overdispersion: count sittings, not pages; McCullagh & Nelder 1989 §4.5). Daily sitting rate μ ~ Gamma(α, β)
(conjugate, Gelman et al. BDA3 §2.6):
- α = α₀ + Σ_d w_d·pages_d/φ, β = β₀ + Σ_d w_d, over days d from the earliest live span start (or the
  horizon) to today; w_d = 2^(−age/halfLife) (discounted likelihood; Brown 1956, West & Harrison 1997 §6.3).
  Zero-page days in that range are exposure; days before the first span are not.
- Prior: β₀ = `PRIOR_DAYS = 14`, α₀ = 14 × (30 min/day ÷ 1.058)/φ = **14 sittings**. Prior weekly pace
  Gamma(14, 14/(7φ)): mean 198.5 pages/week, 80% 134–269.
- Weekly rate λ = 7φμ ⇒ Gamma(α, β/(7φ)); `lo80/hi80` = its 10th/90th percentiles (uncertainty of the
  *rate*, not a predictive interval for one week's pages).
- Horizon: weights < `MIN_WEIGHT = 1e-4` dropped ⇒ `ceil(28·log2 1e4) = 373` days back.
- Spans starting after today are ignored; pages of a span dated past today are truncated at today.

| constant | value | why |
| --- | --- | --- |
| `PRIOR_MINUTES_PER_DAY` | 30 | ATUS reading ≈ 15–20 min/day population-wide, > 1 h on reading days; a release-radar user sits between |
| `PRIOR_DAYS` | 14 | prior = 2 weeks of history; at steady state the effective history is 1/(1−2^(−1/28)) ≈ 41 days, so prior ≈ 25% |
| `PACE_HALF_LIFE_DAYS` | 28 | memory ≈ 41 d ≈ old 8-week window, but smooth; = `windowWeeks × 3.5` at 8 |
| `SITTING_MINUTES` | 30 | dispersion unit; a day is 0 or ~40 pages, rarely 28 |
| `TYPICAL_WPM`, `WORDS_PER_PAGE` | 260, 275 | Brysbaert 2019; trade paperback page |

## Time to finish (`estimateFinish`)
- Pace basis when `book.pages > 0` **and** any live span exists. Remaining = `max(0, pages − current_page)`;
  other books in progress with no page count have remaining ∞ (never finish, keep their share).
- Shares (`readingShares`): decay-weighted recent pages per book + φ pseudo-pages each (Laplace/Dirichlet
  smoothing to equal split; no zero share). Book not `reading` (want, untracked, also read/dnf if called):
  joins with share 1/n, the others' smoothed shares scaled by (n−1)/n.
- `sharedWork`: processor sharing (Kleinrock 1976, vol. 2 §4.4) at 1 page/day; finished books' share is
  renormalised over the rest. Returns total pages read before the target finishes.
- `days = ceil(work / (αφ/β))` (posterior mean pages/day). Interval: k = work/φ sittings, waiting time T with
  T | μ ~ Gamma(k, μ), μ ~ Gamma(α, β) ⇒ T/(T+β) ~ Beta(k, α) (beta-prime predictive). `loDays =
  min(days, floor T₀.₁)`, `hiDays = max(days, ceil T₀.₉)`. k is fractional (continuous approximation).
  Only the total rate is uncertain; shares are treated as fixed.
- Fallback when pace basis is unavailable (no spans, **or the book has no page count**): `basis:
  "median-duration"`, days = ceil(median duration) minus days since `started_date` for a `reading` book
  (floored at 0); no interval, no sharing (but `concurrent` set). No durations either → null.

## Queue and recap
- `toReadQueue`: `reading_status === "want"`, `queue_rank` ascending (missing = ∞), ties by `score` desc; stable.
- `rankQueue`: listed ids get 0…n−1 (duplicates ignored); unlisted `want` books follow in their current
  `toReadQueue` order (n, n+1, …), so no two want books share a rank; non-`want` books lose `queue_rank` (a stale
  rank would put a book moved back to `want` at its old slot). Never mutates input.
- `yearRecap`: `read` books whose `read_date` parses with `dayOf` (via `yearMonthOf`) to that UTC year, sorted
  by day; impossible dates (2025-02-31) are excluded, as in the pace. `recapYears` uses the same parser. `pages`/`pagedBooks`/`longest` over books with pages; DNF pages are not in the recap.
  `rated` = `rating > 0` (null/undefined excluded). `topRated`/`longest` ties → earliest read.
  `awardWinners` = any honor `result: "won"`; `awardNominees` = has honors, none won. `perMonth` by read month.
- `tagMix`: own tags weighted `OWN_DECAY^i` (0.8, from `model/features.ts`) by list position, duplicates keep
  their first position, normalised to 1. `genres` = summed mixes, rounded 1 dp, zeros dropped, sorted count desc then tag.
- `ratingStats`: mean (2 dp); n ≥ 2: SE = s/√n (sample sd, n−1; 3 dp), 95% CI = mean ± t₀.₉₇₅,ₙ₋₁·SE clamped
  to [`STARS_MIN`, `STARS_MAX`] = [0.5, 5] from `scoring.ts` (H5; the half-star scale of `normalizeRating`) (2 dp). t, not bootstrap: the percentile bootstrap under-covers below n ≈ 20 (Efron &
  Tibshirani 1993 §13). n < 2 → SE and CI null.
- `recapYears`: years > 1900 with a `read` book, newest first.

## Invariants
- Pure functions of `(books, todayIso)`; never read the clock; invalid `todayIso` → empty / 0 / null.
- Day math is UTC-index based: results identical under any `TZ` (tested with America/New_York).
- `loDays ≤ days ≤ hiDays`; `lo80 < mean < hi80`; shares sum to 1; `days = 0` when nothing remains.
- Nullable user fields (A3): `rating` and `dnf_date` may be `null`; code uses `rating ?? 0` and
  `dnf_date ?? undefined`, so null = absent. `started_date`, `read_date`, `current_page`, `pages`,
  `queue_rank` are optional, not nullable, in `types.ts` today; if they become nullable, `dayOf(iso?: string)`
  needs `?? undefined` at each call (as for `dnf_date`) and the `?? Infinity` / `?? 0` sites must be rechecked.
- Export signatures are stable; the UI depends on `FinishEstimate.{days,date,basis}` and `YearRecap` fields.

## Tests
- From the repo root: `cd web && npx vitest run lib/reading-stats.test.ts` (35 pass; also with `TZ=America/New_York`; the DST block sets it itself).
- Checks: `cd web && npx next typegen && npx tsc --noEmit && npx eslint lib/reading-stats.ts lib/reading-time.ts lib/reading-stats.test.ts`.
- Covers: known quantiles; prior with no history (`pagesPerWeek` 0); one-week history not ÷ 8 weeks;
  convergence; recency; narrowing; DNF with/without start; imputed start; finish fields + interval; 0 left;
  sharing, favoured share, processor sharing, not-started share; median fallback; DST and impossible dates;
  recap tag mix, SE/CI, 0.5★ clamp, dayOf-parsed recap dates, n < 2, old fields; DNF without `dnf_date` spread
  forward / capped / skipped; length-aware imputation, median-pace robustness, duration fallback; `weeklyPages`,
  queue/rank back-compat, no stale/duplicate ranks; `median`; determinism.
- Fixtures use `TODAY = "2026-06-30"` and `steadyHistory(count, pages, days)`; `PRIOR_WEEKLY = 7φ`.

## Pitfalls
- Don't read `new Date()`; pass `today`. Don't parse dates with `new Date(iso)` (local-time/DST shifts); use `dayOf`.
- `pagesPerWeek` returns 0, not the prior, with no history; `pacePosterior` returns the prior. Keep both behaviours.
- Changing `TYPICAL_MIN_PER_PAGE` moves the pace prior, φ, the imputed durations and reading hours at once.
- `estimateFinish` does not check status; callers must hide it for read/dnf (the dossier does).
- A DNF without `dnf_date` is placed from its start forward over D days; if the reader really stopped much
  later (slowly, with gaps) its pages sit too early. Nothing better is identifiable without progress events (C1).
- Imputation's median pace comes only from `read` books with both dates and pages; DNF/reading books don't feed it.
- Exposure counts every day since the first span: reading untracked books looks like not reading.
- Identical ratings give a zero-width CI (s = 0).
- `tagMix` skips empty tags but they still consume a decay position.
- `reading-stats.ts` imports `STARS_MIN/MAX` from `scoring.ts`; `scoring.ts` must never import `reading-stats.ts` (cycle).

## Thin data (be honest)
On main: ~28 books and no ratings; real reading logs live in the browser. With < ~2 weeks of spans the pace
is mostly the prior (by design); with < ~5 finished books the median-duration fallback and imputed starts
rest on 1–4 numbers. A year's recap holds a handful of ratings: the t-interval is wide (t₀.₉₇₅ = 12.7 at
n = 2) and usually clamped; a genre mix over < 10 books is description, not inference. In-progress books
have no page log, so "recent share" is their average rate since start. The finish interval ignores books
the reader may start meanwhile and day-of-week/seasonal patterns; finer models (negative-binomial per day,
hierarchical per-book pace) would not be identifiable on this data.

## Open items
- E1: this SKILL.md rewrite (reading-stats row in BACKEND_PLAN E1) — done in this doc pass, pending commit.
- A3: nullable `rating`/`dnf_date` — done (PR #19); handled here as absent.
- A1: Log-a-book keeps ratings only for `read` — done (PR #19); recap relies on it (no phantom 4.5★).
- C1: event log as source of truth — todo; would let spans use logged progress events instead of one span per book.
- H5 (0.5★ CI clamp) and H6 (DNF without `dnf_date` spread forward; length-aware imputed duration) — done (pending merge).
  Same pass: recap/pace share `dayOf`; `rankQueue` clears stale ranks; PaceView uses the lib `median`.
- No plan id yet (propose adding): show `interval80`/`ratingCI95` (UI, integrator); tests for `reading-time.ts`.
