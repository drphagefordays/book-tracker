/*
 * Reading pace, time to finish, to-read queue and yearly recap.
 *
 * Pure functions over BookRecord so other features (time-to-finish estimates,
 * DNF tracking, the dossier) can reuse them without touching the UI.
 *
 * Page spans. A finished book with a page count contributes its pages spread
 * evenly over the days from start to finish; a DNF book contributes the pages
 * it reached (current_page) up to dnf_date; a book in progress contributes
 * current_page spread from its start to today. Spreading matters: a 600-page
 * book read over five weeks should raise each of those weeks a little, not
 * one week a lot. When a finished or DNF book has no start date its start is
 * imputed (instead of a one-day spike) as end − D + 1, where D is the days the
 * reader would take for *those pages* (see imputedDays: pages ÷ the reader's
 * median per-book pace, else the median duration, else the prior pace). A DNF
 * with a start but no dnf_date is spread forward the same way, from the start
 * over D days (capped at today), not dumped on its start day.
 *
 * Pace model (Gamma–Poisson). Pages per day are overdispersed: reading comes
 * in sittings, so a day is 0 or 40 pages, rarely 28. We therefore count
 * sittings, not pages, as the Poisson events (the quasi-Poisson correction
 * for overdispersion, McCullagh & Nelder 1989, Generalized Linear Models
 * §4.5): one event = SITTING_MINUTES of reading at the typical speed. The
 * daily sitting rate μ gets a conjugate Gamma(α₀, β₀) prior with exposure in
 * days (Gelman et al. 2013, Bayesian Data Analysis 3e §2.6):
 *   α = α₀ + Σ_d w_d · pages_d / φ,   β = β₀ + Σ_d w_d,
 * over the days d from the first tracked reading to today, with recency
 * weights w_d = 2^(−age/halfLife) (exponentially weighted / discounted
 * likelihood, Brown 1956 exponential smoothing; West & Harrison 1997 §6.3
 * discount factors). Days with no pages are real exposure; days before the
 * first tracked book are not, which fixes the old "÷ 8 weeks even with one
 * week of history" underestimate: short histories shrink to the prior.
 *
 * Time to finish uses the same posterior. With several books in progress the
 * pace is shared (processor sharing): each book gets a share of the pages,
 * and when a book is done its share passes to the rest. The 80% interval is
 * the Gamma–Poisson posterior predictive of the waiting time (Beta-prime), so
 * it covers both "how fast is this reader" and day-to-day luck.
 */
import type { BookRecord } from "./types"
import { OWN_DECAY } from "./model/features"
import { TYPICAL_MIN_PER_PAGE } from "./reading-time"
import { STARS_MAX, STARS_MIN } from "./scoring"

const DAY_MS = 86_400_000

/* --------------------------------------------------------------- Constants */

/**
 * Prior minutes read per day. The BLS American Time Use Survey puts "reading
 * for personal interest" at ~15–20 min/day averaged over all US adults, and
 * over an hour on days when people read at all. Someone who keeps a release
 * radar and logs books reads more than the population average but not every
 * day for an hour: 30 min/day sits between the two. At 260 wpm (Brysbaert
 * 2019) and 275 words/page that is ≈ 28 pages/day ≈ 199 pages/week, about a
 * 400-page novel a fortnight. Only the first ~2 weeks of history lean on it.
 */
export const PRIOR_MINUTES_PER_DAY = 30
/**
 * Prior strength in days of exposure: the prior counts as much as two weeks
 * of the reader's own history. Less and one binge week dominates a new
 * reader's pace; more and an actual slow or fast reader waits over a month
 * to see their own number. At steady state (effective history ≈ halfLife /
 * ln 2 ≈ 40 days) the prior is ~25% of the evidence.
 */
export const PRIOR_DAYS = 14
/**
 * Recency half-life in days. Reading pace drifts with seasons, work and the
 * book at hand, so old weeks should fade. 28 days gives an effective memory of
 * halfLife/ln 2 ≈ 40 days, the information of the old 8-week window but
 * smooth instead of a cliff. pagesPerWeek's `windowWeeks` maps to
 * halfLife = windowWeeks × 3.5 days, so the default 8 → 28.
 */
export const PACE_HALF_LIFE_DAYS = 28
/** Minutes in one reading sitting, the Poisson event (see the header). */
export const SITTING_MINUTES = 30
/** Pages in one sitting at the typical speed (φ, the dispersion unit). */
export const PAGES_PER_SITTING = SITTING_MINUTES / TYPICAL_MIN_PER_PAGE

/** Weights below this are ignored (≈ 13 half-lives back). */
const MIN_WEIGHT = 1e-4

/* ----------------------------------------------------------- Day arithmetic */

/**
 * Whole days since 1970-01-01 for an ISO date, read as a calendar date and
 * computed in UTC, so DST transitions and the host time zone never shift it.
 */
function dayOf(iso?: string): number | null {
  if (!iso || iso.length < 10) return null
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso)
  if (!m) return null
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null
  const t = Date.UTC(y, mo - 1, d)
  // Reject dates like 2026-02-31 that Date.UTC silently rolls over.
  if (new Date(t).getUTCDate() !== d) return null
  return Math.round(t / DAY_MS)
}

function isoFromDayIndex(i: number): string {
  return new Date(i * DAY_MS).toISOString().slice(0, 10)
}

/* ------------------------------------------------------- Special functions */
// Numerical Recipes 3e (Press et al. 2007) §6.1–6.4: log-gamma (Lanczos),
// regularized incomplete gamma and beta. Quantiles by bisection on the CDF.

const LANCZOS = [
  0.99999999999980993, 676.5203681218851, -1259.1392167224028,
  771.32342877765313, -176.61502916214059, 12.507343278686905,
  -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
]
const FPMIN = 1e-300
const EPS = 1e-14

function logGamma(x: number): number {
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - logGamma(1 - x)
  const z = x - 1
  let a = LANCZOS[0]
  const t = z + 7.5
  for (let i = 1; i < 9; i++) a += LANCZOS[i] / (z + i)
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(a)
}

/** Regularized lower incomplete gamma P(a, x). */
function gammaP(a: number, x: number): number {
  if (x <= 0) return 0
  const front = Math.exp(-x + a * Math.log(x) - logGamma(a))
  if (x < a + 1) {
    let ap = a
    let del = 1 / a
    let sum = del
    for (let n = 0; n < 1000; n++) {
      ap += 1
      del *= x / ap
      sum += del
      if (Math.abs(del) < Math.abs(sum) * EPS) break
    }
    return Math.min(1, sum * front)
  }
  let b = x + 1 - a
  let c = 1 / FPMIN
  let d = 1 / b
  let h = d
  for (let i = 1; i < 1000; i++) {
    const an = -i * (i - a)
    b += 2
    d = an * d + b
    if (Math.abs(d) < FPMIN) d = FPMIN
    c = b + an / c
    if (Math.abs(c) < FPMIN) c = FPMIN
    d = 1 / d
    const del = d * c
    h *= del
    if (Math.abs(del - 1) < EPS) break
  }
  return Math.max(0, 1 - front * h)
}

function betaCf(a: number, b: number, x: number): number {
  const qab = a + b
  const qap = a + 1
  const qam = a - 1
  let c = 1
  let d = 1 - (qab * x) / qap
  if (Math.abs(d) < FPMIN) d = FPMIN
  d = 1 / d
  let h = d
  for (let m = 1; m < 1000; m++) {
    const m2 = 2 * m
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2))
    d = 1 + aa * d
    if (Math.abs(d) < FPMIN) d = FPMIN
    c = 1 + aa / c
    if (Math.abs(c) < FPMIN) c = FPMIN
    d = 1 / d
    h *= d * c
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2))
    d = 1 + aa * d
    if (Math.abs(d) < FPMIN) d = FPMIN
    c = 1 + aa / c
    if (Math.abs(c) < FPMIN) c = FPMIN
    d = 1 / d
    const del = d * c
    h *= del
    if (Math.abs(del - 1) < EPS) break
  }
  return h
}

/** Regularized incomplete beta I_x(a, b). */
function betaI(a: number, b: number, x: number): number {
  if (x <= 0) return 0
  if (x >= 1) return 1
  const bt = Math.exp(
    logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x)
  )
  return x < (a + 1) / (a + b + 2)
    ? (bt * betaCf(a, b, x)) / a
    : 1 - (bt * betaCf(b, a, 1 - x)) / b
}

/** Inverts a monotone increasing CDF on [lo, hi] by bisection. */
function invert(cdf: (x: number) => number, p: number, lo: number, hi: number): number {
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2
    if (cdf(mid) < p) lo = mid
    else hi = mid
    if (hi - lo <= 1e-12 * Math.max(1, Math.abs(hi))) break
  }
  return (lo + hi) / 2
}

/** p-quantile of Gamma(shape, rate). */
export function gammaQuantile(p: number, shape: number, rate: number): number {
  const hi = (shape + 12 * Math.sqrt(shape) + 12) / rate
  return invert((x) => gammaP(shape, rate * x), p, 0, hi)
}

/** p-quantile of Beta(a, b). */
export function betaQuantile(p: number, a: number, b: number): number {
  return invert((x) => betaI(a, b, x), p, 0, 1)
}

/** p-quantile (p > 0.5) of Student's t with `df` degrees of freedom. */
export function studentTQuantile(p: number, df: number): number {
  // For t ≥ 0: F(t) = 1 − ½ I_{df/(df+t²)}(df/2, ½).
  const cdf = (t: number) => 1 - 0.5 * betaI(df / 2, 0.5, df / (df + t * t))
  return invert(cdf, p, 0, 1e4)
}

/* ------------------------------------------------------------------- Spans */

export interface PagesSpan {
  bookId: string
  startDay: number
  endDay: number
  pages: number
}

/** Median (mean of the two middle values for an even count); null when empty. */
export function median(xs: number[]): number | null {
  if (xs.length === 0) return null
  const s = [...xs].sort((a, b) => a - b)
  const m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

/** Each book's pages as a span of days (inclusive), per the model above. */
export function pageSpans(books: BookRecord[], todayIso: string): PagesSpan[] {
  const todayIdx = dayOf(todayIso)
  if (todayIdx === null) return []
  const imputedDays = durationImputer(books)
  const spans: PagesSpan[] = []
  const closed = (bookId: string, startIso: string | undefined, end: number, pages: number) => {
    const start = dayOf(startIso)
    const s = start ?? end - imputedDays(pages) + 1
    spans.push({ bookId, startDay: Math.min(s, end), endDay: end, pages })
  }
  for (const b of books) {
    if (b.reading_status === "read") {
      const end = dayOf(b.read_date)
      if (end === null || !b.pages || b.pages <= 0) continue
      closed(b.id, b.started_date, end, b.pages)
    } else if (b.reading_status === "dnf") {
      // Pages read before abandoning count toward pace like any others.
      const done = Math.min(b.current_page ?? 0, b.pages ?? Infinity)
      if (done <= 0) continue
      const end = dayOf(b.dnf_date ?? undefined)
      if (end !== null) {
        closed(b.id, b.started_date, end, done)
        continue
      }
      // No dnf_date: we know when it began and how far the reader got, not
      // when they stopped. The mirror of the missing-start rule: the pages
      // took as long as this reader takes for that many pages, from the
      // start forward. Capped at today (they can't have read in the future);
      // a start after today stays a future span and is ignored by the pace.
      const start = dayOf(b.started_date)
      if (start === null) continue
      const stop = Math.max(start, Math.min(todayIdx, start + imputedDays(done) - 1))
      spans.push({ bookId: b.id, startDay: start, endDay: stop, pages: done })
    } else if (b.reading_status === "reading") {
      const start = dayOf(b.started_date)
      const done = Math.min(b.current_page ?? 0, b.pages ?? Infinity)
      if (start === null || done <= 0) continue
      spans.push({
        bookId: b.id,
        startDay: Math.min(start, todayIdx),
        endDay: todayIdx,
        pages: done,
      })
    }
  }
  return spans
}

function pagesBetween(spans: PagesSpan[], fromDay: number, toDay: number): number {
  let total = 0
  for (const s of spans) {
    const lo = Math.max(s.startDay, fromDay)
    const hi = Math.min(s.endDay, toDay)
    if (hi < lo) continue
    total += (s.pages * (hi - lo + 1)) / (s.endDay - s.startDay + 1)
  }
  return total
}

export interface WeekPages {
  /** ISO date of the first day of the 7-day bucket. */
  start: string
  pages: number
}

/** Pages per 7-day bucket, oldest first, the last bucket ending today. */
export function weeklyPages(
  books: BookRecord[],
  todayIso: string,
  weeks = 12
): WeekPages[] {
  const end = dayOf(todayIso)
  if (end === null) return []
  const spans = pageSpans(books, todayIso)
  const out: WeekPages[] = []
  for (let w = weeks - 1; w >= 0; w--) {
    const hi = end - w * 7
    const lo = hi - 6
    out.push({ start: isoFromDayIndex(lo), pages: Math.round(pagesBetween(spans, lo, hi)) })
  }
  return out
}

/* -------------------------------------------------------------------- Pace */

export interface PaceOptions {
  /** Recency half-life in days (default PACE_HALF_LIFE_DAYS). */
  halfLifeDays?: number
  /** Prior mean minutes read per day (default PRIOR_MINUTES_PER_DAY). */
  priorMinutesPerDay?: number
  /** Prior strength in days of exposure (default PRIOR_DAYS). */
  priorDays?: number
}

/** Posterior over the weekly page rate λ ~ Gamma(shape, rate). */
export interface PacePosterior {
  /** Posterior mean, pages per week. */
  mean: number
  /** Gamma shape (= prior + observed sittings, decay-weighted). */
  shape: number
  /** Gamma rate, in 1 / (pages per week). */
  rate: number
  /** 10th and 90th percentiles of the weekly page rate. */
  lo80: number
  hi80: number
  /** Decay-weighted days of history behind it (0 = prior only). */
  exposureDays: number
  /** Decay-weighted pages observed. */
  observedPages: number
}

interface PaceState {
  /** Gamma over sittings per day: shape α, rate β (days). */
  alpha: number
  beta: number
  exposure: number
  pages: number
  /** Decay-weighted pages per book, for sharing pace among books. */
  recentByBook: Map<string, number>
  hasHistory: boolean
}

function paceState(
  spans: PagesSpan[],
  todayIdx: number,
  opts: PaceOptions = {}
): PaceState {
  const halfLife = opts.halfLifeDays ?? PACE_HALF_LIFE_DAYS
  const priorDays = opts.priorDays ?? PRIOR_DAYS
  const priorPagesPerDay =
    (opts.priorMinutesPerDay ?? PRIOR_MINUTES_PER_DAY) / TYPICAL_MIN_PER_PAGE
  const alpha0 = (priorDays * priorPagesPerDay) / PAGES_PER_SITTING
  const live = spans.filter((s) => s.startDay <= todayIdx)
  const recentByBook = new Map<string, number>()
  if (live.length === 0) {
    return { alpha: alpha0, beta: priorDays, exposure: 0, pages: 0, recentByBook, hasHistory: false }
  }
  const first = Math.min(...live.map((s) => s.startDay))
  const horizon = Math.ceil(halfLife * Math.log2(1 / MIN_WEIGHT))
  const oldest = Math.max(first, todayIdx - horizon)
  const weight = (day: number) => Math.pow(2, -(todayIdx - day) / halfLife)
  let exposure = 0
  for (let d = oldest; d <= todayIdx; d++) exposure += weight(d)
  let pages = 0
  for (const s of live) {
    const perDay = s.pages / (s.endDay - s.startDay + 1)
    let wp = 0
    for (let d = Math.max(s.startDay, oldest); d <= Math.min(s.endDay, todayIdx); d++) {
      wp += weight(d) * perDay
    }
    pages += wp
    recentByBook.set(s.bookId, (recentByBook.get(s.bookId) ?? 0) + wp)
  }
  return {
    alpha: alpha0 + pages / PAGES_PER_SITTING,
    beta: priorDays + exposure,
    exposure,
    pages,
    recentByBook,
    hasHistory: true,
  }
}

function toPosterior(st: PaceState): PacePosterior {
  // λ_week = 7 φ μ with μ ~ Gamma(α, β) ⇒ λ_week ~ Gamma(α, β / (7φ)).
  const rate = st.beta / (7 * PAGES_PER_SITTING)
  return {
    mean: st.alpha / rate,
    shape: st.alpha,
    rate,
    lo80: gammaQuantile(0.1, st.alpha, rate),
    hi80: gammaQuantile(0.9, st.alpha, rate),
    exposureDays: st.exposure,
    observedPages: st.pages,
  }
}

/**
 * Posterior over the reader's weekly page rate (Gamma–Poisson, see header).
 * With no history it is the prior: ~199 pages/week, wide.
 */
export function pacePosterior(
  books: BookRecord[],
  todayIso: string,
  opts: PaceOptions = {}
): PacePosterior {
  const todayIdx = dayOf(todayIso)
  const spans = todayIdx === null ? [] : pageSpans(books, todayIso)
  return toPosterior(paceState(spans, todayIdx ?? 0, opts))
}

/**
 * Pages per week: the posterior mean of pacePosterior, 1 decimal, with a
 * half-life of windowWeeks × 3.5 days (default 8 → 28 days). Returns 0 when
 * there is no page history at all, so the UI can show "—" rather than the
 * prior as if it were the reader's own pace.
 */
export function pagesPerWeek(books: BookRecord[], todayIso: string, windowWeeks = 8): number {
  const todayIdx = dayOf(todayIso)
  if (todayIdx === null) return 0
  const st = paceState(pageSpans(books, todayIso), todayIdx, {
    halfLifeDays: windowWeeks * 3.5,
  })
  if (!st.hasHistory) return 0
  return Math.round(toPosterior(st).mean * 10) / 10
}

/**
 * Days a span of `pages` with a missing endpoint is assumed to have taken
 * (≥ 1). Length-aware, in this order:
 * 1. pages ÷ the median per-book pace (pages per calendar day from start to
 *    finish) of finished books with both dates and a page count. Per-book
 *    calendar pace, not the Gamma pace posterior: the posterior counts every
 *    day and is shared among concurrent books, while a book's duration also
 *    includes its gaps and its share, which is what we need to place it.
 *    Median, not the ratio Σpages/Σdays, because one book left on the
 *    nightstand for months would drag a pooled ratio (the median's breakdown
 *    point is 50%, the mean's 0; Huber & Ronchetti 2009, Robust Statistics
 *    §1.4). Pace rather than "median duration × pages / median pages" because
 *    it is the same thing for a constant-pace reader and needs no second
 *    median over a different subset of books.
 * 2. The median duration when finished books have dates but no page counts
 *    (no pace to scale by): length-blind, but the reader's own number.
 * 3. The prior pace (PRIOR_MINUTES_PER_DAY at TYPICAL_MIN_PER_PAGE ≈ 28 p/d).
 * Thin data: with one to four dated books, (1) rests on those few numbers;
 * it only decides which days a book's pages fall on, so the pace total is
 * unaffected and only the weekly shape and recency weights move.
 */
function durationImputer(books: BookRecord[]): (pages: number) => number {
  const paces: number[] = []
  for (const b of books) {
    if (b.reading_status !== "read" || !b.pages || b.pages <= 0) continue
    const s = dayOf(b.started_date)
    const e = dayOf(b.read_date)
    if (s === null || e === null) continue
    paces.push(b.pages / Math.max(1, e - s + 1))
  }
  const pace = median(paces)
  const medianDays = median(finishDurations(books))
  const priorPerDay = PRIOR_MINUTES_PER_DAY / TYPICAL_MIN_PER_PAGE
  return (pages) =>
    Math.max(
      1,
      Math.round(pace !== null ? pages / pace : medianDays ?? pages / priorPerDay)
    )
}

/** Days from start to finish for finished books that recorded both. */
export function finishDurations(books: BookRecord[]): number[] {
  const out: number[] = []
  for (const b of books) {
    if (b.reading_status !== "read") continue
    const s = dayOf(b.started_date)
    const e = dayOf(b.read_date)
    if (s === null || e === null) continue
    out.push(Math.max(1, e - s + 1))
  }
  return out
}

/* ---------------------------------------------------------- Time to finish */

export interface FinishInterval {
  /** 10th / 90th percentile of days to finish. */
  loDays: number
  hiDays: number
  loDate: string
  hiDate: string
}

export interface FinishEstimate {
  days: number
  /** ISO date the book would be finished at this pace. */
  date: string
  basis: "pace" | "median-duration"
  remainingPages?: number
  /** 80% interval (pace basis only): Gamma–Poisson posterior predictive. */
  interval80?: FinishInterval
  /** Books read at the same time, this one included (1 = no sharing). */
  concurrent?: number
  /** This book's starting share of the reader's pages (0–1). */
  share?: number
}

/**
 * Shares of the reader's pages among books read at once, by where pages went
 * recently (decay-weighted pages per book) plus one sitting of pseudo-pages
 * each. That is Laplace/Dirichlet smoothing toward an equal split: with no
 * recent pages the split is equal, a just-started book never gets a zero
 * share (which would mean "never finishes"), and a book the reader clearly
 * favours gets most of the time, as revealed behaviour suggests.
 */
function readingShares(ids: string[], recent: Map<string, number>): number[] {
  const raw = ids.map((id) => (recent.get(id) ?? 0) + PAGES_PER_SITTING)
  const total = raw.reduce((s, x) => s + x, 0)
  return raw.map((x) => x / total)
}

/**
 * Processor sharing (Kleinrock 1976, Queueing Systems vol. 2 §4.4) at a total
 * pace of 1 page/day: returns how many pages the reader reads in all before
 * book `target` is done. Each active book reads at its share of the pace,
 * renormalised as books finish. Books of unknown length never finish.
 */
function sharedWork(remaining: number[], shares: number[], target: number): number {
  const rem = [...remaining]
  const active = new Set(rem.map((_, i) => i).filter((i) => rem[i] > 0 || i === target))
  let elapsed = 0
  while (active.size > 0) {
    if (rem[target] <= 0) return elapsed
    const total = [...active].reduce((s, i) => s + shares[i], 0)
    let next = Infinity
    for (const i of active) next = Math.min(next, rem[i] / (shares[i] / total))
    if (!Number.isFinite(next)) return Infinity
    for (const i of active) {
      rem[i] -= (shares[i] / total) * next
      if (rem[i] <= 1e-9) {
        rem[i] = 0
        if (i !== target) active.delete(i)
      }
    }
    elapsed += next
  }
  return elapsed
}

/**
 * When the reader would finish a book at their current pace. Works for a
 * book in progress (remaining = pages − current_page) or one not started
 * (remaining = pages; it is assumed to join the books in progress with an
 * equal share). Pace is shared among the books in progress (`concurrent`).
 * Null when nothing is known to estimate from.
 */
export function estimateFinish(
  book: BookRecord,
  books: BookRecord[],
  todayIso: string,
  windowWeeks = 8
): FinishEstimate | null {
  const todayIdx = dayOf(todayIso)
  if (todayIdx === null) return null
  const others = books.filter((b) => b.reading_status === "reading" && b.id !== book.id)
  const concurrent = others.length + 1
  const st = paceState(pageSpans(books, todayIso), todayIdx, {
    halfLifeDays: windowWeeks * 3.5,
  })

  if (book.pages && book.pages > 0 && st.hasHistory) {
    const remainingOf = (b: BookRecord) =>
      b.pages && b.pages > 0 ? Math.max(0, b.pages - (b.current_page ?? 0)) : Infinity
    const remaining = remainingOf(book)
    let shares: number[]
    if (book.reading_status === "reading") {
      shares = readingShares([book.id, ...others.map((b) => b.id)], st.recentByBook)
    } else {
      // Not started: joins the others with an equal share 1/n.
      const rest = others.length
        ? readingShares(others.map((b) => b.id), st.recentByBook).map(
            (s) => (s * others.length) / concurrent
          )
        : []
      shares = [1 / concurrent, ...rest]
    }
    const work = sharedWork([remaining, ...others.map(remainingOf)], shares, 0)
    // Posterior mean pages/day: α φ / β.
    const perDay = (st.alpha * PAGES_PER_SITTING) / st.beta
    const days = Math.max(0, Math.ceil(work / perDay - 1e-9))
    // Waiting time T for k = work/φ sittings with μ ~ Gamma(α, β):
    // T/(T + β) ~ Beta(k, α) (Gamma–Poisson posterior predictive, a Beta-prime).
    let loDays = days
    let hiDays = days
    if (work > 0) {
      const k = work / PAGES_PER_SITTING
      const t = (p: number) => {
        const x = betaQuantile(p, k, st.alpha)
        return (st.beta * x) / (1 - x)
      }
      loDays = Math.min(days, Math.floor(t(0.1)))
      hiDays = Math.max(days, Math.ceil(t(0.9)))
    }
    return {
      days,
      date: isoFromDayIndex(todayIdx + days),
      basis: "pace",
      remainingPages: remaining,
      interval80: {
        loDays,
        hiDays,
        loDate: isoFromDayIndex(todayIdx + loDays),
        hiDate: isoFromDayIndex(todayIdx + hiDays),
      },
      concurrent,
      share: shares[0],
    }
  }
  const med = median(finishDurations(books))
  if (med === null) return null
  let days = Math.ceil(med)
  const started = dayOf(book.started_date)
  if (book.reading_status === "reading" && started !== null) {
    days = Math.max(0, days - (todayIdx - started))
  }
  return {
    days,
    date: isoFromDayIndex(todayIdx + days),
    basis: "median-duration",
    concurrent,
  }
}

/**
 * The to-read queue: books marked Want to Read, in the reader's own order
 * (queue_rank, lower first), then unranked ones by match score if given.
 */
export function toReadQueue<T extends BookRecord>(
  books: T[],
  score: (b: T) => number = () => 0
): T[] {
  return books
    .filter((b) => b.reading_status === "want")
    .sort((a, b) => {
      const ra = a.queue_rank ?? Infinity
      const rb = b.queue_rank ?? Infinity
      if (ra !== rb) return ra - rb
      return score(b) - score(a)
    })
}

/**
 * Rewrites queue_rank 0…n−1 so that `orderedIds` is the queue order.
 * Want-to-read books not listed keep their relative queue order and are
 * ranked after the listed ones (n, n+1, …), so no two want books share a rank.
 * Books no longer on the queue (reading, read, dnf, untracked) lose any
 * queue_rank: a stale rank would otherwise put a book moved back to "want"
 * at its old position instead of where the score puts it.
 */
export function rankQueue(books: BookRecord[], orderedIds: string[]): BookRecord[] {
  const rank = new Map<string, number>()
  for (const id of orderedIds) if (!rank.has(id)) rank.set(id, rank.size)
  for (const b of toReadQueue(books)) if (!rank.has(b.id)) rank.set(b.id, rank.size)
  return books.map((b) => {
    if (b.reading_status === "want") return { ...b, queue_rank: rank.get(b.id) }
    if (b.queue_rank === undefined) return b
    const rest = { ...b }
    delete rest.queue_rank
    return rest
  })
}

export interface YearRecap {
  year: number
  books: BookRecord[]
  pages: number
  /** Books whose page count is known (pages total is over these). */
  pagedBooks: number
  ratedCount: number
  averageRating: number | null
  /** Standard error of the average rating, s/√n (null below 2 ratings). */
  ratingSE: number | null
  /** 95% t-interval for the average rating, clamped to the 0.5–5★ scale (null below 2). */
  ratingCI95: { lo: number; hi: number } | null
  /**
   * Subgenre → books, most read first. Each book splits one unit over its own
   * tags (fractional mix, see tagMix), so counts are sums rounded to 1 dp.
   */
  genres: { tag: string; count: number }[]
  /** Books that themselves won an award. */
  awardWinners: BookRecord[]
  /** Books that were nominated (and did not win). */
  awardNominees: BookRecord[]
  topRated: BookRecord | null
  longest: BookRecord | null
  /** Books finished per month, Jan…Dec. */
  perMonth: number[]
}

/**
 * A book's subgenre mix: its own tags weighted OWN_DECAY^i in listed order
 * (most defining first, the preference model's feature weights), normalised
 * to sum to 1. Duplicates keep their first (strongest) position.
 */
export function tagMix(tags: string[] | undefined): Map<string, number> {
  const mix = new Map<string, number>()
  ;(tags ?? []).forEach((tag, i) => {
    if (tag && !mix.has(tag)) mix.set(tag, Math.pow(OWN_DECAY, i))
  })
  const total = [...mix.values()].reduce((s, x) => s + x, 0)
  for (const [k, v] of mix) mix.set(k, v / total)
  return mix
}

const round = (x: number, dp: number) => Math.round(x * 10 ** dp) / 10 ** dp

/**
 * Mean rating with its standard error and a 95% Student-t interval.
 * Why t and not a bootstrap: a year holds a handful of ratings, and the
 * percentile bootstrap is too narrow for small n (its coverage falls well
 * short of nominal below n ≈ 20; Efron & Tibshirani 1993, An Introduction to
 * the Bootstrap, §13) and with n = 2 or 3 it can only resample a few distinct
 * values. The t-interval widens properly for small n (t₀.₉₇₅ = 12.7 at n = 2)
 * and is robust for bounded scores. Star ratings are bounded and discrete, so
 * the interval is clamped to the rating scale [STARS_MIN, STARS_MAX] = 0.5–5
 * (the half-star UI, normalizeRating in signals.ts). Identical ratings give a zero-width interval:
 * the data show no spread, which with n ≥ 2 is an honest (if optimistic) read.
 */
function ratingStats(ratings: number[]): {
  mean: number | null
  se: number | null
  ci: { lo: number; hi: number } | null
} {
  const n = ratings.length
  if (n === 0) return { mean: null, se: null, ci: null }
  const mean = ratings.reduce((s, r) => s + r, 0) / n
  if (n < 2) return { mean, se: null, ci: null }
  const variance = ratings.reduce((s, r) => s + (r - mean) ** 2, 0) / (n - 1)
  const se = Math.sqrt(variance / n)
  const half = studentTQuantile(0.975, n - 1) * se
  return {
    mean,
    se,
    ci: {
      lo: round(Math.max(STARS_MIN, mean - half), 2),
      hi: round(Math.min(STARS_MAX, mean + half), 2),
    },
  }
}

/**
 * UTC calendar year and month (1–12) of an ISO date, via dayOf so the recap
 * and the pace accept and reject the same dates (2026-02-31 is neither).
 */
function yearMonthOf(iso?: string): { year: number; month: number; day: number } | null {
  const day = dayOf(iso)
  if (day === null) return null
  const d = new Date(day * DAY_MS)
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day }
}

/** Everything finished in a calendar year. */
export function yearRecap(books: BookRecord[], year: number): YearRecap {
  const done = books
    .map((b) => ({ b, at: b.reading_status === "read" ? yearMonthOf(b.read_date) : null }))
    .filter((x) => x.at !== null && x.at.year === year)
    .sort((x, y) => x.at!.day - y.at!.day)
  const months = done.map((x) => x.at!.month)
  return recapOf(done.map((x) => x.b), months, year)
}

function recapOf(done: BookRecord[], months: number[], year: number): YearRecap {
  const rated = done.filter((b) => (b.rating ?? 0) > 0)
  const genreMix = new Map<string, number>()
  for (const b of done) {
    for (const [tag, w] of tagMix(b.tags)) genreMix.set(tag, (genreMix.get(tag) ?? 0) + w)
  }
  const perMonth = Array.from({ length: 12 }, () => 0)
  for (const m of months) perMonth[m - 1]++
  const paged = done.filter((b) => (b.pages ?? 0) > 0)
  const won = (b: BookRecord) => (b.honors ?? []).some((h) => h.result === "won")
  const stats = ratingStats(rated.map((b) => b.rating ?? 0))
  return {
    year,
    books: done,
    pages: paged.reduce((s, b) => s + (b.pages ?? 0), 0),
    pagedBooks: paged.length,
    ratedCount: rated.length,
    averageRating: stats.mean === null ? null : round(stats.mean, 2),
    ratingSE: stats.se === null ? null : round(stats.se, 3),
    ratingCI95: stats.ci,
    genres: [...genreMix.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([tag, count]) => ({ tag, count: round(count, 1) }))
      .filter((g) => g.count > 0),
    awardWinners: done.filter(won),
    awardNominees: done.filter((b) => !won(b) && (b.honors?.length ?? 0) > 0),
    topRated:
      [...rated].sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0))[0] ?? null,
    longest: [...paged].sort((a, b) => (b.pages ?? 0) - (a.pages ?? 0))[0] ?? null,
    perMonth,
  }
}

/** Years that have at least one finished book, newest first. */
export function recapYears(books: BookRecord[]): number[] {
  const ys = new Set<number>()
  for (const b of books) {
    if (b.reading_status !== "read") continue
    const at = yearMonthOf(b.read_date)
    if (at && at.year > 1900) ys.add(at.year)
  }
  return [...ys].sort((a, b) => b - a)
}
