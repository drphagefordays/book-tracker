/*
 * Discovery: which books the reader doesn't track yet to show, in what order.
 *
 * One model, three jobs (all read the Bayesian posterior in lib/model):
 *   rankForYou   exploit: order by posterior expected rating, with reasons
 *   exploreSlots explore: Thompson sampling from the posterior, seeded per week
 *   buildList    a list: MMR over expected rating for diversity, with the
 *                explore slots mixed in at fixed positions
 * plus listCalibration, a diagnostic: KL between the list's subgenre mix and
 * the reader's history (Steck 2018).
 *
 * Content-based by necessity: one reader, so no collaborative signal of our
 * own (Lops, de Gemmis & Semeraro 2011, "Content-based Recommender Systems").
 * Candidate generation (award graphs, author expansion, forthcoming sweeps)
 * is the weekly scan's job (weekly-enrichment), not this file's.
 */
import type { Author, BookRecord, TasteData } from "./types"
import { type Model, type Prediction, contributions, groupOf, predict } from "./model/posterior"
import { type Vec, cholesky, dot, fnv1a, gaussian, matVec, mulberry32 } from "./model/math"
import { awardInfo, sortHonors } from "./honors"
import { findAuthor, profileSimilarity, similarityProfile, type SimilarityProfile } from "./similarity"
import { compareByHints, type DiscoveryHints } from "./discovery-hints"

/** What discovery needs from a built model (buildModel's result satisfies it). */
export type DiscoveryModel = Pick<Model, "post" | "vectors" | "featuresOf">

// ---- Candidates ----------------------------------------------------------------

/**
 * The single definition of "a book discovery may suggest": not read, being
 * read, abandoned (DNF) or rated; not dismissed; not catalogued (logged as
 * already read elsewhere); and not by a muted author. Want-to-read books stay
 * candidates: they are still worth ranking against each other.
 */
export function isCandidate(book: BookRecord, authors: Author[]): boolean {
  const s = book.reading_status
  if (s === "read" || s === "reading" || s === "dnf") return false
  if ((book.rating ?? 0) > 0) return false
  if (book.user_signal === "dismissed") return false
  if (book.is_cataloged) return false
  const tier = findAuthor(book, authors)?.tier ?? book.tier
  return tier !== "muted"
}

// ---- Explanations ----------------------------------------------------------------

/** One reason the model expects what it expects, in stars of utility. */
export interface Reason {
  /** Feature name, or "emb" for the embedding block as a whole. */
  feature: string
  /** μᵢxᵢ: this feature's share of the predicted utility, in stars. */
  stars: number
  text: string
}

/**
 * Terms smaller than this (stars) are left out of explanations: a tenth of a
 * star is a fifth of the half-star rating step, too small to be the reason
 * for anything the reader would notice.
 */
export const REASON_MIN_STARS = 0.1
/** At most this many reasons per book: enough to explain, few enough to read. */
export const REASON_MAX = 3

function tagLabel(key: string, taste?: TasteData): string {
  return taste?.tag_weights?.[key]?.label ?? key.replace(/-/g, " ")
}

function reasonText(feature: string, stars: number, book: BookRecord, taste?: TasteData): string {
  const up = stars > 0
  if (feature.startsWith("tag:")) {
    const label = tagLabel(feature.slice(4), taste)
    return up ? `${label} you rate highly` : `${label}, which you rate lower`
  }
  const honors = sortHonors(book.honors)
  switch (feature) {
    case "honor:won": {
      const h = honors.find((x) => x.result === "won")
      const name = h ? awardInfo(h.award).short : "Award"
      return up ? `${name} winner` : `${name} winner, though winners haven't landed for you`
    }
    case "honor:nominated": {
      const h = honors.find((x) => x.result !== "won")
      const name = h ? awardInfo(h.award).short : "Award"
      const stage = h?.stage ?? "nominee"
      return up ? `${name} ${stage}` : `${name} ${stage}, though shortlists haven't landed for you`
    }
    case "pedigree": {
      const a = (book.awards ?? [])[0]
      return up ? `author has won ${a ?? "major awards"}` : "award-winning author, though that hasn't landed for you"
    }
    case "imprint":
      return up ? `${book.imprint ?? "a favoured"} imprint` : `${book.imprint ?? "its"} imprint counts against it`
    case "tier:core":
      return up ? "an author you follow closely" : "a core author whose recent books you rated lower"
    case "tier:watchlist":
      return up ? "an author on your watchlist" : "a watchlist author you've rated lower"
    case "series:continuation":
      return up ? "next in a series you've read" : "a series you've cooled on"
    case "emb":
      return up ? "synopsis like books you enjoyed" : "synopsis unlike books you enjoyed"
    default:
      return up ? `${feature} counts for it` : `${feature} counts against it`
  }
}

/** Per-feature terms μᵢxᵢ (embedding dims summed into one "emb" term; bias left out). */
function featureTerms(model: DiscoveryModel, x: Vec): { feature: string; stars: number }[] {
  const { names } = model.post.space
  const out: { feature: string; stars: number }[] = []
  let emb = 0
  let hasEmb = false
  names.forEach((name, i) => {
    const t = model.post.mean[i] * x[i]
    const g = groupOf(name)
    if (g === "bias") return
    if (g === "emb") {
      emb += t
      hasEmb = true
      return
    }
    out.push({ feature: name, stars: t })
  })
  if (hasEmb) out.push({ feature: "emb", stars: emb })
  return out
}

/**
 * Why the model predicts what it does for this book: the largest μᵢxᵢ terms
 * (the per-feature parts of `contributions`, which sums them by group), the
 * ones raising the prediction first. This is the exact additive decomposition
 * of a linear model's prediction, so the reasons are faithful by construction.
 */
export function explain(model: DiscoveryModel, book: BookRecord, taste?: TasteData): Reason[] {
  const x = vectorOf(model, book)
  const terms = featureTerms(model, x).filter((t) => Math.abs(t.stars) >= REASON_MIN_STARS)
  terms.sort(
    (a, b) =>
      Number(b.stars > 0) - Number(a.stars > 0) ||
      Math.abs(b.stars) - Math.abs(a.stars) ||
      a.feature.localeCompare(b.feature)
  )
  return terms
    .slice(0, REASON_MAX)
    .map((t) => ({ ...t, text: reasonText(t.feature, t.stars, book, taste) }))
}

function vectorOf(model: DiscoveryModel, book: BookRecord): Vec {
  return model.vectors.get(book.id) ?? model.featuresOf(book)
}

// ---- Exploit: ranking ---------------------------------------------------------------

export interface RankedBook<B extends BookRecord = BookRecord> {
  book: B
  prediction: Prediction
  /** Utility by feature group (lib/model `contributions`). */
  contributions: Record<string, number>
  reasons: Reason[]
  /** Reasons joined for display, e.g. "Hard Science Fiction you rate highly · Clarke winner". */
  explanation: string
}

export interface RankOptions {
  authors: Author[]
  /** For human tag labels in explanations. */
  taste?: TasteData
  /**
   * "rating" (default): posterior expected rating, the Bayes-optimal order
   * under squared loss on stars. "pLike": P(≥ 4★), which also rewards
   * uncertainty for books predicted below the threshold.
   */
  by?: "rating" | "pLike"
  /** Keep only isCandidate books (default true). Pass false to sort any list. */
  candidatesOnly?: boolean
  limit?: number
  /**
   * Weekly-enrichment tie-breakers (candidates.json rank, taste-query
   * cosine; lib/discovery-hints.ts). Applied only between books the model
   * ties, before the id fallback.
   */
  hints?: DiscoveryHints
}

function ranked<B extends BookRecord>(model: DiscoveryModel, book: B, taste?: TasteData): RankedBook<B> {
  const x = vectorOf(model, book)
  const reasons = explain(model, book, taste)
  return {
    book,
    prediction: predict(model.post, x),
    contributions: contributions(model.post, x),
    reasons,
    explanation: reasons.map((r) => r.text).join(" · "),
  }
}

/**
 * Books ordered by what the reader is expected to enjoy most. Sorting is on
 * the unclamped expected utility (same order as expected stars, but without
 * ties at the 0.5/5★ clamps), then P(≥4★), then the enrichment hints (when
 * given), then id for determinism.
 */
export function rankForYou<B extends BookRecord>(
  model: DiscoveryModel,
  books: B[],
  opts: RankOptions
): RankedBook<B>[] {
  const pool = opts.candidatesOnly === false ? books : books.filter((b) => isCandidate(b, opts.authors))
  const items = pool.map((b) => ranked(model, b, opts.taste))
  const key = (r: RankedBook<B>) => (opts.by === "pLike" ? r.prediction.pLike : r.prediction.utility)
  const hinted = opts.hints ? compareByHints(opts.hints) : () => 0
  items.sort(
    (a, b) =>
      key(b) - key(a) ||
      b.prediction.pLike - a.prediction.pLike ||
      hinted(a.book, b.book) ||
      a.book.id.localeCompare(b.book.id)
  )
  return opts.limit === undefined ? items : items.slice(0, opts.limit)
}

// ---- Explore: Thompson sampling -------------------------------------------------------

export interface ExploreItem<B extends BookRecord = BookRecord> extends RankedBook<B> {
  /** w̃ᵀx under this week's posterior draw for the slot that chose it. */
  sampledUtility: number
  /** Why the model is unsure about it, e.g. "little evidence yet on First Contact". */
  uncertainty: string
}

export interface ExploreOptions {
  authors?: Author[]
  taste?: TasteData
  /** Ids already shown (the exploit list); never picked. */
  exclude?: Iterable<string>
}

/** Seed for a week's exploration draws. */
export function exploreSeed(week: string): number {
  return fnv1a(`explore:${week}`)
}

/**
 * The feature that contributes most to the prediction's variance,
 * xᵢ(Σx)ᵢ (these terms sum to xᵀΣx), named for the reader.
 */
function uncertaintyText(model: DiscoveryModel, x: Vec, taste?: TasteData): string {
  const Sx = matVec(model.post.cov, x)
  const names = model.post.space.names
  const share: Record<string, number> = {}
  names.forEach((name, i) => {
    const g = groupOf(name)
    const key = g === "emb" ? "emb" : name
    share[key] = (share[key] ?? 0) + x[i] * Sx[i]
  })
  delete share.bias
  const top = Object.entries(share).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]
  const sd = Math.sqrt(Math.max(0, dot(x, Sx)))
  const head = `the model is unsure (±${sd.toFixed(1)}★)`
  if (!top || top[1] <= 0) return head
  const [f] = top
  if (f.startsWith("tag:")) return `${head}: little evidence yet on ${tagLabel(f.slice(4), taste)}`
  if (f === "emb") return `${head}: a synopsis unlike what you've rated`
  if (f.startsWith("honor") || f === "pedigree") return `${head}: unsure how much awards matter to you`
  if (f.startsWith("tier")) return `${head}: unsure how much this author tier matters to you`
  return head
}

/**
 * k exploration picks by Thompson sampling (Thompson 1933; Chapelle & Li
 * 2011, "An Empirical Evaluation of Thompson Sampling", NeurIPS; Agrawal &
 * Goyal 2013, "Thompson Sampling for Contextual Bandits with Linear
 * Payoffs", ICML; tutorial: Russo et al. 2018, Found. Trends ML).
 *
 * For each slot draw w̃ = μ + Lz, z ~ N(0, I), LLᵀ = Σ (Cholesky), and take
 * the unpicked candidate with the largest w̃ᵀx. A book is picked with the
 * posterior probability that it is the best remaining one, so books the
 * model is unsure about get shown in proportion to their chance of being
 * great, and stop being shown as evidence makes them confidently mediocre.
 * One draw per slot (rather than one per list) is batch Thompson sampling
 * (Kandasamy et al. 2018, AISTATS), which spreads a batch over plausible
 * winners instead of k near-copies from one draw.
 *
 * Determinism: draws come from mulberry32(fnv1a("explore:" + week)), and the
 * pool is sorted by id first, so the picks are a pure function of (posterior,
 * candidate set, week). Within a week the same z is reused, so small
 * posterior changes move the picks smoothly rather than reshuffling them
 * (common random numbers).
 *
 * Thin data: with no ratings the posterior is the slider prior, Σ diagonal
 * and equal within a group, so exploration mostly follows how many tags a
 * book carries and its prior mean; it gets meaningful once ratings make Σ
 * uneven.
 */
export function exploreSlots<B extends BookRecord>(
  model: DiscoveryModel,
  books: B[],
  week: string,
  k: number,
  opts: ExploreOptions = {}
): ExploreItem<B>[] {
  const authors = opts.authors ?? []
  const excluded = new Set(opts.exclude ?? [])
  const pool = books
    .filter((b) => !excluded.has(b.id) && isCandidate(b, authors))
    .sort((a, b) => a.id.localeCompare(b.id))
  if (k <= 0 || pool.length === 0) return []
  const xs = pool.map((b) => vectorOf(model, b))
  const { mean, cov } = model.post
  const L = cholesky(cov)
  const d = mean.length
  const rand = mulberry32(exploreSeed(week))
  const taken = new Set<number>()
  const out: ExploreItem<B>[] = []
  for (let slot = 0; slot < Math.min(k, pool.length); slot++) {
    const z = Array.from({ length: d }, () => gaussian(rand))
    const w = mean.map((m, i) => {
      let s = m
      for (let j = 0; j <= i; j++) s += L[i][j] * z[j]
      return s
    })
    let best = -1
    let bestU = -Infinity
    xs.forEach((x, i) => {
      if (taken.has(i)) return
      const u = dot(w, x)
      if (u > bestU) {
        bestU = u
        best = i
      }
    })
    taken.add(best)
    out.push({
      ...ranked(model, pool[best], opts.taste),
      sampledUtility: bestU,
      uncertainty: uncertaintyText(model, xs[best], opts.taste),
    })
  }
  return out
}

// ---- A list: MMR + explore slots ------------------------------------------------------

export interface ListItem<B extends BookRecord = BookRecord> extends RankedBook<B> {
  slot: "exploit" | "explore"
  /** For explore slots: why the model is unsure. */
  uncertainty?: string
}

export interface ListOptions {
  authors: Author[]
  /** ISO week, e.g. "2026-W50" (lib/similarity isoWeek): seeds the explore slots. */
  week: string
  taste?: TasteData
  /** List length (default 10). */
  k?: number
  /** MMR trade-off, relevance vs novelty (default LIST_LAMBDA). */
  lambda?: number
  /** Explore slots among the k (default round(k · EXPLORE_SHARE)). */
  exploreK?: number
}

/**
 * λ = 2/3. MMR scores λ·rel − (1−λ)·max sim to what's already listed. Here
 * rel is the expected rating in stars (not min–max scaled: scaling to the
 * pool's range would blow a 0.1★ spread up to the full [0, 1] and make the
 * trade-off depend on whichever books happen to be in the catalogue). In
 * star units, a book with similarity s to something already listed pays
 * s·(1−λ)/λ stars; at λ = 2/3 an exact duplicate (s = 1) pays 0.5★, one
 * half-star rating step, the smallest difference the reader can express.
 * So a near-copy is listed next only if the model expects it to be
 * noticeably better than a fresh book; within half a star, variety wins.
 * λ = 1 is pure ranking. Too little data to tune it; tune with the offline
 * replay (nDCG@10 vs coverage/intra-list diversity) once ratings exist.
 */
export const LIST_LAMBDA = 2 / 3
/**
 * Share of a list given to explore slots: 2 of 10. Enough that uncertain
 * books get shown every week, few enough that the list stays mostly what
 * the model is confident you'll enjoy. Thompson sampling decides which books
 * go there; this constant only fixes the attention budget.
 */
export const EXPLORE_SHARE = 0.2

/**
 * 0-based positions of e explore slots in a list of n: evenly spaced,
 * never first. Fixed positions keep position bias the same for explore and
 * exploit picks, so later feedback on them is comparable.
 */
export function explorePositions(n: number, e: number): number[] {
  const out: number[] = []
  for (let i = 1; i <= e; i++) {
    let p = Math.min(n - 1, Math.max(1, Math.round((i * n) / (e + 1))))
    while (out.includes(p) && p < n - 1) p++
    out.push(p)
  }
  return out
}

/**
 * Maximal Marginal Relevance (Carbonell & Goldstein 1998, SIGIR): greedily
 * add argmax λ·rel(i) − (1−λ)·max_{j∈S} sim(i, j). Appends to `selected`.
 */
function mmrExtend<B extends BookRecord>(
  cands: RankedBook<B>[],
  profiles: SimilarityProfile[],
  rel: number[],
  lambda: number,
  count: number,
  selected: number[],
  blocked: Set<number>
): number[] {
  const picked: number[] = []
  const maxSim = cands.map((_, i) =>
    selected.reduce((m, j) => Math.max(m, profileSimilarity(profiles[i], profiles[j])), -Infinity)
  )
  const inList = new Set(selected)
  while (picked.length < count) {
    let best = -1
    let bestScore = -Infinity
    for (let i = 0; i < cands.length; i++) {
      if (inList.has(i) || blocked.has(i)) continue
      const red = maxSim[i] === -Infinity ? 0 : maxSim[i]
      const score = lambda * rel[i] - (1 - lambda) * red
      if (score > bestScore + 1e-12) {
        bestScore = score
        best = i
      }
    }
    if (best < 0) break
    picked.push(best)
    inList.add(best)
    for (let i = 0; i < cands.length; i++) {
      maxSim[i] = Math.max(maxSim[i], profileSimilarity(profiles[i], profiles[best]))
    }
  }
  return picked
}

/**
 * A "for you" list of up to k candidates: k − exploreK picked by MMR over
 * expected rating, exploreK by this week's Thompson draws (never repeating
 * the exploit picks), placed at fixed positions (explorePositions). If too
 * few books can be explored, MMR fills the rest.
 */
export function buildList<B extends BookRecord>(
  model: DiscoveryModel,
  books: B[],
  opts: ListOptions
): ListItem<B>[] {
  const k = Math.max(0, opts.k ?? 10)
  const lambda = Math.max(0, Math.min(1, opts.lambda ?? LIST_LAMBDA))
  const exploreK = Math.max(0, Math.min(k, opts.exploreK ?? Math.round(k * EXPLORE_SHARE)))
  const cands = rankForYou(model, books, { authors: opts.authors, taste: opts.taste })
  if (k === 0 || cands.length === 0) return []

  const profiles = cands.map((c) => similarityProfile(c.book, opts.authors))
  // Relevance in stars: expected rating, unclamped (see LIST_LAMBDA).
  const rel = cands.map((c) => model.post.ratingMean + c.prediction.utility)

  const exploit = mmrExtend(cands, profiles, rel, lambda, k - exploreK, [], new Set())
  const explore =
    exploreK > 0
      ? exploreSlots(model, books, opts.week, exploreK, {
          authors: opts.authors,
          taste: opts.taste,
          exclude: exploit.map((i) => cands[i].book.id),
        })
      : []
  const index = new Map(cands.map((c, i) => [c.book.id, i]))
  const exploreIdx = explore.map((e) => index.get(e.book.id)!)
  if (exploit.length + explore.length < k) {
    exploit.push(
      ...mmrExtend(cands, profiles, rel, lambda, k - exploit.length - explore.length, [...exploit, ...exploreIdx], new Set())
    )
  }

  const n = exploit.length + explore.length
  const slots = new Set(explorePositions(n, explore.length))
  const out: ListItem<B>[] = []
  let ei = 0
  let xi = 0
  for (let p = 0; p < n; p++) {
    if (slots.has(p) && ei < explore.length) {
      out.push({ ...explore[ei], slot: "explore" })
      ei++
    } else {
      out.push({ ...cands[exploit[xi]], slot: "exploit" })
      xi++
    }
  }
  return out
}

// ---- Calibration metric ------------------------------------------------------------

export interface CalibrationReport {
  /** KL(p ‖ q̃) in nats; 0 = the list mirrors your history's subgenre mix. */
  kl: number
  /** p(g): subgenre mix of your history. */
  history: Record<string, number>
  /** q(g): subgenre mix of the list (before smoothing). */
  list: Record<string, number>
}

/** Steck's smoothing: q̃ = (1 − α)q + αp keeps KL finite when the list misses a subgenre. */
export const CALIBRATION_ALPHA = 0.01

function tagMix(model: DiscoveryModel, items: BookRecord[]): Record<string, number> {
  const names = model.post.space.names
  const mix: Record<string, number> = {}
  let counted = 0
  for (const b of items) {
    const x = vectorOf(model, b)
    let total = 0
    names.forEach((n, i) => {
      if (n.startsWith("tag:") && x[i] > 0) total += x[i]
    })
    if (total <= 0) continue
    counted++
    names.forEach((n, i) => {
      if (n.startsWith("tag:") && x[i] > 0) mix[n.slice(4)] = (mix[n.slice(4)] ?? 0) + x[i] / total
    })
  }
  for (const g in mix) mix[g] /= counted
  return mix
}

/** Books that make up the reader's history: read, reading, rated or liked. */
export function historyBooks<B extends BookRecord>(books: B[]): B[] {
  return books.filter(
    (b) =>
      b.reading_status === "read" ||
      b.reading_status === "reading" ||
      (b.rating ?? 0) > 0 ||
      b.user_signal === "liked"
  )
}

/**
 * Calibration of a list (Steck 2018, "Calibrated Recommendations", RecSys):
 * C_KL = Σ_g p(g) log(p(g) / q̃(g)), p = subgenre mix of the reader's
 * history, q = of the list. Each book's mix is its tag features (the
 * model's, so tag_probs count) normalised to sum 1; mixes are averaged with
 * equal weight per book. Lower is better calibrated. Returns null when
 * there is no history or the list is empty (nothing to compare).
 */
export function listCalibration(
  list: (BookRecord | { book: BookRecord })[],
  model: DiscoveryModel,
  books: BookRecord[]
): CalibrationReport | null {
  const listBooks = list.map((x) => ("book" in x ? x.book : x))
  const p = tagMix(model, historyBooks(books))
  const q = tagMix(model, listBooks)
  if (Object.keys(p).length === 0 || Object.keys(q).length === 0) return null
  let kl = 0
  for (const [g, pg] of Object.entries(p)) {
    if (pg <= 0) continue
    const qt = (1 - CALIBRATION_ALPHA) * (q[g] ?? 0) + CALIBRATION_ALPHA * pg
    kl += pg * Math.log(pg / qt)
  }
  return { kl, history: p, list: q }
}
