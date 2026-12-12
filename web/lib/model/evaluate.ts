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
 */
import type { BookRecord } from "../types"
import { fnv1a, mulberry32 } from "./math"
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

/** A competing scorer, e.g. the old additive match score. Sees only past observations. */
export type BaselineScorer = (book: BookRecord, history: Observation[]) => BaselinePrediction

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
}

export interface EvalReport {
  n: number
  steps: PrequentialStep[]
  model: Metrics
  baseline?: Metrics
  /** Paired model − baseline (negative is better for losses, positive for nDCG). */
  diff?: Metrics
}

export interface EvalOptions {
  baseline?: BaselineScorer
  /** Bootstrap resamples (default 1000). */
  resamples?: number
  /** Seed text for the bootstrap PRNG (default "prequential"). */
  seed?: string
  /** nDCG cutoff (default 10). */
  k?: number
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

/** Replays the model and scores each rating before it is applied. */
export function prequential(inp: ModelInputs, opts: EvalOptions = {}): EvalReport {
  const k = opts.k ?? 10
  const byId = new Map(inp.books.map((b) => [b.id, b]))
  const steps: PrequentialStep[] = []
  const history: Observation[] = []
  replayModel(inp, (o, post, _k, vectors) => {
    if (o.kind === "rating") {
      const book = byId.get(o.bookId)
      const x = vectors.get(o.bookId)
      if (book && x) {
        const p = predict(post, x)
        steps.push({
          bookId: o.bookId,
          date: o.date,
          rating: o.value,
          model: p,
          modelStars: post.ratingMean + p.utility,
          baseline: opts.baseline ? opts.baseline(book, history.slice()) : undefined,
        })
      }
    }
    history.push(o)
  })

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
    baseline: base ? pack(baseStats, modelStats.length) : undefined,
    diff: base ? pack(paired, modelStats.length + baseStats.length) : undefined,
  }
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
