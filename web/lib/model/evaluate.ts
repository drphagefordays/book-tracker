/*
 * Prequential evaluation of the preference model (Dawid 1984, "Statistical
 * theory: the prequential approach", JRSS A): replay the reader's events in
 * time order and, at each rating, score the prediction made just before the
 * rating was applied. Every prediction is out-of-sample, uses only the past,
 * and the whole history is used for both training and testing.
 *
 * Metrics per rating r with prediction (stars μ, P(≥4★) p):
 *   log-loss  −[y·ln p + (1−y)·ln(1−p)], y = [r ≥ 3.75]   strictly proper score
 *   Brier     (p − y)²                                    strictly proper score
 *             (both: Gneiting & Raftery 2007, JASA 102:359)
 *   RMSE      √mean (μ − r)²                              star accuracy
 *   nDCG@10   rated books ranked by their prequential score, gain 2^r − 1
 *             (Järvelin & Kekäläinen 2002, ACM TOIS 20:422; exponential gain as
 *             in Burges et al. 2005), normalised by the ideal order.
 * Each comes with a seeded percentile-bootstrap 95% interval over ratings
 * (Efron & Tibshirani 1993), and, given a baseline scorer, a paired
 * bootstrap interval of model − baseline: if it excludes 0 the difference
 * is not resampling noise. With under ~30 ratings the intervals are wide
 * and honest; don't switch rankers on them.
 *
 * Causality (default `causal: true`): each rating is predicted with
 * features and prior as of its date (asof.ts): series:continuation from
 * books read strictly before it, author tiers with later author-move /
 * author-add entries undone, honors announced by then, and the slider prior
 * with later tunes undone. The prior differs between "epochs" (the spans
 * between tunes), and ADF is not linear in the prior mean, so the replay is
 * run once per epoch that holds a rating and each rating is taken from its
 * own epoch's run: O(epochs × events). `causal: false` is the old,
 * leaky evaluation with today's features and prior (for comparison only).
 * Residual leaks are listed in asof.ts. One more: a duel between two books
 * whose ratings now differ is dropped from every replay (deriveObservations),
 * even before both ratings existed; that removes evidence, never adds it.
 */
import type { Author, BookRecord, TasteData } from "../types"
import { fnv1a, mulberry32, normCdf } from "./math"
import { authorsAsOf, candidateAsOf, pointInTimeFeatures, sliderTasteAt, tasteAsOf } from "./asof"
import {
  LIKE_THRESHOLD,
  RATING_PRIOR_COUNT,
  RATING_PRIOR_MEAN,
  type ModelInputs,
  type Observation,
  type Prediction,
  predict,
  replayModel,
} from "./posterior"

/** What a baseline says about a book before its rating. `score` ranks; the rest are optional. */
export interface BaselinePrediction {
  score: number
  /** Expected stars (for RMSE). */
  rating?: number
  /** P(≥4★) (for log-loss and Brier). */
  pLike?: number
}

/**
 * What the reader's data looked like on the rating's date (causal mode), for
 * baselines that read state: the book as a fresh candidate (no rating,
 * reading state or signal; honors known by then), the roster with later
 * tier moves undone, and the taste with later deltas undone and the log cut.
 * In non-causal mode these are today's data (book unchanged).
 */
export interface BaselineContext {
  date: string
  book: BookRecord
  authors: Author[]
  taste: TasteData
}

/**
 * A competing scorer, e.g. the old additive match score. Sees only past
 * observations; it is called once per rating, in date order.
 */
export type BaselineScorer = (book: BookRecord, history: Observation[], ctx: BaselineContext) => BaselinePrediction

export interface Interval {
  value: number
  lo: number
  hi: number
}

export interface Metrics {
  logLoss?: Interval
  brier?: Interval
  rmse?: Interval
  ndcg10?: Interval
}

export interface PrequentialStep {
  bookId: string
  date: string
  rating: number
  model: Prediction
  /** Model's expected stars before clamping (r̄ + μᵀx). */
  modelStars: number
  baseline?: BaselinePrediction
  /** Genres (`tag:` features ≥ 0.5) the book carried when it was rated. */
  tags?: string[]
  /** It carried a genre with < 3 earlier ratings (a frontier book at the time, J12). */
  frontier?: boolean
}

/**
 * Beyond-accuracy outcome of the replay (plan J12). A rating counts as a
 * frontier rating when the book carried a genre that fewer than
 * `FRONTIER_RATED` earlier ratings carried (the same rule as discovery's
 * frontier slot). Hit rate is the Beta(1,1) posterior mean (k+1)/(n+2)
 * with a Wilson 95% interval; serendipity is the share of 4★+ ratings
 * that were frontier ratings. Without an impression log (J5) this measures
 * what the reader rated, not what was shown, so it is descriptive, not
 * causal.
 */
export interface FrontierOutcome {
  n: number
  hits: number
  hitRate: number
  hitInterval: { lo: number; hi: number }
  likes: number
  serendipity: number
}

export const FRONTIER_RATED = 3

export interface EvalReport {
  n: number
  steps: PrequentialStep[]
  model: Metrics
  /** Reliability of the model's P(≥4★) (plan A8e). */
  reliability: ReliabilityBin[]
  /** Same for the baseline, when it predicts P(≥4★). */
  baselineReliability?: ReliabilityBin[]
  baseline?: Metrics
  /** Paired model − baseline (negative is better for losses, positive for nDCG). */
  diff?: Metrics
  /** Frontier hit rate and serendipity share (J12). */
  frontier: FrontierOutcome
}

export interface EvalOptions {
  baseline?: BaselineScorer
  /** Bootstrap resamples (default 1000). */
  resamples?: number
  /** Seed text for the bootstrap PRNG (default "prequential"). */
  seed?: string
  /** nDCG cutoff (default 10). */
  k?: number
  /** Features and prior as of each rating's date (default true). See the header. */
  causal?: boolean
}

/** Probabilities are clipped so one confident miss costs at most ln(10⁶) ≈ 13.8 nats. */
const P_CLIP = 1e-6

export function logLoss(p: number, y: boolean): number {
  const q = Math.min(1 - P_CLIP, Math.max(P_CLIP, p))
  return -(y ? Math.log(q) : Math.log(1 - q))
}

export function brier(p: number, y: boolean): number {
  const d = p - (y ? 1 : 0)
  return d * d
}

/** nDCG@k of items ranked by score (ties keep input order), gains 2^rating − 1. */
export function ndcgAt(scores: number[], ratings: number[], k: number): number {
  const gain = (r: number) => Math.pow(2, r) - 1
  const dcg = (order: number[]) => {
    let s = 0
    for (let i = 0; i < Math.min(k, order.length); i++) s += gain(ratings[order[i]]) / Math.log2(i + 2)
    return s
  }
  const idx = scores.map((_, i) => i)
  const byScore = [...idx].sort((a, b) => scores[b] - scores[a] || a - b)
  const ideal = [...idx].sort((a, b) => ratings[b] - ratings[a] || a - b)
  const best = dcg(ideal)
  return best > 0 ? dcg(byScore) / best : 1
}

function quantile(sorted: number[], q: number): number {
  if (!sorted.length) return NaN
  const pos = q * (sorted.length - 1)
  const lo = Math.floor(pos)
  const hi = Math.min(sorted.length - 1, lo + 1)
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo)
}

/**
 * Percentile bootstrap: `stat` is evaluated on the full index set and on
 * `resamples` resamples with replacement drawn from mulberry32(fnv1a(seed)).
 * `stat` returns several statistics at once so paired comparisons share draws.
 */
export function bootstrap(
  n: number,
  stat: (indices: number[]) => number[],
  resamples: number,
  seed: string
): Interval[] {
  const all = Array.from({ length: n }, (_, i) => i)
  const point = stat(all)
  const draws: number[][] = point.map(() => [])
  const rand = mulberry32(fnv1a(seed))
  for (let b = 0; b < resamples && n > 0; b++) {
    const idx = Array.from({ length: n }, () => Math.min(n - 1, Math.floor(rand() * n)))
    stat(idx).forEach((v, j) => draws[j].push(v))
  }
  return point.map((value, j) => {
    const s = draws[j].sort((a, b) => a - b)
    return { value, lo: quantile(s, 0.025), hi: quantile(s, 0.975) }
  })
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : NaN)

/** Days with a slider tune (sorted): the prior changes only at these. */
function tuneDays(taste: TasteData): string[] {
  const out = new Set<string>()
  for (const f of taste.feedback_history ?? []) {
    if (f.action === "tune" && f.deltas && Object.keys(f.deltas).length && f.date && f.date.length >= 10) {
      out.add(f.date.slice(0, 10))
    }
  }
  return [...out].sort()
}

/** Replays the model and scores each rating before it is applied. */
export function prequential(inp: ModelInputs, opts: EvalOptions = {}): EvalReport {
  const k = opts.k ?? 10
  const causal = opts.causal ?? true
  const byId = new Map(inp.books.map((b) => [b.id, b]))
  const found: { index: number; step: PrequentialStep }[] = []
  let observations: Observation[] = []

  const record = (o: Observation, post: Parameters<typeof predict>[0], index: number, vectors: Map<string, number[]>) => {
    if (o.kind !== "rating") return
    const x = vectors.get(o.bookId)
    if (!byId.has(o.bookId) || !x) return
    const p = predict(post, x)
    found.push({
      index,
      step: {
        bookId: o.bookId,
        date: o.date,
        rating: o.value,
        model: p,
        modelStars: post.ratingMean + p.utility,
        tags: post.space.names.filter((nm) => nm.startsWith("tag:") && (x[post.space.index[nm]] ?? 0) >= 0.5),
      },
    })
  }

  if (!causal) {
    observations = replayModel(inp, record).observations
  } else {
    // One replay per prior epoch (number of tune days after the date).
    const tunes = tuneDays(inp.taste)
    const epochOf = (date: string) => tunes.filter((d) => d > date).length
    const featuresAt = pointInTimeFeatures(inp)
    const done = new Set<number>()
    // Probe run with today's prior to learn the event list (cheap next to the epochs).
    observations = replayModel({ ...inp, today: undefined }, undefined).observations
    for (const o of observations) {
      if (o.kind !== "rating") continue
      const e = epochOf(o.date)
      if (done.has(e)) continue
      done.add(e)
      replayModel(
        { ...inp, taste: sliderTasteAt(inp.taste, o.date) },
        (ev, post, index, vectors) => {
          if (ev.kind === "rating" && epochOf(ev.date) === e) record(ev, post, index, vectors)
        },
        { featuresAt }
      )
    }
  }
  found.sort((a, b) => a.index - b.index)
  const steps = found.map((f) => f.step)
  const frontier = frontierOutcome(steps)

  // Baselines are called in date order with the past only.
  if (opts.baseline) {
    for (const f of found) {
      const book = byId.get(f.step.bookId)!
      const d = f.step.date
      const ctx: BaselineContext = causal
        ? {
            date: d,
            book: candidateAsOf(book, d),
            authors: authorsAsOf(inp.authors, inp.taste.feedback_history, d),
            taste: tasteAsOf(inp.taste, d),
          }
        : { date: d, book, authors: inp.authors, taste: inp.taste }
      f.step.baseline = opts.baseline(ctx.book, observations.slice(0, f.index), ctx)
    }
  }

  const n = steps.length
  const liked = steps.map((s) => s.rating >= LIKE_THRESHOLD)
  const base = opts.baseline ? steps.map((s) => s.baseline!) : undefined
  const hasP = !!base && base.every((b) => typeof b.pLike === "number")
  const hasR = !!base && base.every((b) => typeof b.rating === "number")

  type Stat = { name: keyof Metrics; f: (idx: number[]) => number }
  const modelStats: Stat[] = [
    { name: "logLoss", f: (idx) => mean(idx.map((i) => logLoss(steps[i].model.pLike, liked[i]))) },
    { name: "brier", f: (idx) => mean(idx.map((i) => brier(steps[i].model.pLike, liked[i]))) },
    { name: "rmse", f: (idx) => Math.sqrt(mean(idx.map((i) => (steps[i].modelStars - steps[i].rating) ** 2))) },
    {
      name: "ndcg10",
      f: (idx) => ndcgAt(idx.map((i) => steps[i].modelStars), idx.map((i) => steps[i].rating), k),
    },
  ]
  const baseStats: Stat[] = []
  if (base) {
    if (hasP) {
      baseStats.push({ name: "logLoss", f: (idx) => mean(idx.map((i) => logLoss(base[i].pLike!, liked[i]))) })
      baseStats.push({ name: "brier", f: (idx) => mean(idx.map((i) => brier(base[i].pLike!, liked[i]))) })
    }
    if (hasR) {
      baseStats.push({ name: "rmse", f: (idx) => Math.sqrt(mean(idx.map((i) => (base[i].rating! - steps[i].rating) ** 2))) })
    }
    baseStats.push({
      name: "ndcg10",
      f: (idx) => ndcgAt(idx.map((i) => base[i].score), idx.map((i) => steps[i].rating), k),
    })
  }
  const paired = baseStats.map((b) => ({ name: b.name, m: modelStats.find((s) => s.name === b.name)!, b }))

  const intervals = bootstrap(
    n,
    (idx) => {
      const ms = modelStats.map((s) => s.f(idx))
      const bs = baseStats.map((s) => s.f(idx))
      const ds = paired.map((p, j) => p.m.f(idx) - bs[j])
      return [...ms, ...bs, ...ds]
    },
    opts.resamples ?? 1000,
    opts.seed ?? "prequential"
  )
  const pack = (stats: { name: keyof Metrics }[], offset: number): Metrics => {
    const out: Metrics = {}
    stats.forEach((s, j) => (out[s.name] = intervals[offset + j]))
    return out
  }
  return {
    n,
    steps,
    model: pack(modelStats, 0),
    reliability: reliabilityTable(
      steps.map((s) => s.model.pLike),
      liked
    ),
    baselineReliability: hasP ? reliabilityTable(base!.map((b) => b.pLike!), liked) : undefined,
    baseline: base ? pack(baseStats, modelStats.length) : undefined,
    diff: base ? pack(paired, modelStats.length + baseStats.length) : undefined,
    frontier,
  }
}

/** Marks each step's `frontier` (in date order) and summarises (J12). */
export function frontierOutcome(steps: PrequentialStep[]): FrontierOutcome {
  const counts = new Map<string, number>()
  let n = 0
  let hits = 0
  let likes = 0
  let frontierLikes = 0
  for (const s of steps) {
    const tags = s.tags ?? []
    s.frontier = tags.some((t) => (counts.get(t) ?? 0) < FRONTIER_RATED)
    const liked = s.rating >= LIKE_THRESHOLD
    if (liked) likes++
    if (s.frontier) {
      n++
      if (liked) {
        hits++
        frontierLikes++
      }
    }
    for (const t of tags) counts.set(t, (counts.get(t) ?? 0) + 1)
  }
  return {
    n,
    hits,
    hitRate: (hits + 1) / (n + 2),
    hitInterval: wilsonInterval(hits, n),
    likes,
    serendipity: likes ? frontierLikes / likes : 0,
  }
}

/** 95% two-sided normal quantile. */
const Z95 = 1.959963984540054

/**
 * Wilson score interval for a binomial proportion k/n (Wilson 1927, JASA
 * 22:209). Unlike the Wald interval it stays inside [0, 1] and keeps close
 * to nominal coverage for small n and rates near 0 or 1 (Brown, Cai &
 * DasGupta 2001, Stat. Sci. 16:101), which is the regime of a reliability
 * table with a few dozen ratings. n = 0 gives the uninformative [0, 1].
 */
export function wilsonInterval(k: number, n: number, z = Z95): { lo: number; hi: number } {
  if (n <= 0) return { lo: 0, hi: 1 }
  const p = k / n
  const z2 = z * z
  const denom = 1 + z2 / n
  const centre = (p + z2 / (2 * n)) / denom
  const half = (z / denom) * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))
  return { lo: Math.max(0, centre - half), hi: Math.min(1, centre + half) }
}

export interface ReliabilityBin {
  /** Bin edges on predicted P(≥4★): [from, to), the last bin closed. */
  from: number
  to: number
  /** Ratings whose prediction fell in the bin. */
  n: number
  /** Mean predicted P(≥4★) in the bin (NaN when empty). */
  predicted: number
  /** Observed share of ≥4★ (3.75 cut) ratings (NaN when empty). */
  observed: number
  /** 95% Wilson interval of `observed`. */
  lo: number
  hi: number
}

/**
 * Reliability table (DeGroot & Fienberg 1983, "The comparison and evaluation
 * of forecasters", The Statistician 32:12; the reliability diagram of
 * Murphy & Winkler 1977): predictions binned into `bins` equal-width bins
 * on [0, 1], each bin's mean prediction against its observed like rate with
 * a Wilson interval. A calibrated P(≥4★) has `predicted` inside [lo, hi] in
 * most bins; with few ratings per bin the intervals are wide, and that is
 * the honest answer. Five bins by default: with ~20–50 ratings, ten bins
 * leave most of them nearly empty.
 */
export function reliabilityTable(ps: number[], ys: boolean[], bins = 5): ReliabilityBin[] {
  if (ps.length !== ys.length) throw new Error("reliabilityTable: ps and ys differ in length")
  const k = Math.max(1, Math.floor(bins))
  const sumP = new Array<number>(k).fill(0)
  const hits = new Array<number>(k).fill(0)
  const count = new Array<number>(k).fill(0)
  ps.forEach((p, i) => {
    const q = Math.min(1, Math.max(0, p))
    const b = Math.min(k - 1, Math.floor(q * k))
    sumP[b] += q
    count[b] += 1
    if (ys[i]) hits[b] += 1
  })
  return count.map((n, b) => {
    const { lo, hi } = wilsonInterval(hits[b], n)
    return {
      from: b / k,
      to: (b + 1) / k,
      n,
      predicted: n ? sumP[b] / n : NaN,
      observed: n ? hits[b] / n : NaN,
      lo,
      hi,
    }
  })
}

/**
 * Expected calibration error: Σ (n_b / N) · |predicted_b − observed_b| over
 * non-empty bins (Naeini, Cooper & Hauskrecht 2015, AAAI). NaN with no data.
 */
export function expectedCalibrationError(table: ReliabilityBin[]): number {
  const total = table.reduce((s, b) => s + b.n, 0)
  if (!total) return NaN
  return table.reduce((s, b) => (b.n ? s + (b.n / total) * Math.abs(b.predicted - b.observed) : s), 0)
}

/** Plain-text reliability table, one line per bin; "inside" marks bins whose mean prediction lies in the Wilson interval. */
export function formatReliability(table: ReliabilityBin[], label = "model"): string {
  const lines = [`reliability of P(≥4★), ${label} (95% Wilson intervals; ECE ${fmtNum(expectedCalibrationError(table))}):`]
  lines.push(["  bin".padEnd(14), "n".padStart(4), "predicted".padStart(11), "observed".padStart(10), "  interval".padEnd(18), "check"].join(" "))
  for (const b of table) {
    const inside = b.n ? (b.predicted >= b.lo && b.predicted <= b.hi ? "inside" : "OUTSIDE") : "-"
    lines.push(
      [
        `  ${b.from.toFixed(1)}–${b.to.toFixed(1)}`.padEnd(14),
        String(b.n).padStart(4),
        fmtNum(b.predicted).padStart(11),
        fmtNum(b.observed).padStart(10),
        `  [${b.lo.toFixed(2)}, ${b.hi.toFixed(2)}]`.padEnd(18),
        inside,
      ].join(" ")
    )
  }
  return lines.join("\n")
}

function fmtNum(x: number): string {
  return Number.isFinite(x) ? x.toFixed(3) : "n/a"
}

/**
 * The constant predictor: the shrunk mean of past ratings for stars and the
 * Krichevsky–Trofimov (add-½) rate of past ≥4★ ratings for P(≥4★). Any model
 * worth shipping must beat it.
 */
export function constantBaseline(): BaselineScorer {
  return (_book, history) => {
    const rs = history.filter((o) => o.kind === "rating").map((o) => (o as { value: number }).value)
    const sum = rs.reduce((s, r) => s + r, 0)
    const rating = (RATING_PRIOR_MEAN * RATING_PRIOR_COUNT + sum) / (RATING_PRIOR_COUNT + rs.length)
    const likes = rs.filter((r) => r >= LIKE_THRESHOLD).length
    return { score: rating, rating, pLike: (likes + 0.5) / (rs.length + 1) }
  }
}

/** Pseudo-observations of the slope prior (slope 0) and of the residual-sd prior; the same 3 as r̄'s shrinkage. */
const CAL_PRIOR_COUNT = RATING_PRIOR_COUNT
/**
 * Prior residual sd (stars) for a recalibrated score: a reader's ratings
 * spread ≈ 0.9–1★ around their mean (Goodreads/MovieLens per-user sd),
 * which is what an uninformative score leaves.
 */
const CAL_PRIOR_SD = 1.0

/**
 * Turns a raw ranking score (e.g. the old 0–100 additive points) into a
 * probabilistic forecast, prequentially, so it can be compared with the
 * model on log-loss, Brier and RMSE as well as nDCG. At each rating it fits,
 * on the past ratings only,
 *
 *   stars = r̄ + b·z,  z = (score − mean past score) / sd past score,
 *   b = Σ zᵢ(rᵢ − r̄) / (Σ zᵢ² + 3)        (ridge = Gaussian prior b ~ 0, 3 pseudo-obs)
 *   σ² = (Σ residual² + 3·1²) / (n + 3)    (shrunk to a 1★ spread)
 *   P(≥4★) = Φ((stars − 3.75) / σ)
 *
 * with r̄ the same shrunk mean rating the model uses. This is Platt's (1999)
 * recalibration of a score with a linear-Gaussian link instead of a
 * logistic one (it matches the model's own probit predictive), fitted
 * online so it never sees the rating it predicts. `score` ranks (nDCG) as is.
 * Call order must be date order (prequential guarantees it).
 */
export function calibratedScoreBaseline(score: (book: BookRecord, ctx: BaselineContext) => number): BaselineScorer {
  const seen = new Map<string, number>()
  return (book, history, ctx) => {
    const s = score(book, ctx)
    const past: { s: number; r: number }[] = []
    for (const o of history) {
      if (o.kind !== "rating") continue
      const ps = seen.get(o.bookId)
      if (ps !== undefined && Number.isFinite(ps)) past.push({ s: ps, r: o.value })
    }
    seen.set(book.id, s)
    const n = past.length
    const rbar = (RATING_PRIOR_MEAN * RATING_PRIOR_COUNT + past.reduce((a, p) => a + p.r, 0)) / (RATING_PRIOR_COUNT + n)
    const smean = n ? past.reduce((a, p) => a + p.s, 0) / n : s
    const ssd = n ? Math.sqrt(past.reduce((a, p) => a + (p.s - smean) ** 2, 0) / n) : 0
    const z = (x: number) => (ssd > 1e-9 ? (x - smean) / ssd : 0)
    let sxy = 0
    let sxx = 0
    for (const p of past) {
      sxy += z(p.s) * (p.r - rbar)
      sxx += z(p.s) ** 2
    }
    const b = sxy / (sxx + CAL_PRIOR_COUNT)
    let ssr = 0
    for (const p of past) ssr += (p.r - rbar - b * z(p.s)) ** 2
    const sigma = Math.sqrt((ssr + CAL_PRIOR_COUNT * CAL_PRIOR_SD ** 2) / (n + CAL_PRIOR_COUNT))
    const rating = rbar + b * (Number.isFinite(s) ? z(s) : 0)
    return { score: Number.isFinite(s) ? s : -Infinity, rating, pLike: normCdf((rating - LIKE_THRESHOLD) / sigma) }
  }
}

const METRIC_ROWS: { key: keyof Metrics; label: string; better: "lower" | "higher" }[] = [
  { key: "logLoss", label: "log-loss (P≥4★)", better: "lower" },
  { key: "brier", label: "Brier (P≥4★)", better: "lower" },
  { key: "rmse", label: "RMSE (stars)", better: "lower" },
  { key: "ndcg10", label: "nDCG@10", better: "higher" },
]

function fmt(iv: Interval | undefined): string {
  if (!iv || !Number.isFinite(iv.value)) return "n/a"
  return `${iv.value.toFixed(3)} [${iv.lo.toFixed(3)}, ${iv.hi.toFixed(3)}]`
}

/**
 * Plain-text table of a report: each metric with its 95% bootstrap interval
 * for the model and the baseline, and the paired model − baseline interval
 * with a verdict only when that interval excludes 0.
 */
export function formatReport(r: EvalReport, baselineName = "baseline"): string {
  if (r.n === 0) return "ratings scored: 0 (nothing to evaluate yet: rate some books first)"
  const lines = [`ratings scored: ${r.n}${r.n < 30 ? " (under ~30: intervals are wide; do not switch rankers on them)" : ""}`]
  lines.push(["metric".padEnd(18), "model".padEnd(28), baselineName.padEnd(28), "model − baseline"].join(" "))
  for (const m of METRIC_ROWS) {
    const d = r.diff?.[m.key]
    let verdict = ""
    if (d && Number.isFinite(d.lo) && Number.isFinite(d.hi)) {
      const modelBetter = m.better === "lower" ? d.hi < 0 : d.lo > 0
      const baseBetter = m.better === "lower" ? d.lo > 0 : d.hi < 0
      verdict = modelBetter ? "  model better" : baseBetter ? `  ${baselineName} better` : "  no clear difference"
    }
    lines.push(
      [m.label.padEnd(18), fmt(r.model[m.key]).padEnd(28), fmt(r.baseline?.[m.key]).padEnd(28), fmt(d) + verdict].join(" ")
    )
  }
  const f = r.frontier
  if (f && f.n) {
    lines.push(
      `frontier ratings: ${f.n}, 4★+ ${f.hits} (hit rate ${(100 * f.hitRate).toFixed(0)}%, 95% ${(100 * f.hitInterval.lo).toFixed(0)}–${(100 * f.hitInterval.hi).toFixed(0)}%); serendipity ${(100 * f.serendipity).toFixed(0)}% of ${f.likes} likes`
    )
  }
  return lines.join("\n")
}
