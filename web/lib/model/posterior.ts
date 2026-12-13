/*
 * Bayesian preference model: one reader, linear utility, Gaussian posterior.
 *
 *   u_b = wᵀx_b   (stars relative to the reader's mean rating r̄)
 *   w ~ N(μ₀, Σ₀), μ₀ from the slider weights in taste.json (sliders = prior), Σ₀ diagonal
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
 *   rating r           r − r̄ = u + ε,  ε ~ N(0, 0.8²)          Gaussian (exact Kalman step)
 *   triage pass/radar/must  u + ε in (−∞,−0.25] / (−0.25,0.35] / (0.35,∞), ε sd 1.0   ordinal probit
 *   boost              u + ε > 0.2,  ε sd 1.2                   probit
 *   dismiss            u + ε < −0.1, ε sd 1.2                   probit
 *   DNF at progress p  u + ε < 0,    ε sd 1.2 + 1.2·p           probit (quitting late says less
 *                                                               about the premise)
 *   A/B pick a over b  u_a − u_b + ε > 0, ε sd pairNoiseSd(k)   Thurstone–Mosteller pairwise probit
 *                      = √(0.8² + k·0.53²), k = sides that are    (Bradley & Terry 1952; Glickman 1999)
 *                      catalogue books (each carries its own
 *                      unexplained appeal; archetypes do not)
 * Author tier moves are not observations: tier is a feature, so moving an
 * author changes x, and the model learns what tiers are worth.
 *
 * r̄ is causal: the shrunk mean of the ratings replayed so far. When it moves,
 * the bias weight moves the other way (x_bias = 1 for every book), so
 * predicted stars r̄ + μᵀx are unchanged and only the probit thresholds,
 * which are relative to r̄, follow the reader's mean. The filter therefore
 * never sees the future: its state after event k equals a replay of events
 * 1…k (needed for prequential evaluation, evaluate.ts).
 *
 * Mirrored in scripts/perihelion/model.py. Change both and regenerate
 * data/fixtures/model_golden.json (UPDATE_GOLDEN=1 npx vitest run lib/model/golden.test.ts).
 */
import type { Author, BookRecord, FeedbackEntry, PairSide, SavedPosterior, TasteData } from "../types"
import { type Mat, type Vec, dot, fnv1a, logDet, matVec, normCdf, quad, sub, truncatedMoments, zeros } from "./math"
import { LEGACY_PAIRS } from "./archetypes"
import { type ResolvedTheme, resolveThemes } from "./themes"
import type { ThemesData } from "../types"
import {
  type AwardBoostOf,
  type FeatureSpace,
  OWN_DECAY,
  buildFeatureSpace,
  featureVector,
  finishedSeries,
} from "./features"

// ---- Configuration (keep identical in model.py) ----------------------------

/**
 * Stars of utility per unit of slider weight above the reference weight
 * (`referenceTagWeight`: the mean slider over the base vocabulary). Sliders
 * span 0.2–2.0 around ~1, so a favourite (2.0) or disliked (0.2) subgenre
 * starts at about ±0.5★ for a book's leading tag: a book entirely in your
 * favourite subgenres starts ~1★ above your mean, about one per-reader
 * rating sd (Goodreads/MovieLens readers' ratings have sd ≈ 0.9–1★).
 */
export const TAG_SCALE = 0.5
/** Genre-fiction average on Goodreads is ≈ 3.8–3.9★; 3 pseudo-ratings of shrinkage. */
export const RATING_PRIOR_MEAN = 3.8
export const RATING_PRIOR_COUNT = 3
/** Ratings at or above this count as "would rate ≥ 4★" (half-star scale: 3.75 rounds to 4). */
export const LIKE_THRESHOLD = 3.75

/*
 * Noise sds, in stars. Each must cover the reader's inconsistency and the
 * part of a book's appeal that ~20–40 content features cannot explain.
 *  rating 0.8: re-rating the same item differs by RMSE ≈ 0.6★ on a 5-point
 *    scale (Amatriain, Pujol & Oliver 2009, "I like it… I like it not",
 *    UMAP), and a content model leaves roughly 70% of a reader's ~0.95★
 *    rating sd unexplained; √0.7·0.95 ≈ 0.8. (Was 0.7: too confident, so
 *    pLike was overconfident before any data.) The two parts are split
 *    below: RATING_INCONSISTENCY (the reader) and BOOK_RESIDUAL (the book).
 *  triage 1.0: a forecast of enjoyment from a blurb is noisier than a rating
 *    after reading (affective forecasting errors: Wilson & Gilbert 2005), so
 *    it must exceed the rating noise.
 *  signal 1.2: boost/dismiss are casual one-tap reactions, weaker still.
 *  dnf 1.2 + 1.2·p: an early quit is about the premise (the features); a
 *    late quit is mostly about this book's execution (the residual).
 *  pair 0.8: difference of two judgments, each ~0.55★ (√2·0.55 ≈ 0.8). This
 *    is the whole noise only when both sides are archetypes (pure feature
 *    vectors); a side that is a catalogue book adds that book's residual,
 *    see pairNoiseSd.
 */
export const NOISE = {
  rating: 0.8,
  triage: 1.0,
  signal: 1.2,
  dnfBase: 1.2,
  dnfPerProgress: 1.2,
  pair: 0.8,
}
/**
 * Rating noise split into its two sources (variances add, as in a
 * random-effects model: rating = r̄ + wᵀx + δ_book + ε_reader):
 *   RATING_INCONSISTENCY 0.6★  the same reader re-rating the same item
 *                               (test–retest RMSE ≈ 0.6★, Amatriain et al. 2009);
 *   BOOK_RESIDUAL √(0.8² − 0.6²) = √0.28 ≈ 0.53★  the book's own appeal that the
 *                               content features miss, the same every time the
 *                               book is judged.
 * The residual δ_book is what makes a rating and an A/B answer about the
 * same book correlated: both see δ_book. The model integrates δ out per
 * observation (treats it as independent noise), which is exact for one
 * observation per book and double-counts for two. Hence pairNoiseSd adds
 * δ's variance for every book side, and deriveObservations drops duels
 * between two rated books whose ratings already order them.
 */
export const RATING_INCONSISTENCY = 0.6
export const BOOK_RESIDUAL = Math.sqrt(NOISE.rating * NOISE.rating - RATING_INCONSISTENCY * RATING_INCONSISTENCY)

/**
 * Noise sd of an A/B answer with `bookSides` (0, 1 or 2) sides that are
 * catalogue books: u_a − u_b + δ_a − δ_b + ε, so the variance is
 * NOISE.pair² + bookSides·BOOK_RESIDUAL² (0.8, 0.96 and 1.10★). Archetype
 * sides are pure feature vectors (δ = 0). Thurstone's Case V with an item
 * random effect (Thurstone 1927; the item-specific variance of Case III).
 */
export function pairNoiseSd(bookSides: number): number {
  const k = Math.max(0, Math.min(2, Math.floor(bookSides)))
  return Math.sqrt(NOISE.pair * NOISE.pair + k * BOOK_RESIDUAL * BOOK_RESIDUAL)
}

/** Triage thresholds on u: pass ≈ below 3.55★, must ≈ above 4.15★ when r̄ = 3.8. */
export const TRIAGE_CUTS = { passBelow: -0.25, mustAbove: 0.35 }
/** A boost says "above my average"; a dismiss only "not quite for me". */
export const BOOST_ABOVE = 0.2
export const DISMISS_BELOW = -0.1
/** Progress assumed for a DNF without page data (no data; a third in is a guess). */
export const DNF_DEFAULT_PROGRESS = 0.3

/**
 * Prior sd per feature group (stars per unit feature).
 *
 * theme 0.15: a child theme (lib/model/themes.ts) is a deviation δ from its
 * parent subgenre, prior N(0, 0.15²): hierarchical shrinkage (Gelman & Hill
 * 2007, ch. 12–13), where the within-group sd is smaller than the
 * between-group sd (tag 0.25), because "solarpunk" is a kind of climate SF
 * and should start where climate SF is. 0.15 lets a fully-present child
 * (x = 1) sit about ±0.3★ (2 sd) from its parent before evidence, a little
 * over one half-star rating step: closely related themes can differ, but not
 * by as much as unrelated subgenres. Same scale as the embedding dims (also
 * fine-grained content). Thin data: one rating moves δ by at most
 * 0.15²/(0.15² + 0.8²) ≈ 3% of its residual, so a child needs ~25+ rated
 * books before its own evidence outweighs the prior; until then it mostly
 * adds honest uncertainty (exploration), not a different mean.
 */
export const PRIOR_SD: Record<string, number> = {
  bias: 0.3,
  tag: 0.25,
  theme: 0.15,
  tier: 0.3,
  honor: 0.2,
  pedigree: 0.15,
  imprint: 0.1,
  series: 0.3,
  emb: 0.15,
  // J7: an author's deviation from their tier's average, in stars. 0.3: about
  // a half-star step between two authors at ±1 sd, the smallest difference a
  // reader expresses, before any of their books is rated.
  author: 0.3,
}
/**
 * Prior mean for non-tag features (stars per unit feature; honor features
 * are boost/12, so a Hugo winner has x = 1). Hugo/Nebula winners average
 * roughly 0.2–0.3★ above genre on Goodreads, hence honor:won 0.3;
 * continuing a series you finished is selected for liking it (+0.3); tiers
 * encode the reader's own author picks, the strongest prior signal.
 */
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
/**
 * An update may shrink the variance along a by at most this factor
 * (vz ≥ VZ_FLOOR·v), which keeps Σ − k·Σaaᵀ Σ positive-definite (it is
 * PD iff vz > 0). Never binds for real noise levels (needs aᵀΣa ≳ 10⁶·s²).
 */
export const VZ_FLOOR = 1e-6
/** Diagonal variance floor (stars²), against round-off only. */
export const DIAG_FLOOR = 1e-12

/** Feature group: the part of the name before ":" (bias, tag, tier, honor, pedigree, imprint, series, emb). */
export function groupOf(name: string): string {
  return name.split(":")[0]
}

// ---- Prior ------------------------------------------------------------------

/**
 * Feedback actions whose `deltas` are slider edits, i.e. part of the prior.
 * Before the model, every other action (rate, boost, dismiss, calibrate-*,
 * matchup, dnf, author moves…) also nudged tag_weights and logged the nudge
 * in `deltas`. Those events are now replayed as likelihoods, so their nudges
 * are taken back out of the prior; otherwise each old event counts twice.
 */
export const SLIDER_ACTIONS = ["tune"]

/** JS Math.round (half up), written out so model.py can mirror it exactly. */
function round6(x: number): number {
  return Math.round(x * 1e6) / 1e6
}

/** The reader's slider weights: tag_weights minus legacy event nudges, clamped to 0.2–2.0. */
export function sliderWeights(taste: TasteData): Record<string, number> {
  const w: Record<string, number> = {}
  for (const [k, v] of Object.entries(taste.tag_weights ?? {})) w[k] = Number(v.weight)
  for (const f of taste.feedback_history ?? []) {
    if (!f.deltas || SLIDER_ACTIONS.includes(f.action)) continue
    for (const [k, d] of Object.entries(f.deltas)) if (k in w) w[k] -= Number(d)
  }
  for (const k of Object.keys(w)) w[k] = Math.max(0.2, Math.min(2, round6(w[k])))
  return w
}

/**
 * The base subgenre vocabulary (the 11 subgenres Perihelion ships with, as in
 * data/taste.json and lib/subgenres.ts). Only these define the reference
 * slider weight; custom themes the reader adds are measured against it but
 * never move it.
 */
export const BASE_TAGS = [
  "alien-biology-uplift",
  "climate-sf",
  "cosmology",
  "cozy-humanist-sf",
  "first-contact",
  "hard-sf",
  "near-future-tech",
  "political-imperial-sf",
  "post-human-ai",
  "space-opera",
  "speculative-history",
]
/** Neutral slider weight (the old additive score's ×1 multiplier): the reference when no base tag is present. */
export const NEUTRAL_TAG_WEIGHT = 1

/**
 * The slider weight that means "average for you" (prior tag mean 0):
 * the mean slider over the base vocabulary present in tag_weights, or
 * NEUTRAL_TAG_WEIGHT when none is.
 *
 * Why not the mean over every tag (the old rule)? Utility is relative to
 * the reader's mean rating, so sliders are read relative to one another,
 * which mean-centring does. But a mean over all tags moves whenever a tag is
 * added or removed: adding a custom theme at 1.25 shifted every other tag's
 * prior by TAG_SCALE·(1.25 − w̄)/(n + 1) and re-scored every book that does
 * not carry the new tag, and it changed the prior under every past event.
 * Centring on a fixed vocabulary keeps the relative reading of the sliders
 * (tuning a base slider still recentres, as before) and makes a tag's
 * existence irrelevant to the others' priors. For data whose tags are all
 * base tags (the shipped catalogue, the golden fixture) nothing changes.
 */
export function referenceTagWeight(taste: TasteData): number {
  const w = sliderWeights(taste)
  const base = BASE_TAGS.filter((t) => t in w)
  return base.length ? base.reduce((s, t) => s + w[t], 0) / base.length : NEUTRAL_TAG_WEIGHT
}

/** @deprecated Same as referenceTagWeight (kept for callers of the old name). */
export function meanTagWeight(taste: TasteData): number {
  return referenceTagWeight(taste)
}

export function priorFor(space: FeatureSpace, taste: TasteData): { mean: Vec; variance: Vec } {
  const weights = sliderWeights(taste)
  const wbar = referenceTagWeight(taste)
  const mean = zeros(space.names.length)
  const variance = zeros(space.names.length)
  space.names.forEach((name, i) => {
    const g = groupOf(name)
    const sd = PRIOR_SD[g] ?? 0.2
    variance[i] = sd * sd
    if (g === "tag") {
      const w = weights[name.slice(4)] ?? wbar
      mean[i] = TAG_SCALE * (w - wbar)
    } else {
      mean[i] = PRIOR_MEAN[name] ?? 0
    }
  })
  return { mean, variance }
}

/**
 * Plan J14 (David's idea: "something predictive that estimates, from themes,
 * how a title fits; below it, themes similar to what you've rated but not yet
 * rated"). The tag weights get a correlated prior instead of independent ones:
 *
 *   Cov(w_g, w_h) = σ_g σ_h R_gh,   R = (1 − κ)I + κ(O + D)
 *
 * O_gh = Σ_b x_bg x_bh / √((Σ_b x_bg² + m)(Σ_b x_bh² + m)) is the cosine of
 * the two tags' columns over the catalogue's feature vectors, each column
 * augmented with √m in a coordinate of its own (m pseudo-books carrying the
 * tag alone). That makes O a Gram matrix (positive semi-definite) and shrinks
 * the similarity of rarely seen tags toward 0; D = diag(1 − O_gg) ≥ 0 sets
 * R's diagonal back to 1, so each tag keeps its prior variance σ². R is a
 * convex combination of PSD matrices, hence PSD; the posterior stays a proper
 * Gaussian and every update in this file is unchanged.
 *
 * This is a Gaussian-process prior over genres with a co-occurrence kernel
 * (Rasmussen & Williams 2006, ch. 2; multi-task form: Bonilla, Chai &
 * Williams 2008, NeurIPS). Effect: a rating on a hard-SF book now moves the
 * belief about cosmology in proportion to how often the two go together, so
 * an unrated but adjacent genre gets a borrowed prediction with wide error
 * bars, which is what the stretch lane and exploration should look at.
 *
 * κ = 0.5: two tags that always co-occur share half their prior variance;
 * the rest stays free, so a genre can still part ways with its neighbour
 * once rated. m = 2: a pair seen together on one book (and nowhere else)
 * gets O = 1/3, i.e. ρ = κ/3 ≈ 0.17, a weak link that real co-occurrence
 * strengthens.
 */
export const TAG_KERNEL_WEIGHT = 0.5
export const TAG_KERNEL_PSEUDO = 2

/** Full prior covariance: diagonal, plus the tag-tag block of the co-occurrence kernel (J14). */
export function priorCovariance(space: FeatureSpace, variance: Vec, vectors: Iterable<Vec>): number[][] {
  const cov = variance.map((x, i) => variance.map((_, j) => (i === j ? x : 0)))
  const tagIdx = space.names.map((name, i) => (groupOf(name) === "tag" ? i : -1)).filter((i) => i >= 0)
  if (tagIdx.length < 2 || TAG_KERNEL_WEIGHT <= 0) return cov
  const k = tagIdx.length
  const cross = Array.from({ length: k }, () => new Array<number>(k).fill(0))
  for (const x of vectors) {
    for (let a = 0; a < k; a++) {
      const xa = x[tagIdx[a]] ?? 0
      if (xa === 0) continue
      for (let b = a; b < k; b++) {
        const xb = x[tagIdx[b]] ?? 0
        if (xb !== 0) cross[a][b] += xa * xb
      }
    }
  }
  for (let a = 0; a < k; a++) {
    for (let b = a + 1; b < k; b++) {
      if (cross[a][b] === 0) continue
      const o = cross[a][b] / Math.sqrt((cross[a][a] + TAG_KERNEL_PSEUDO) * (cross[b][b] + TAG_KERNEL_PSEUDO))
      const i = tagIdx[a]
      const j = tagIdx[b]
      const c = TAG_KERNEL_WEIGHT * o * Math.sqrt(variance[i] * variance[j])
      cov[i][j] = c
      cov[j][i] = c
    }
  }
  return cov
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

/** Code-unit string order (not localeCompare), identical in model.py for ASCII ids. */
function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

interface LogHit {
  date: string
  /** Position in feedback_history; entries are prepended, so lower = newer on the same day. */
  idx: number
}

function newer(x: LogHit | undefined, y: LogHit | undefined): boolean {
  if (!x) return false
  if (!y) return true
  return x.date > y.date || (x.date === y.date && x.idx < y.idx)
}

/** The loser's title for a legacy A/B entry: the "matchup-soften" entry logged with it. */
function legacyLoser(log: FeedbackEntry[], i: number): string | undefined {
  for (const j of [i - 1, i + 1]) {
    const g = log[j]
    if (g && g.action === "matchup-soften" && day(g.date) === day(log[i].date)) return g.target
  }
  return undefined
}

/**
 * The reader's signals as dated observations. Book state (rating, signal,
 * DNF) is authoritative for what the final answer is; the feedback log
 * supplies dates, tells a calibration answer from a boost or dismiss (the
 * newer of the two wins), and holds A/B picks.
 *
 * One observation per book: an outcome (rating, else DNF) supersedes
 * pre-read reactions (triage, boost, dismiss). Both would observe the same
 * book's unexplained appeal, which the model treats as independent noise,
 * so counting a "must" and then a 5★ rating of the same book would count
 * that book's residual twice. Re-rating or toggling never counts twice.
 *
 * For the same reason an A/B answer between two catalogue books that are
 * both rated, with different ratings, is dropped: the ratings already order
 * the pair and the answer mostly re-observes the same two residuals δ_a, δ_b
 * (see BOOK_RESIDUAL). With equal ratings the answer breaks a tie the
 * ratings cannot (half-star rounding hides up to ±0.25★), and with an
 * unrated side it is the only evidence on that side's residual, so both
 * are kept (with the book-side noise of pairNoiseSd).
 */
export function deriveObservations(
  books: BookRecord[],
  taste: TasteData,
  legacyPairs: ArchetypePair[] = []
): Observation[] {
  const fallback = day(taste.updated_at) ?? "1970-01-01"
  const log = taste.feedback_history ?? []
  const byId = new Map<string, BookRecord>()
  const byTitle = new Map<string, BookRecord>()
  for (const b of books) {
    byId.set(b.id, b)
    const t = b.title.toLowerCase()
    if (!byTitle.has(t)) byTitle.set(t, b)
  }
  const logOf = new Map<string, { action: string; hit: LogHit }[]>()
  log.forEach((f, idx) => {
    const b = (f.book_id ? byId.get(f.book_id) : undefined) ?? byTitle.get((f.target ?? "").toLowerCase())
    if (!b) return
    if (!logOf.has(b.id)) logOf.set(b.id, [])
    logOf.get(b.id)!.push({ action: f.action, hit: { date: day(f.date) ?? fallback, idx } })
  })
  const latest = (id: string, actions: string[]): LogHit | undefined => {
    let best: LogHit | undefined
    for (const e of logOf.get(id) ?? []) if (actions.includes(e.action) && newer(e.hit, best)) best = e.hit
    return best
  }

  const out: Observation[] = []
  for (const b of books) {
    if ((b.rating ?? 0) > 0) {
      out.push({
        kind: "rating",
        bookId: b.id,
        value: Number(b.rating),
        date: latest(b.id, ["rate", "catalog"])?.date ?? day(b.read_date) ?? fallback,
      })
      continue
    }
    if (b.reading_status === "dnf") {
      const progress =
        b.pages && b.current_page ? Math.max(0, Math.min(1, b.current_page / b.pages)) : DNF_DEFAULT_PROGRESS
      out.push({
        kind: "dnf",
        bookId: b.id,
        progress,
        date: day(b.dnf_date ?? undefined) ?? latest(b.id, ["dnf"])?.date ?? fallback,
      })
      continue
    }
    const sig = b.user_signal
    if (sig === "liked") {
      const cal = latest(b.id, ["calibrate-must"])
      const boost = latest(b.id, ["boost"])
      out.push(
        cal && !newer(boost, cal)
          ? { kind: "triage", bookId: b.id, choice: "must", date: cal.date }
          : { kind: "boost", bookId: b.id, date: boost?.date ?? fallback }
      )
    } else if (sig === "dismissed") {
      const cal = latest(b.id, ["calibrate-pass"])
      const dismiss = latest(b.id, ["dismiss"])
      out.push(
        cal && !newer(dismiss, cal)
          ? { kind: "triage", bookId: b.id, choice: "pass", date: cal.date }
          : { kind: "dismiss", bookId: b.id, date: dismiss?.date ?? fallback }
      )
    } else if (sig === "seen" && b.reading_status !== "read") {
      // "seen" on a read book is the calibration deck's "already read", not an answer.
      out.push({
        kind: "triage",
        bookId: b.id,
        choice: "radar",
        date: latest(b.id, ["calibrate-radar"])?.date ?? fallback,
      })
    }
  }

  const ratingOf = (side: PairSide): number => {
    const b = side.book_id ? byId.get(side.book_id) : undefined
    return b ? Number(b.rating ?? 0) : 0
  }
  log.forEach((f, i) => {
    if (f.action !== "matchup") return
    const date = day(f.date) ?? fallback
    if (f.pair) {
      const ra = ratingOf(f.pair.a)
      const rb = ratingOf(f.pair.b)
      if (ra > 0 && rb > 0 && ra !== rb) return
      out.push({ kind: "pair", date, a: f.pair.a, b: f.pair.b, winner: f.pair.winner })
      return
    }
    // Legacy entries name only the winner (target); the soften entry logged
    // with it names the loser, which pins the pair when titles repeat.
    const loser = legacyLoser(log, i)
    const m = legacyPairs.find(
      (p) =>
        (p.a.title === f.target && (loser === undefined || p.b.title === loser)) ||
        (p.b.title === f.target && (loser === undefined || p.a.title === loser))
    )
    if (m) {
      out.push({
        kind: "pair",
        date,
        a: { title: m.a.title, tags: m.a.tags },
        b: { title: m.b.title, tags: m.b.tags },
        winner: m.a.title === f.target ? "a" : "b",
      })
    }
  })

  const rank: Record<string, number> = { rating: 0, triage: 1, boost: 2, dismiss: 3, dnf: 4, pair: 5 }
  const key = (o: Observation) => ("bookId" in o ? o.bookId : `${o.a.title}|${o.b.title}|${o.winner}`)
  return out.sort((x, y) => cmp(x.date, y.date) || rank[x.kind] - rank[y.kind] || cmp(key(x), key(y)))
}

// ---- Updates --------------------------------------------------------------------

export interface Posterior {
  space: FeatureSpace
  mean: Vec
  cov: Mat
  priorVariance: Vec
  /** r̄: shrunk mean of the ratings replayed so far. */
  ratingMean: number
  ratingSum: number
  ratingCount: number
  asOf: string
  events: number
  /** fingerprint() of the inputs this posterior was replayed from (savePosterior writes it). */
  fingerprint?: string
  /**
   * log det of the prior covariance's tag block (J14: the tag prior is
   * correlated, so this is less than Σ log σ²). calibration.certainty
   * measures shrinkage against it; absent → Σ log priorVariance.
   */
  priorTagLogDet?: number
}

/** log det of the tag block of a covariance matrix (tags in space.tags order). */
export function tagBlockLogDet(space: FeatureSpace, cov: Mat): number {
  const idx = space.tags.map((t) => space.index[`tag:${t}`]).filter((i) => i !== undefined)
  return logDet(idx.map((i) => idx.map((j) => cov[i][j])))
}

/**
 * Condition on y = aᵀw + ε, ε ~ N(0, s²), with y in [lo, hi] (probit, ±∞ ends)
 * or y observed exactly when lo === hi (Gaussian). Rank-one ADF update in place:
 * with z = aᵀw ~ N(m, v), the matched posterior of z is N(ez, vz), and w
 * moves along Σa (Minka 2001, ch. 3; the same step as TrueSkill's v/w functions).
 * Numerics: the downdate is written symmetrically (one product per pair
 * i ≤ j, mirrored), vz is floored at VZ_FLOOR·v so Σ stays positive-definite,
 * and non-finite inputs leave the posterior untouched.
 */
export function updateLinear(post: Posterior, a: Vec, s: number, lo: number, hi: number): void {
  const Sa = matVec(post.cov, a)
  const v = dot(a, Sa)
  if (!(v > 1e-12) || !Number.isFinite(v)) return
  const m = dot(a, post.mean)
  if (!Number.isFinite(m)) return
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
  if (!Number.isFinite(ez) || !Number.isFinite(vz)) return
  vz = Math.max(vz, VZ_FLOOR * v)
  const shift = (ez - m) / v
  const shrink = (v - vz) / (v * v)
  const n = a.length
  for (let i = 0; i < n; i++) post.mean[i] += Sa[i] * shift
  for (let i = 0; i < n; i++) {
    const ki = shrink * Sa[i]
    for (let j = i; j < n; j++) {
      const c = post.cov[i][j] - ki * Sa[j]
      post.cov[i][j] = c
      post.cov[j][i] = c
    }
    if (post.cov[i][i] < DIAG_FLOOR) post.cov[i][i] = DIAG_FLOOR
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

/** Shrunk mean rating: (3.8·3 + Σr) / (3 + n). */
export function ratingMeanOf(values: number[]): number {
  const s = values.reduce((acc, r) => acc + r, 0)
  return (RATING_PRIOR_MEAN * RATING_PRIOR_COUNT + s) / (RATING_PRIOR_COUNT + values.length)
}

/** Move r̄ to `next`, shifting the bias weight so predicted stars are unchanged. */
function recentre(post: Posterior, next: number): void {
  const i = post.space.index.bias
  post.mean[i] -= next - post.ratingMean
  post.ratingMean = next
}

export interface ModelInputs {
  books: BookRecord[]
  authors: Author[]
  taste: TasteData
  awardBoostOf: AwardBoostOf
  /**
   * Archetype pairs for legacy A/B log entries that only name the winner.
   * Omitted → LEGACY_PAIRS (the deck's four archetype pairs, as model.py);
   * pass [] to resolve none.
   */
  legacyPairs?: ArchetypePair[]
  /** Replay only events on or before this ISO date (taste drift). */
  until?: string
  /** Drift the covariance forward to this date after the last event. */
  today?: string
  /**
   * data/themes.json (plan F). Resolved with the taste log (resolveThemes):
   * active child themes become `theme:<key>` features. Omitted → no child
   * features (custom tag_weights themes still count as tags, as always).
   */
  themes?: ThemesData | null
}

export interface Model {
  post: Posterior
  vectors: Map<string, Vec>
  observations: Observation[]
  featuresOf: (book: BookRecord) => Vec
  sideVector: (side: PairSide) => Vec
  /** Slider weights the prior was built from (sliderWeights(taste)). Optional only for hand-built models. */
  sliders?: Record<string, number>
  /** Legacy archetype pairs the replay resolved winner-only A/B entries against. */
  legacyPairs?: ArchetypePair[]
  /** The theme vocabulary in force (resolveThemes of inputs.themes + the log). */
  themes?: ResolvedTheme[]
}

/**
 * Called during a replay after drifting to an event's date and before applying it.
 * `vectors` holds the features the event is applied with (in a point-in-time
 * replay, only the event's own books, as of its date).
 */
export type ReplayVisitor = (o: Observation, post: Posterior, index: number, vectors: Map<string, Vec>) => void

export interface ReplayOptions {
  /**
   * Point-in-time features (prequential evaluation, evaluate.ts): given the
   * feature space, returns each book's vector as of a date. Every event is
   * then applied, and shown to `visit`, with its books' features as of the
   * event's date instead of today's. The returned Model's `vectors` stay today's.
   */
  featuresAt?: (space: FeatureSpace) => (date: string, book: BookRecord) => Vec
}

export function buildModel(inp: ModelInputs): Model {
  return replayModel(inp)
}

// ---- Fingerprint ------------------------------------------------------------------

/** round6 as an integer count of millionths: prints identically in JS and Python. */
function micro(x: number): number {
  const r = Math.round(x * 1e6)
  return r === 0 ? 0 : r // no "-0"
}

function sideCanon(s: PairSide): unknown[] {
  return [s.title, s.book_id ?? "", (s.tags ?? []).slice()]
}

function observationCanon(o: Observation): unknown[] {
  switch (o.kind) {
    case "rating":
      return [o.kind, o.date, o.bookId, micro(o.value)]
    case "triage":
      return [o.kind, o.date, o.bookId, o.choice]
    case "dnf":
      return [o.kind, o.date, o.bookId, micro(o.progress)]
    case "pair":
      return [o.kind, o.date, sideCanon(o.a), sideCanon(o.b), o.winner]
    default:
      return [o.kind, o.date, o.bookId]
  }
}

/**
 * Canonical text of what a posterior was replayed from: feature names (in
 * order), slider weights (sorted by key, in millionths), every observation
 * (kind, date, book or sides, value) and the legacy pairs in force. Compact
 * JSON of nested arrays with integers only, so JSON.stringify and Python's
 * json.dumps(…, ensure_ascii=False, separators=(",", ":")) agree byte for byte.
 */
export function fingerprintText(
  names: string[],
  sliders: Record<string, number>,
  observations: Observation[],
  legacyPairs: ArchetypePair[]
): string {
  const keys = Object.keys(sliders).sort((a, b) => cmp(a, b))
  return JSON.stringify([
    "perihelion-model-v1",
    names,
    keys.map((k) => [k, micro(sliders[k])]),
    observations.map(observationCanon),
    legacyPairs.map((p) => [[p.a.title, p.a.tags.slice()], [p.b.title, p.b.tags.slice()]]),
  ])
}

/**
 * FNV-1a (32-bit, hex) of fingerprintText: changes whenever the inputs that
 * determine the posterior change, so a consumer holding a saved posterior
 * (the weekly scan reading taste.model) can tell it is stale by comparing it
 * with fingerprint(build_model(...)) of the current data. It does not cover
 * book/author content (tags, tiers, honors) beyond the feature names:
 * those change x, not the posterior's evidence. 32 bits: a chance collision
 * needs ~65k distinct states (birthday bound), far beyond one reader's history.
 */
export function fingerprint(model: Pick<Model, "post" | "observations" | "sliders" | "legacyPairs">): string {
  const text = fingerprintText(model.post.space.names, model.sliders ?? {}, model.observations, model.legacyPairs ?? [])
  return fnv1a(text).toString(16).padStart(8, "0")
}

/** buildModel with a hook before each event (prequential evaluation, drift timelines). */
export function replayModel(inp: ModelInputs, visit?: ReplayVisitor, opts: ReplayOptions = {}): Model {
  const themes = resolveThemes(inp.themes, inp.taste, inp.books, inp.authors)
  const space = buildFeatureSpace(inp.taste, inp.books, themes, inp.authors)
  const readSeries = finishedSeries(inp.books)
  const featuresOf = (b: BookRecord) =>
    featureVector(b, space, inp.authors, inp.taste, inp.awardBoostOf, readSeries)
  const vectors = new Map<string, Vec>()
  for (const b of inp.books) vectors.set(b.id, featuresOf(b))

  const archetypeVector = (side: PairSide): Vec => {
    const x = zeros(space.names.length)
    x[space.index.bias] = 1
    ;(side.tags ?? []).forEach((t, i) => {
      const j = space.index[`tag:${t}`]
      if (j !== undefined) x[j] = Math.max(x[j], Math.pow(OWN_DECAY, i))
    })
    return x
  }
  const sideFrom = (vs: Map<string, Vec>) => (side: PairSide): Vec =>
    (side.book_id ? vs.get(side.book_id) : undefined) ?? archetypeVector(side)
  const sideVector = sideFrom(vectors)

  const legacyPairs = inp.legacyPairs ?? LEGACY_PAIRS
  const all = deriveObservations(inp.books, inp.taste, legacyPairs)
  const observations = inp.until ? all.filter((o) => o.date <= inp.until!) : all
  const prior = priorFor(space, inp.taste)
  const post: Posterior = {
    space,
    mean: prior.mean.slice(),
    cov: priorCovariance(space, prior.variance, vectors.values()),
    priorVariance: prior.variance,
    ratingMean: RATING_PRIOR_MEAN,
    ratingSum: 0,
    ratingCount: 0,
    asOf: "1970-01-01",
    events: 0,
  }
  post.priorTagLogDet = tagBlockLogDet(space, post.cov)

  const at = opts.featuresAt?.(space)
  const byId = at ? new Map(inp.books.map((b) => [b.id, b])) : undefined
  observations.forEach((o, k) => {
    drift(post, o.date)
    let vs = vectors
    let sv = sideVector
    if (at && byId) {
      vs = new Map()
      const ids = o.kind === "pair" ? [o.a.book_id, o.b.book_id] : [o.bookId]
      for (const id of ids) {
        const b = id ? byId.get(id) : undefined
        if (b && !vs.has(b.id)) vs.set(b.id, at(o.date, b))
      }
      sv = sideFrom(vs)
    }
    if (visit) visit(o, post, k, vs)
    applyObservation(post, o, vs, sv)
    post.events++
  })
  if (inp.today) drift(post, inp.today)
  const sliders = sliderWeights(inp.taste)
  const model: Model = { post, vectors, observations, featuresOf, sideVector, sliders, legacyPairs, themes }
  post.fingerprint = fingerprint(model)
  return model
}

/** How many sides of a pair resolve to a catalogue book (and so carry a book residual). */
export function bookSidesOf(o: { a: PairSide; b: PairSide }, vectors: Map<string, Vec>): number {
  const isBook = (s: PairSide) => (s.book_id && vectors.has(s.book_id) ? 1 : 0)
  return isBook(o.a) + isBook(o.b)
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
    updateLinear(post, d, pairNoiseSd(bookSidesOf(o, vectors)), 0, Infinity)
    return
  }
  const x = vectors.get(o.bookId)
  if (!x) return
  switch (o.kind) {
    case "rating": {
      post.ratingSum += o.value
      post.ratingCount += 1
      recentre(
        post,
        (RATING_PRIOR_MEAN * RATING_PRIOR_COUNT + post.ratingSum) / (RATING_PRIOR_COUNT + post.ratingCount)
      )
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
  const wbar = referenceTagWeight(taste)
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

/**
 * Posterior of each child theme's deviation δ from its parent, on the slider
 * scale (δ / TAG_SCALE): 0 = "like its parent". Rounded like tagWeightView.
 */
export function themeView(post: Posterior): Record<string, { delta: number; sd: number }> {
  const out: Record<string, { delta: number; sd: number }> = {}
  for (const t of post.space.themes ?? []) {
    const i = post.space.index[`theme:${t}`]
    const d = Math.round((post.mean[i] / TAG_SCALE) * 100) / 100
    out[t] = {
      delta: d === 0 ? 0 : d,
      sd: Math.round((Math.sqrt(post.cov[i][i]) / TAG_SCALE) * 1000) / 1000,
    }
  }
  return out
}

/** SavedPosterior plus the fingerprint of the inputs it was replayed from. */
export type SavedModel = SavedPosterior & { fingerprint: string }

export function savePosterior(post: Posterior): SavedModel {
  const r = round6
  return {
    features: post.space.names.slice(),
    mean: post.mean.map(r),
    cov: post.cov.map((row) => row.map(r)),
    rating_mean: r(post.ratingMean),
    as_of: post.asOf,
    events: post.events,
    fingerprint: post.fingerprint ?? "",
  }
}
