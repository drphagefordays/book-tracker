/*
 * Bayesian preference model: one reader, linear utility, Gaussian posterior.
 *
 *   u_b = wᵀx_b   (stars relative to the reader's mean rating)
 *   w ~ N(μ₀, Σ₀), μ₀ from taste.json (sliders = prior), Σ₀ diagonal
 *
 * Every signal is an observation of u (or of u_a − u_b) through a likelihood
 * with its own noise; the posterior is updated one event at a time by
 * assumed-density filtering (Gaussian moment matching through each
 * likelihood: Minka 2001; as in TrueSkill, Herbrich et al. 2007, and
 * Matchbox, Stern et al. 2009). Between events w drifts as a random walk,
 * Σ += q·Δt (Kalman; Glicko's rating-deviation growth; Koren 2009), so old
 * evidence fades at a known rate.
 *
 * Signals (all noise in star units):
 *   rating r           r − r̄ = u + ε,  ε ~ N(0, 0.7²)          Gaussian (exact Kalman step)
 *   triage pass/radar/must  u + ε in (−∞,−0.25] / (−0.25,0.35] / (0.35,∞), ε sd 0.9   ordinal probit
 *   boost              u + ε > 0.2,  ε sd 1.2                   probit
 *   dismiss            u + ε < −0.1, ε sd 1.2                   probit
 *   DNF at progress p  u + ε < 0,    ε sd 1.2 + 1.2·p           probit (quitting late says less
 *                                                               about the premise)
 *   A/B pick a over b  u_a − u_b + ε > 0, ε sd 0.8              Thurstone–Mosteller pairwise probit
 *                                                               (Bradley & Terry 1952; Glickman 1999)
 * Author tier moves are not observations: tier is a feature, so moving an
 * author changes x, and the model learns what tiers are worth.
 *
 * Mirrored in scripts/perihelion/model.py. Change both and regenerate
 * data/fixtures/model_golden.json (see lib/model/README.md).
 */
import type { Author, BookRecord, PairSide, SavedPosterior, TasteData } from "../types"
import {
  type Mat,
  type Vec,
  dot,
  matVec,
  normCdf,
  quad,
  sub,
  truncatedMoments,
  zeros,
} from "./math"
import {
  type AwardBoostOf,
  type FeatureSpace,
  OWN_DECAY,
  buildFeatureSpace,
  featureVector,
  finishedSeries,
} from "./features"

// ---- Configuration (keep identical in model.py) ----------------------------

/** Stars of utility per unit of slider weight above the mean weight. */
export const TAG_SCALE = 0.5
export const RATING_PRIOR_MEAN = 3.8
export const RATING_PRIOR_COUNT = 3
/** Ratings at or above this count as "would rate ≥ 4★" (half-star scale). */
export const LIKE_THRESHOLD = 3.75

export const NOISE = {
  rating: 0.7,
  triage: 0.9,
  signal: 1.2,
  dnfBase: 1.2,
  dnfPerProgress: 1.2,
  pair: 0.8,
}
export const TRIAGE_CUTS = { passBelow: -0.25, mustAbove: 0.35 }
export const BOOST_ABOVE = 0.2
export const DISMISS_BELOW = -0.1

/** Prior sd per feature group. */
export const PRIOR_SD: Record<string, number> = {
  bias: 0.3,
  tag: 0.25,
  tier: 0.3,
  honor: 0.2,
  pedigree: 0.15,
  imprint: 0.1,
  series: 0.3,
  emb: 0.15,
}
/** Prior mean for non-tag features. */
export const PRIOR_MEAN: Record<string, number> = {
  "tier:core": 0.5,
  "tier:watchlist": 0.25,
  "honor:won": 0.3,
  "honor:nominated": 0.15,
  pedigree: 0.15,
  imprint: 0.05,
  "series:continuation": 0.3,
}
/**
 * Random-walk variance per day, as a fraction of the prior variance: after
 * two years without evidence a weight regains one prior variance.
 */
export const DRIFT_PER_DAY = 1 / 730

/** Feature group: the part of the name before ":" (bias, tag, tier, honor, pedigree, imprint, series, emb). */
export function groupOf(name: string): string {
  return name.split(":")[0]
}

// ---- Prior ------------------------------------------------------------------

export function meanTagWeight(taste: TasteData): number {
  const ws = Object.values(taste.tag_weights ?? {}).map((w) => Number(w.weight))
  return ws.length ? ws.reduce((s, w) => s + w, 0) / ws.length : 1
}

export function priorFor(space: FeatureSpace, taste: TasteData): { mean: Vec; variance: Vec } {
  const wbar = meanTagWeight(taste)
  const mean = zeros(space.names.length)
  const variance = zeros(space.names.length)
  space.names.forEach((name, i) => {
    const g = groupOf(name)
    const sd = PRIOR_SD[g] ?? 0.2
    variance[i] = sd * sd
    if (g === "tag") {
      const w = Number(taste.tag_weights[name.slice(4)]?.weight ?? wbar)
      mean[i] = TAG_SCALE * (w - wbar)
    } else {
      mean[i] = PRIOR_MEAN[name] ?? 0
    }
  })
  return { mean, variance }
}

// ---- Events -------------------------------------------------------------------

export type Observation =
  | { kind: "rating"; date: string; bookId: string; value: number }
  | { kind: "triage"; date: string; bookId: string; choice: "pass" | "radar" | "must" }
  | { kind: "boost" | "dismiss"; date: string; bookId: string }
  | { kind: "dnf"; date: string; bookId: string; progress: number }
  | { kind: "pair"; date: string; a: PairSide; b: PairSide; winner: "a" | "b" }

export interface Archetype {
  title: string
  tags: string[]
}

export interface ArchetypePair {
  a: Archetype
  b: Archetype
}

const day = (iso?: string) => (iso && iso.length >= 10 ? iso.slice(0, 10) : undefined)

/**
 * The reader's signals as dated observations. Book state (rating, signal,
 * DNF) is authoritative for what the final answer is; the feedback log
 * supplies dates, tells a calibration answer from a boost or dismiss, and
 * holds A/B picks. One observation per book per signal type, so re-rating
 * or toggling never counts twice.
 */
export function deriveObservations(
  books: BookRecord[],
  taste: TasteData,
  legacyPairs: ArchetypePair[] = []
): Observation[] {
  const fallback = day(taste.updated_at) ?? "1970-01-01"
  const byTitle = new Map<string, BookRecord>()
  for (const b of books) byTitle.set(b.title.toLowerCase(), b)
  const logOf = new Map<string, { action: string; date: string }[]>()
  for (const f of taste.feedback_history ?? []) {
    const b = (f.book_id && books.find((x) => x.id === f.book_id)) || byTitle.get((f.target ?? "").toLowerCase())
    if (!b) continue
    if (!logOf.has(b.id)) logOf.set(b.id, [])
    logOf.get(b.id)!.push({ action: f.action, date: day(f.date) ?? fallback })
  }
  const latest = (id: string, actions: string[]): string | undefined => {
    let best: string | undefined
    for (const e of logOf.get(id) ?? []) if (actions.includes(e.action) && (!best || e.date > best)) best = e.date
    return best
  }

  const out: Observation[] = []
  for (const b of books) {
    if ((b.rating ?? 0) > 0) {
      out.push({
        kind: "rating",
        bookId: b.id,
        value: Number(b.rating),
        date: latest(b.id, ["rate", "catalog"]) ?? day(b.read_date) ?? fallback,
      })
    }
    const sig = b.user_signal
    if (sig === "liked") {
      const cal = latest(b.id, ["calibrate-must"])
      out.push(
        cal
          ? { kind: "triage", bookId: b.id, choice: "must", date: cal }
          : { kind: "boost", bookId: b.id, date: latest(b.id, ["boost"]) ?? fallback }
      )
    } else if (sig === "dismissed") {
      const cal = latest(b.id, ["calibrate-pass"])
      out.push(
        cal
          ? { kind: "triage", bookId: b.id, choice: "pass", date: cal }
          : { kind: "dismiss", bookId: b.id, date: latest(b.id, ["dismiss"]) ?? fallback }
      )
    } else if (sig === "seen" && b.reading_status !== "read" && b.reading_status !== "dnf" && !(b.rating ?? 0)) {
      out.push({
        kind: "triage",
        bookId: b.id,
        choice: "radar",
        date: latest(b.id, ["calibrate-radar"]) ?? fallback,
      })
    }
    if (b.reading_status === "dnf") {
      const progress =
        b.pages && b.current_page ? Math.max(0, Math.min(1, b.current_page / b.pages)) : 0.3
      out.push({
        kind: "dnf",
        bookId: b.id,
        progress,
        date: day(b.dnf_date) ?? latest(b.id, ["dnf"]) ?? fallback,
      })
    }
  }

  for (const f of taste.feedback_history ?? []) {
    if (f.action !== "matchup") continue
    const date = day(f.date) ?? fallback
    if (f.pair) {
      out.push({ kind: "pair", date, a: f.pair.a, b: f.pair.b, winner: f.pair.winner })
      continue
    }
    // Legacy entries only name the winner (target).
    const m = legacyPairs.find((p) => p.a.title === f.target || p.b.title === f.target)
    if (m) {
      out.push({
        kind: "pair",
        date,
        a: { title: m.a.title, tags: m.a.tags },
        b: { title: m.b.title, tags: m.b.tags },
        winner: m.a.title === f.target ? "a" : "b",
      })
    }
  }

  const rank: Record<string, number> = { rating: 0, triage: 1, boost: 2, dismiss: 3, dnf: 4, pair: 5 }
  const key = (o: Observation) => ("bookId" in o ? o.bookId : `${o.a.title}|${o.b.title}`)
  return out.sort(
    (x, y) => x.date.localeCompare(y.date) || rank[x.kind] - rank[y.kind] || key(x).localeCompare(key(y))
  )
}

// ---- Updates --------------------------------------------------------------------

export interface Posterior {
  space: FeatureSpace
  mean: Vec
  cov: Mat
  priorVariance: Vec
  ratingMean: number
  asOf: string
  events: number
}

/**
 * Condition on y = aᵀw + ε, ε ~ N(0, s²), with y in [lo, hi] (probit, ±∞ ends)
 * or y observed exactly when lo === hi (Gaussian). Rank-one ADF update in place.
 */
export function updateLinear(post: Posterior, a: Vec, s: number, lo: number, hi: number): void {
  const Sa = matVec(post.cov, a)
  const v = dot(a, Sa)
  if (v <= 1e-12) return
  const m = dot(a, post.mean)
  const S2 = v + s * s
  let ez: number
  let vz: number
  if (lo === hi) {
    ez = m + (v / S2) * (lo - m)
    vz = v - (v * v) / S2
  } else {
    const t = truncatedMoments(m, Math.sqrt(S2), lo, hi)
    ez = m + (v / S2) * (t.mean - m)
    vz = v - (v / S2) * (v / S2) * (S2 - t.variance)
  }
  const shift = (ez - m) / v
  const shrink = (v - vz) / (v * v)
  const n = a.length
  for (let i = 0; i < n; i++) post.mean[i] += Sa[i] * shift
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) post.cov[i][j] -= shrink * Sa[i] * Sa[j]
  }
}

function daysBetween(a: string, b: string): number {
  const ta = Date.parse(`${a}T00:00:00Z`)
  const tb = Date.parse(`${b}T00:00:00Z`)
  if (Number.isNaN(ta) || Number.isNaN(tb)) return 0
  return Math.max(0, Math.round((tb - ta) / 86_400_000))
}

export function drift(post: Posterior, toDate: string): void {
  if (post.asOf === "1970-01-01") {
    post.asOf = toDate
    return
  }
  const d = daysBetween(post.asOf, toDate)
  if (d > 0) {
    for (let i = 0; i < post.cov.length; i++) post.cov[i][i] += post.priorVariance[i] * DRIFT_PER_DAY * d
  }
  if (toDate > post.asOf) post.asOf = toDate
}

export function ratingMeanOf(values: number[]): number {
  const s = values.reduce((acc, r) => acc + r, 0)
  return (RATING_PRIOR_MEAN * RATING_PRIOR_COUNT + s) / (RATING_PRIOR_COUNT + values.length)
}

export interface ModelInputs {
  books: BookRecord[]
  authors: Author[]
  taste: TasteData
  awardBoostOf: AwardBoostOf
  /** Archetype pairs for legacy A/B log entries that only name the winner. */
  legacyPairs?: ArchetypePair[]
  /** Replay only events on or before this ISO date (taste drift). */
  until?: string
  /** Drift the covariance forward to this date after the last event. */
  today?: string
}

export interface Model {
  post: Posterior
  vectors: Map<string, Vec>
  observations: Observation[]
  featuresOf: (book: BookRecord) => Vec
  sideVector: (side: PairSide) => Vec
}

export function buildModel(inp: ModelInputs): Model {
  const space = buildFeatureSpace(inp.taste, inp.books)
  const readSeries = finishedSeries(inp.books)
  const featuresOf = (b: BookRecord) =>
    featureVector(b, space, inp.authors, inp.taste, inp.awardBoostOf, readSeries)
  const vectors = new Map<string, Vec>()
  for (const b of inp.books) vectors.set(b.id, featuresOf(b))

  const sideVector = (side: PairSide): Vec => {
    const v = side.book_id ? vectors.get(side.book_id) : undefined
    if (v) return v
    const x = zeros(space.names.length)
    x[space.index.bias] = 1
    ;(side.tags ?? []).forEach((t, i) => {
      const j = space.index[`tag:${t}`]
      if (j !== undefined) x[j] = Math.max(x[j], Math.pow(OWN_DECAY, i))
    })
    return x
  }

  const all = deriveObservations(inp.books, inp.taste, inp.legacyPairs ?? [])
  const observations = inp.until ? all.filter((o) => o.date <= inp.until!) : all
  const prior = priorFor(space, inp.taste)
  const post: Posterior = {
    space,
    mean: prior.mean.slice(),
    cov: prior.variance.map((x, i) => prior.variance.map((_, j) => (i === j ? x : 0))),
    priorVariance: prior.variance,
    ratingMean: ratingMeanOf(
      observations.filter((o) => o.kind === "rating").map((o) => (o as { value: number }).value)
    ),
    asOf: "1970-01-01",
    events: 0,
  }

  for (const o of observations) {
    drift(post, o.date)
    applyObservation(post, o, vectors, sideVector)
    post.events++
  }
  if (inp.today) drift(post, inp.today)
  return { post, vectors, observations, featuresOf, sideVector }
}

export function applyObservation(
  post: Posterior,
  o: Observation,
  vectors: Map<string, Vec>,
  sideVector: (s: PairSide) => Vec
): void {
  if (o.kind === "pair") {
    const xa = sideVector(o.a)
    const xb = sideVector(o.b)
    const d = o.winner === "a" ? sub(xa, xb) : sub(xb, xa)
    updateLinear(post, d, NOISE.pair, 0, Infinity)
    return
  }
  const x = vectors.get(o.bookId)
  if (!x) return
  switch (o.kind) {
    case "rating": {
      const y = o.value - post.ratingMean
      updateLinear(post, x, NOISE.rating, y, y)
      break
    }
    case "triage":
      if (o.choice === "pass") updateLinear(post, x, NOISE.triage, -Infinity, TRIAGE_CUTS.passBelow)
      else if (o.choice === "must") updateLinear(post, x, NOISE.triage, TRIAGE_CUTS.mustAbove, Infinity)
      else updateLinear(post, x, NOISE.triage, TRIAGE_CUTS.passBelow, TRIAGE_CUTS.mustAbove)
      break
    case "boost":
      updateLinear(post, x, NOISE.signal, BOOST_ABOVE, Infinity)
      break
    case "dismiss":
      updateLinear(post, x, NOISE.signal, -Infinity, DISMISS_BELOW)
      break
    case "dnf":
      updateLinear(post, x, NOISE.dnfBase + NOISE.dnfPerProgress * o.progress, -Infinity, 0)
      break
  }
}

// ---- Prediction --------------------------------------------------------------------

export interface Prediction {
  /** Posterior mean utility (stars relative to your mean). */
  utility: number
  /** Posterior variance of the utility (model uncertainty only). */
  utilityVar: number
  /** Expected stars, clamped to 0.5–5. */
  rating: number
  /** Predictive sd of the rating (model + rating noise). */
  sd: number
  /** P(you'd rate it ≥ 4★). */
  pLike: number
}

export function predict(post: Posterior, x: Vec): Prediction {
  const m = dot(post.mean, x)
  const v = Math.max(0, quad(post.cov, x))
  const sd = Math.sqrt(v + NOISE.rating * NOISE.rating)
  const raw = post.ratingMean + m
  return {
    utility: m,
    utilityVar: v,
    rating: Math.max(0.5, Math.min(5, raw)),
    sd,
    pLike: normCdf((raw - LIKE_THRESHOLD) / sd),
  }
}

/** μᵢxᵢ summed by feature group: why the model expects what it expects. */
export function contributions(post: Posterior, x: Vec): Record<string, number> {
  const out: Record<string, number> = {}
  post.space.names.forEach((name, i) => {
    const g = groupOf(name)
    out[g] = (out[g] ?? 0) + post.mean[i] * x[i]
  })
  return out
}

/** Posterior tag means and sds back on the 0.2–2.0 slider scale (for the radar). */
export function tagWeightView(
  post: Posterior,
  taste: TasteData
): Record<string, { weight: number; sd: number }> {
  const wbar = meanTagWeight(taste)
  const out: Record<string, { weight: number; sd: number }> = {}
  for (const t of post.space.tags) {
    const i = post.space.index[`tag:${t}`]
    const w = wbar + post.mean[i] / TAG_SCALE
    out[t] = {
      weight: Math.round(Math.max(0.2, Math.min(2, w)) * 100) / 100,
      sd: Math.round((Math.sqrt(post.cov[i][i]) / TAG_SCALE) * 1000) / 1000,
    }
  }
  return out
}

export function savePosterior(post: Posterior): SavedPosterior {
  const r = (x: number) => Math.round(x * 1e6) / 1e6
  return {
    features: post.space.names.slice(),
    mean: post.mean.map(r),
    cov: post.cov.map((row) => row.map(r)),
    rating_mean: r(post.ratingMean),
    as_of: post.asOf,
    events: post.events,
  }
}
