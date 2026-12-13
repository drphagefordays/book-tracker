/*
 * Discovery: which books the reader doesn't track yet to show, in what order.
 *
 * One model, three jobs (all read the Bayesian posterior in lib/model):
 *   rankForYou   exploit: order by posterior expected rating, with reasons
 *   exploreSlots explore: Thompson sampling from the posterior, seeded per week
 *   buildList    a list: MMR over expected rating for diversity, with the
 *                explore slots mixed in at fixed positions and one frontier
 *                slot (plan F5) at the end
 *   frontierSlots nudge: Thompson picks among books whose author or child
 *                theme has little evidence (< 3 rated books), named for the
 *                reader ("new theme for you: Solarpunk, because you like Climate SF")
 * plus listCalibration, a diagnostic: KL between the list's subgenre mix and
 * the reader's history (Steck 2018).
 *
 * Content-based by necessity: one reader, so no collaborative signal of our
 * own (Lops, de Gemmis & Semeraro 2011, "Content-based Recommender Systems").
 * Candidate generation (award graphs, author expansion, forthcoming sweeps)
 * is the weekly scan's job (weekly-enrichment), not this file's.
 */
import type { Author, BookRecord, TasteData } from "./types"
import { type Model, type Prediction, LIKE_THRESHOLD, NOISE, contributions, groupOf, predict } from "./model/posterior"
import { type Vec, cholesky, dot, fnv1a, gaussian, matVec, mulberry32, normCdf, quad } from "./model/math"
import { fantasize } from "./model/active"
import { awardInfo, sortHonors } from "./honors"
import { findAuthor, profileSimilarity, similarityProfile, type SimilarityProfile } from "./similarity"
import { compareByHints, type DiscoveryHints, forStretch } from "./discovery-hints"
import type { ResolvedTheme } from "./model/themes"

/** Below this many rated books an author or theme is "frontier" (little evidence; plan F5). */
export const FRONTIER_MAX_RATED = 3
/** A theme is on a book when its feature value is at least this (same as lib/themes THEME_PRESENT). */
export const FRONTIER_PRESENT = 0.5
/**
 * Frontier slots per list: one of ten. The explore slots (Thompson over all
 * candidates) already favour uncertain books; this slot guarantees that
 * every week at least one pick is from an author or theme the reader has
 * barely rated, the "new kinds of books" nudge David asked for. One slot
 * keeps the cost to the list's quality at a tenth.
 */
export const FRONTIER_SLOTS = 1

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

/** Active child themes (by key) of `parent` this book carries (feature value ≥ FRONTIER_PRESENT). */
function childrenOn(model: DiscoveryModel, x: Vec, parent: string, themes?: ResolvedTheme[]): ResolvedTheme[] {
  const idx = model.post.space.index
  return (themes ?? []).filter((t) => {
    if (t.status !== "active" || t.parent !== parent) return false
    const i = idx[t.feature === "theme" ? `theme:${t.key}` : `tag:${t.key}`]
    return i !== undefined && (x[i] ?? 0) >= FRONTIER_PRESENT
  })
}

function reasonText(
  feature: string,
  stars: number,
  book: BookRecord,
  taste?: TasteData,
  themes?: ResolvedTheme[],
  kids: ResolvedTheme[] = []
): string {
  const up = stars > 0
  if (feature.startsWith("theme:")) {
    const t = themes?.find((x) => x.key === feature.slice(6))
    const label = t?.label ?? feature.slice(6)
    const parent = t?.parent ? tagLabel(t.parent, taste) : undefined
    if (parent) return up ? `${label}, which you rate above other ${parent}` : `${label}, which you rate below other ${parent}`
    return up ? `${label} you rate highly` : `${label}, which you rate lower`
  }
  if (feature.startsWith("tag:") && up && kids.length) {
    // A child theme rides on its parent's evidence (hierarchical prior): say so.
    return `${kids[0].label}, because you like ${tagLabel(feature.slice(4), taste)}`
  }
  if (feature.startsWith("tag:")) {
    const label = tagLabel(feature.slice(4), taste)
    return up ? `${label} you rate highly` : `${label}, which you rate lower`
  }
  if (feature.startsWith("author:")) {
    return up ? "an author whose books you rate highly" : "an author whose books you've rated lower"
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
export function explain(
  model: DiscoveryModel,
  book: BookRecord,
  taste?: TasteData,
  themes?: ResolvedTheme[]
): Reason[] {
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
    .map((t) => ({
      ...t,
      text: reasonText(
        t.feature,
        t.stars,
        book,
        taste,
        themes,
        t.feature.startsWith("tag:") ? childrenOn(model, x, t.feature.slice(4), themes) : []
      ),
    }))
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
  /** Theme vocabulary (model.themes): child themes are named in explanations ("<child>, because you like <parent>"). */
  themes?: ResolvedTheme[]
  /**
   * "rating" (default): posterior expected rating, the Bayes-optimal order
   * under squared loss on stars. "pLike": P(≥ 4★), which also rewards
   * uncertainty for books predicted below the threshold.
   */
  by?: "rating" | "pLike"
  /** Keep only isCandidate books (default true). Pass false to sort any list. */
  candidatesOnly?: boolean
  /** Further restricts the pool (e.g. the stretch lane); evidence still comes from every book. */
  eligible?: (book: BookRecord) => boolean
  limit?: number
  /**
   * Weekly-enrichment tie-breakers (candidates.json rank, taste-query
   * cosine; lib/discovery-hints.ts). Applied only between books the model
   * ties, before the id fallback.
   */
  hints?: DiscoveryHints
}

function ranked<B extends BookRecord>(
  model: DiscoveryModel,
  book: B,
  taste?: TasteData,
  themes?: ResolvedTheme[]
): RankedBook<B> {
  const x = vectorOf(model, book)
  const reasons = explain(model, book, taste, themes)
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
  const base = opts.candidatesOnly === false ? books : books.filter((b) => isCandidate(b, opts.authors))
  const pool = opts.eligible ? base.filter(opts.eligible) : base
  const items = pool.map((b) => ranked(model, b, opts.taste, opts.themes))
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
  themes?: ResolvedTheme[]
  /** Ids already shown (the exploit list); never picked. */
  exclude?: Iterable<string>
  /** Further restricts the pool (see RankOptions.eligible). */
  eligible?: (book: BookRecord) => boolean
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
  if (f.startsWith("theme:")) return `${head}: little evidence yet on ${f.slice(6).replace(/-/g, " ")}`
  if (f === "emb") return `${head}: a synopsis unlike what you've rated`
  if (f.startsWith("honor") || f === "pedigree") return `${head}: unsure how much awards matter to you`
  if (f.startsWith("tier")) return `${head}: unsure how much this author tier matters to you`
  if (f.startsWith("author:")) return `${head}: few of this author's books rated yet`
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
    .filter((b) => !excluded.has(b.id) && isCandidate(b, authors) && (!opts.eligible || opts.eligible(b)))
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
      ...ranked(model, pool[best], opts.taste, opts.themes),
      sampledUtility: bestU,
      uncertainty: uncertaintyText(model, xs[best], opts.taste),
    })
  }
  return out
}

// ---- Explore: information-directed sampling (plan J6) -------------------------------

/** Posterior draws per week for IDS's expected-regret estimate. */
export const IDS_SAMPLES = 64

/**
 * k exploration picks by deterministic information-directed sampling
 * (Russo & Van Roy 2018, "Learning to Optimize via Information-Directed
 * Sampling", Oper. Res.; with information about the parameters, as in
 * Kirschner & Krause 2018, "Information Directed Sampling and Bandits with
 * Heteroscedastic Noise", COLT):
 *
 *   x* = argmin_x Δ(x)² / g(x)
 *   Δ(x) = E[max_x' w̃ᵀx'] − μᵀx        expected regret in stars (S draws w̃)
 *   g(x) = ½ log(1 + xᵀΣx / σ_r²)      nats learned about w from its rating
 *
 * Thompson sampling shows a book with the probability that it is the best;
 * IDS instead asks what a rating of it would teach per star of expected
 * regret, so it prefers books whose rating resolves an uncertain direction
 * (an unexplored but adjacent genre under the J14 prior) over books that are
 * merely uncertain and probably poor. After each pick, Σ is updated as if
 * the book had been rated (active.fantasize), so a batch spreads over
 * different directions instead of repeating one.
 *
 * Deterministic: draws from mulberry32(fnv1a("ids:" + week)) over a pool
 * sorted by id.
 */
export function idsSlots<B extends BookRecord>(
  model: DiscoveryModel,
  books: B[],
  week: string,
  k: number,
  opts: ExploreOptions = {}
): ExploreItem<B>[] {
  const authors = opts.authors ?? []
  const excluded = new Set(opts.exclude ?? [])
  const pool = books
    .filter((b) => !excluded.has(b.id) && isCandidate(b, authors) && (!opts.eligible || opts.eligible(b)))
    .sort((a, b) => a.id.localeCompare(b.id))
  if (k <= 0 || pool.length === 0) return []
  const xs = pool.map((b) => vectorOf(model, b))
  const { mean } = model.post
  const L = cholesky(model.post.cov)
  const rand = mulberry32(fnv1a(`ids:${week}`))
  let best = 0
  for (let s = 0; s < IDS_SAMPLES; s++) {
    const z = Array.from({ length: mean.length }, () => gaussian(rand))
    const w = mean.map((m, i) => {
      let acc = m
      for (let j = 0; j <= i; j++) acc += L[i][j] * z[j]
      return acc
    })
    let top = -Infinity
    for (const x of xs) top = Math.max(top, dot(w, x))
    best += top / IDS_SAMPLES
  }
  const regret = xs.map((x) => Math.max(0, best - dot(mean, x)))
  const s2 = NOISE.rating * NOISE.rating
  let cov = model.post.cov
  const taken = new Set<number>()
  const out: ExploreItem<B>[] = []
  for (let slot = 0; slot < Math.min(k, pool.length); slot++) {
    let pick = -1
    let bestRatio = Infinity
    xs.forEach((x, i) => {
      if (taken.has(i)) return
      const g = 0.5 * Math.log(1 + Math.max(0, quad(cov, x)) / s2)
      if (g <= 0) return
      const ratio = (regret[i] * regret[i]) / g
      if (ratio < bestRatio - 1e-12) {
        bestRatio = ratio
        pick = i
      }
    })
    if (pick < 0) break
    taken.add(pick)
    out.push({
      ...ranked(model, pool[pick], opts.taste, opts.themes),
      sampledUtility: dot(mean, xs[pick]),
      uncertainty: uncertaintyText(model, xs[pick], opts.taste),
    })
    cov = fantasize(cov, xs[pick], NOISE.rating)
  }
  return out
}

// ---- A list: MMR + explore slots ------------------------------------------------------

export interface ListItem<B extends BookRecord = BookRecord> extends RankedBook<B> {
  slot: "exploit" | "explore" | "frontier"
  /** For explore and frontier slots: why the model is unsure. */
  uncertainty?: string
  /** For the frontier slot: the author or theme with little evidence it introduces. */
  frontier?: FrontierElement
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
  /** Frontier slots among the k (default FRONTIER_SLOTS when k ≥ 3, else 0). */
  frontierK?: number
  /** Theme vocabulary (model.themes): frontier themes and explanations. */
  themes?: ResolvedTheme[]
  /** Restricts which books may be listed (all three slot kinds); evidence still uses every book. */
  eligible?: (book: BookRecord) => boolean
  /** Frontier slots also count base subgenres (tags) with little evidence (see FrontierOptions.genres). */
  frontierGenres?: boolean
  /** How explore slots choose: "thompson" (default) or "ids" (information-directed sampling, J6). */
  explore?: "thompson" | "ids"
  /**
   * Weekly-enrichment tie-breakers, passed to rankForYou. MMR keeps the
   * earlier-ranked book on an exact score tie, so hints order model ties in
   * the list too (never anything the model separates).
   */
  hints?: DiscoveryHints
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
 *
 * Returns c = min(e, n − 1) positions p_i = round(i·n/(c+1)), i = 1..c
 * (position 0 is always the model's best book, so at most n − 1 slots).
 * Distinct and in [1, n−1]: the step s = n/(c+1) ≥ 1, so
 * round(a + s) ≥ round(a + 1) = round(a) + 1; p_1 ≥ round(1) = 1 and
 * p_c = round(n − s) ≤ n − 1. 10/2 → [3, 7], 5/1 → [3], 3/2 → [1, 2].
 */
export function explorePositions(n: number, e: number): number[] {
  const c = Math.max(0, Math.min(Math.floor(e), n - 1))
  const out: number[] = []
  for (let i = 1; i <= c; i++) out.push(Math.round((i * n) / (c + 1)))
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
      // Redundancy floors at 0: an embedding cosine can be negative, and
      // "opposed to everything listed" is no more novel than "unrelated"
      // (orthogonal, s = 0). Without the floor such a book would earn a
      // bonus of (1−λ)/λ·|s| stars. Carbonell & Goldstein's Sim2 is a
      // non-negative similarity; this keeps that reading.
      const red = Math.max(0, maxSim[i])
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
 * few books can be explored, MMR fills the rest. explore + frontier slots
 * are clamped to k − 1, so position 0 is always an exploit pick and every
 * item has a book, whatever exploreK / frontierK the caller passes.
 */
export function buildList<B extends BookRecord>(
  model: DiscoveryModel,
  books: B[],
  opts: ListOptions
): ListItem<B>[] {
  const k = Math.max(0, Math.floor(opts.k ?? 10))
  const lambda = Math.max(0, Math.min(1, opts.lambda ?? LIST_LAMBDA))
  // At least one exploit pick (position 0, the model's best book) whenever
  // k ≥ 1: explore + frontier ≤ k − 1. Without this, exploreK = k left
  // position 0 to an exploit pick that didn't exist (plan H1).
  const room = Math.max(0, k - 1)
  const exploreK = Math.max(0, Math.min(room, Math.floor(opts.exploreK ?? Math.round(k * EXPLORE_SHARE))))
  const frontierK = Math.max(
    0,
    Math.min(room - exploreK, Math.floor(opts.frontierK ?? (k >= 3 ? FRONTIER_SLOTS : 0)))
  )
  const cands = rankForYou(model, books, {
    authors: opts.authors,
    taste: opts.taste,
    themes: opts.themes,
    hints: opts.hints,
    eligible: opts.eligible,
  })
  if (k === 0 || cands.length === 0) return []

  const profiles = cands.map((c) => similarityProfile(c.book, opts.authors))
  // Relevance in stars: expected rating, unclamped (see LIST_LAMBDA).
  const rel = cands.map((c) => model.post.ratingMean + c.prediction.utility)

  const exploit = mmrExtend(cands, profiles, rel, lambda, k - exploreK - frontierK, [], new Set())
  const explore =
    exploreK > 0
      ? (opts.explore === "ids" ? idsSlots : exploreSlots)(model, books, opts.week, exploreK, {
          authors: opts.authors,
          taste: opts.taste,
          themes: opts.themes,
          exclude: exploit.map((i) => cands[i].book.id),
          eligible: opts.eligible,
        })
      : []
  const frontier =
    frontierK > 0
      ? frontierSlots(model, books, opts.week, frontierK, {
          authors: opts.authors,
          taste: opts.taste,
          themes: opts.themes,
          exclude: [...exploit.map((i) => cands[i].book.id), ...explore.map((e) => e.book.id)],
          eligible: opts.eligible,
          genres: opts.frontierGenres,
        })
      : []
  const index = new Map(cands.map((c, i) => [c.book.id, i]))
  const otherIdx = [...explore, ...frontier].map((e) => index.get(e.book.id)!)
  if (exploit.length + explore.length + frontier.length < k) {
    exploit.push(
      ...mmrExtend(
        cands,
        profiles,
        rel,
        lambda,
        k - exploit.length - explore.length - frontier.length,
        [...exploit, ...otherIdx],
        new Set()
      )
    )
  }

  const n = exploit.length + explore.length + frontier.length
  const explorePos = new Set(explorePositions(n, explore.length))
  // Frontier picks close the list: fixed positions (as for explore slots),
  // last, so a new kind of book never displaces a confident favourite.
  const frontierPos = new Set<number>()
  for (let p = n - 1; p >= 0 && frontierPos.size < frontier.length; p--) if (!explorePos.has(p)) frontierPos.add(p)
  const out: ListItem<B>[] = []
  let ei = 0
  let fi = 0
  let xi = 0
  for (let p = 0; p < n; p++) {
    if (frontierPos.has(p) && fi < frontier.length) {
      out.push({ ...frontier[fi], slot: "frontier" })
      fi++
    } else if (explorePos.has(p) && ei < explore.length) {
      out.push({ ...explore[ei], slot: "explore" })
      ei++
    } else {
      out.push({ ...cands[exploit[xi]], slot: "exploit" })
      xi++
    }
  }
  return out
}

// ---- Frontier: nudge new authors and themes (plan F5) ------------------------------------

export interface FrontierElement {
  /** theme = an active child theme; genre = a base subgenre (tag) feature; author. */
  kind: "theme" | "genre" | "author"
  key: string
  label: string
  /** Rated books carrying this theme / by this author. */
  rated: number
  /** For a child theme: its parent subgenre key and label. */
  parent?: string
  parentLabel?: string
}

export interface FrontierItem<B extends BookRecord = BookRecord> extends RankedBook<B> {
  sampledUtility: number
  uncertainty: string
  frontier: FrontierElement
}

export interface FrontierOptions {
  authors?: Author[]
  taste?: TasteData
  themes?: ResolvedTheme[]
  exclude?: Iterable<string>
  /** Further restricts the pool (see RankOptions.eligible). */
  eligible?: (book: BookRecord) => boolean
  /**
   * Also count base subgenres (`tag:<key>` features) with fewer than
   * FRONTIER_MAX_RATED rated books as frontier elements (plan J2). This is
   * what replaces a hand-picked list of "frontier genres": a genre is
   * frontier for as long as the reader has rated too few books in it for
   * its weight to be learned, and stops being one by itself.
   */
  genres?: boolean
}

/** Seed for a week's frontier draws (separate stream from exploreSeed, so the two slots differ). */
export function frontierSeed(week: string): number {
  return fnv1a(`frontier:${week}`)
}

function authorKey(book: BookRecord, authors: Author[]): string {
  return findAuthor(book, authors)?.id ?? book.author_id ?? book.author.toLowerCase()
}

/**
 * The frontier elements a book carries, theme first: active child themes
 * on it (feature value ≥ FRONTIER_PRESENT) with fewer than
 * FRONTIER_MAX_RATED rated books carrying them, fewest rated first, then
 * its author if fewer than FRONTIER_MAX_RATED of their books are rated.
 * Rated = rating > 0 (the model's strongest, one-per-book evidence).
 */
export function frontierElements(
  model: DiscoveryModel,
  books: BookRecord[],
  book: BookRecord,
  opts: FrontierOptions = {}
): FrontierElement[] {
  const authors = opts.authors ?? []
  const idx = model.post.space.index
  const rated = books.filter((b) => (b.rating ?? 0) > 0)
  const x = vectorOf(model, book)
  const out: FrontierElement[] = []
  for (const t of opts.themes ?? []) {
    if (t.status !== "active") continue
    const i = idx[t.feature === "theme" ? `theme:${t.key}` : `tag:${t.key}`]
    if (i === undefined || (x[i] ?? 0) < FRONTIER_PRESENT) continue
    const n = rated.filter((b) => (vectorOf(model, b)[i] ?? 0) >= FRONTIER_PRESENT).length
    if (n >= FRONTIER_MAX_RATED) continue
    out.push({
      kind: "theme",
      key: t.key,
      label: t.label,
      rated: n,
      ...(t.parent ? { parent: t.parent, parentLabel: tagLabel(t.parent, opts.taste) } : {}),
    })
  }
  out.sort((a, b) => a.rated - b.rated || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  if (opts.genres) {
    const genres: FrontierElement[] = []
    for (const name of model.post.space.names) {
      if (!name.startsWith("tag:")) continue
      const i = idx[name]
      if ((x[i] ?? 0) < FRONTIER_PRESENT) continue
      const n = rated.filter((b) => (vectorOf(model, b)[i] ?? 0) >= FRONTIER_PRESENT).length
      if (n >= FRONTIER_MAX_RATED) continue
      genres.push({ kind: "genre", key: name.slice(4), label: tagLabel(name.slice(4), opts.taste), rated: n })
    }
    genres.sort((a, b) => a.rated - b.rated || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    out.push(...genres)
  }
  const ak = authorKey(book, authors)
  const n = rated.filter((b) => authorKey(b, authors) === ak).length
  if (n < FRONTIER_MAX_RATED) out.push({ kind: "author", key: ak, label: findAuthor(book, authors)?.name ?? book.author, rated: n })
  return out
}

/** Reader-facing reason for a frontier pick. "because you like" only when the parent's posterior mean is above average. */
function frontierText(model: DiscoveryModel, e: FrontierElement): string {
  if (e.kind === "author") {
    return e.rated === 0 ? `new author for you: ${e.label}` : `${e.label}: only ${e.rated} rated so far`
  }
  if (e.kind === "genre") {
    return e.rated === 0 ? `new genre for you: ${e.label}` : `${e.label}: only ${e.rated} rated so far`
  }
  const head = `new theme for you: ${e.label}`
  if (!e.parent) return head
  const i = model.post.space.index[`tag:${e.parent}`]
  const liked = i !== undefined && model.post.mean[i] > 0
  return liked ? `${head}, because you like ${e.parentLabel}` : `${head} (a kind of ${e.parentLabel})`
}

/**
 * k frontier picks by batch Thompson sampling (as exploreSlots: Thompson
 * 1933; Kandasamy et al. 2018), restricted to candidates that carry a
 * frontier element (frontierElements), with draws from
 * mulberry32(frontierSeed(week)) over a pool sorted by id. New themes and
 * authors have the widest posteriors (a child theme adds prior variance
 * 0.15² per unit; an unrated author's tier weight is uncertain), so Thompson
 * sampling shows them in proportion to their chance of being the best, which
 * is the principled form of a novelty bonus (Russo et al. 2018, §8). Each
 * pick names the element it introduces, theme before author; a child theme
 * is explained through its parent ("because you like Climate SF") because,
 * under the hierarchical prior, that is exactly why the model expects it to
 * land.
 *
 * Thin data: with no ratings every author is frontier, so the slot is a
 * Thompson pick over all candidates until ~3 books per author are rated;
 * themes only matter once David accepts candidate themes.
 */
export function frontierSlots<B extends BookRecord>(
  model: DiscoveryModel,
  books: B[],
  week: string,
  k: number,
  opts: FrontierOptions = {}
): FrontierItem<B>[] {
  const authors = opts.authors ?? []
  const excluded = new Set(opts.exclude ?? [])
  const pool = books
    .filter((b) => !excluded.has(b.id) && isCandidate(b, authors) && (!opts.eligible || opts.eligible(b)))
    .map((b) => ({ b, el: frontierElements(model, books, b, opts) }))
    .filter((p) => p.el.length > 0)
    .sort((a, b) => (a.b.id < b.b.id ? -1 : a.b.id > b.b.id ? 1 : 0))
  if (k <= 0 || pool.length === 0) return []
  const xs = pool.map((p) => vectorOf(model, p.b))
  const { mean, cov } = model.post
  const L = cholesky(cov)
  const rand = mulberry32(frontierSeed(week))
  const taken = new Set<number>()
  const out: FrontierItem<B>[] = []
  for (let slot = 0; slot < Math.min(k, pool.length); slot++) {
    const z = Array.from({ length: mean.length }, () => gaussian(rand))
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
    const r = ranked(model, pool[best].b, opts.taste, opts.themes)
    const el = pool[best].el[0]
    const text = frontierText(model, el)
    out.push({
      ...r,
      reasons: [
        { feature: el.kind === "theme" ? `theme:${el.key}` : el.kind === "genre" ? `tag:${el.key}` : "author", stars: 0, text },
        ...r.reasons,
      ],
      explanation: [text, ...r.reasons.map((x) => x.text)].join(" · "),
      sampledUtility: bestU,
      uncertainty: uncertaintyText(model, xs[best], opts.taste),
      frontier: el,
    })
  }
  return out
}

// ---- The stretch lane: nudges toward new genres and authors (plan J1) ----------------

/**
 * Plan J15 (David: "everything below might be themes or genres that are
 * similar but not yet rated"). A book is low for one of two reasons: the
 * model is confident you'd dislike it, or it simply doesn't know. Only the
 * second belongs in a stretch lane. Rule: confident dislike when even the
 * optimistic estimate, the 84th percentile of expected stars
 * r̄ + u + DISLIKE_Z·√Var(u) (model uncertainty only, no rating noise), is
 * below the like line. With the J14 correlated prior, a genre adjacent to
 * ones you rated keeps a wide Var(u) and stays in; a genre you rated down
 * three times does not.
 */
export const DISLIKE_Z = 1

export function isConfidentDislike(p: Pick<Prediction, "rating" | "utilityVar">): boolean {
  return p.rating + DISLIKE_Z * Math.sqrt(Math.max(0, p.utilityVar)) < LIKE_THRESHOLD
}

/** The same test from a stored BookPrediction (sd includes rating noise: Var(u) = sd² − NOISE.rating²). */
export function isConfidentDislikeStored(p: { rating: number; sd: number }): boolean {
  return isConfidentDislike({ rating: p.rating, utilityVar: p.sd * p.sd - NOISE.rating * NOISE.rating })
}

export interface StretchOptions extends Omit<ListOptions, "eligible" | "frontierGenres"> {
  /**
   * The lane's match_score cut-off (lib/themes horizonCutoff): a book is in
   * the lane when round(100·P(≥4★)) is below it.
   */
  cutoff: number
  /** At most this many books per author (default 1): a nudge list should widen authors, not deepen one. */
  maxPerAuthor?: number
}

/**
 * The stretch ("Horizon") list: buildList restricted to the lane, so the same
 * three slot kinds apply to the books the reader is least sure to enjoy:
 * exploit picks by expected stars with MMR diversity (Carbonell & Goldstein
 * 1998), Thompson explore slots (Agrawal & Goyal 2013), and a frontier slot
 * that now also counts under-rated base genres (J2). Elected (liked) books
 * are left out: they are already chosen. Evidence for the frontier (rated
 * books per genre/author) comes from every book, not only the lane.
 *
 * This replaces a hand-weighted priority (30·new genre + 24·new author +
 * 0.45·score + 6·award) whose constants had no likelihood behind them and
 * ignored the posterior's uncertainty; here every choice is a posterior
 * quantity, so ratings move it and the replay test can judge it.
 *
 * Per-author cap: buildList is asked for twice the list and the first
 * maxPerAuthor books of each author are kept in list order, so slot
 * positions are preserved as far as the cap allows.
 */
export function stretchList<B extends BookRecord>(
  model: DiscoveryModel,
  books: B[],
  opts: StretchOptions
): ListItem<B>[] {
  const k = Math.max(0, Math.floor(opts.k ?? 10))
  const cap = Math.max(1, Math.floor(opts.maxPerAuthor ?? 1))
  const retired = retiredGenres(model, books)
  const leadGenre = (b: BookRecord) => {
    const x = vectorOf(model, b)
    let best: string | null = null
    let v = 0
    for (const n of model.post.space.names)
      if (n.startsWith("tag:") && (x[model.post.space.index[n]] ?? 0) > v) {
        v = x[model.post.space.index[n]]
        best = n.slice(4)
      }
    return best
  }
  const inLane = (b: BookRecord) => {
    if (b.user_signal === "liked") return false
    const lead = leadGenre(b)
    if (lead && retired.has(lead)) return false
    const p = predict(model.post, vectorOf(model, b))
    return Math.round(100 * p.pLike) < opts.cutoff && !isConfidentDislike(p)
  }
  const k2 = 2 * k
  const list = buildList(model, books, {
    ...opts,
    k: k2,
    exploreK: opts.exploreK ?? Math.round(k2 * EXPLORE_SHARE),
    frontierK: opts.frontierK ?? (k >= 3 ? 2 * FRONTIER_SLOTS : 0),
    eligible: inLane,
    frontierGenres: true,
    explore: opts.explore ?? "ids",
    hints: opts.hints ? forStretch(opts.hints) : undefined,
  })
  // J8: order the lane by the calibrated rerank toward a one-step-out genre mix.
  const target = stretchTarget(model, books)
  const ordered = target ? calibratedOrder(model, list, target) : list
  const perAuthor = new Map<string, number>()
  const out: ListItem<B>[] = []
  for (const item of ordered) {
    if (out.length >= k) break
    const a = authorKey(item.book, opts.authors)
    const n = perAuthor.get(a) ?? 0
    if (n >= cap) continue
    perAuthor.set(a, n + 1)
    out.push(item)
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

// ---- Calibrated stretch (plan J8) -----------------------------------------------------

/** Share of the target mix moved one step out from your history (same budget as EXPLORE_SHARE). */
export const STRETCH_BETA = 0.2
/**
 * Stars per nat of KL(p* ‖ q̃) in the calibrated rerank: a list whose genre
 * mix is one nat further from the target must be half a star better in
 * expected rating, the smallest step a reader expresses.
 */
export const STRETCH_KL_STARS = 0.5

/**
 * Target genre mix one step out (plan J8):
 *   p*(g) = (1 − β) p_hist(g) + β · Σ_h p_hist(h) A_hg / Σ_{h,g'} p_hist(h) A_hg'
 * A_hg = co-occurrence cosine between genres h ≠ g over the catalogue (the
 * same O as the J14 prior kernel, without pseudo-counts' diagonal). So the
 * stretch share goes to genres that sit next to what you read, in
 * proportion to how much you read their neighbours: adjacent, not random
 * (serendipity is found near the profile: Kotkov, Wang & Veijalainen 2016).
 * Null when there is no history.
 */
export function stretchTarget(model: DiscoveryModel, books: BookRecord[], beta = STRETCH_BETA): Record<string, number> | null {
  const p = tagMix(model, historyBooks(books))
  const keys = Object.keys(p)
  if (keys.length === 0) return null
  const names = model.post.space.names
  const tagIdx = names.map((n, i) => (n.startsWith("tag:") ? i : -1)).filter((i) => i >= 0)
  const tags = tagIdx.map((i) => names[i].slice(4))
  const cross = tagIdx.map(() => new Array<number>(tagIdx.length).fill(0))
  for (const x of model.vectors.values()) {
    tagIdx.forEach((ia, a) => {
      const xa = x[ia] ?? 0
      if (xa === 0) return
      tagIdx.forEach((ib, b) => {
        const xb = x[ib] ?? 0
        if (xb !== 0) cross[a][b] += xa * xb
      })
    })
  }
  const spill: Record<string, number> = {}
  let total = 0
  tags.forEach((h, a) => {
    const ph = p[h] ?? 0
    if (ph <= 0) return
    tags.forEach((g, b) => {
      if (a === b || cross[a][b] === 0) return
      const o = cross[a][b] / Math.sqrt(cross[a][a] * cross[b][b])
      spill[g] = (spill[g] ?? 0) + ph * o
      total += ph * o
    })
  })
  const out: Record<string, number> = {}
  for (const g of new Set([...keys, ...Object.keys(spill)])) {
    const v = (1 - beta) * (p[g] ?? 0) + (total > 0 ? (beta * (spill[g] ?? 0)) / total : beta * (p[g] ?? 0))
    if (v > 0) out[g] = v
  }
  return out
}

function klTo(target: Record<string, number>, q: Record<string, number>): number {
  let kl = 0
  for (const [g, pg] of Object.entries(target)) {
    if (pg <= 0) continue
    const qt = (1 - CALIBRATION_ALPHA) * (q[g] ?? 0) + CALIBRATION_ALPHA * pg
    kl += pg * Math.log(pg / qt)
  }
  return kl
}

/**
 * Greedy calibrated rerank (Steck 2018, RecSys, eq. 4 with relevance in
 * stars): repeatedly add the item maximising
 *   Σ_{i∈S} E[stars_i] − STRETCH_KL_STARS · KL(p* ‖ q̃(S)).
 * Keeps the first item (the lane's best) in place; returns items reordered.
 */
export function calibratedOrder<B extends BookRecord, T extends RankedBook<B>>(
  model: DiscoveryModel,
  items: T[],
  target: Record<string, number>
): T[] {
  if (items.length <= 2) return items
  const rel = items.map((r) => model.post.ratingMean + r.prediction.utility)
  const mixes = items.map((r) => tagMix(model, [r.book]))
  const chosen: number[] = [0]
  const sum: Record<string, number> = { ...mixes[0] }
  let relSum = rel[0]
  while (chosen.length < items.length) {
    let best = -1
    let bestScore = -Infinity
    for (let i = 0; i < items.length; i++) {
      if (chosen.includes(i)) continue
      const n = chosen.length + 1
      const q: Record<string, number> = {}
      for (const g of new Set([...Object.keys(sum), ...Object.keys(mixes[i])])) q[g] = ((sum[g] ?? 0) + (mixes[i][g] ?? 0)) / n
      const score = relSum + rel[i] - STRETCH_KL_STARS * klTo(target, q)
      if (score > bestScore + 1e-12) {
        bestScore = score
        best = i
      }
    }
    chosen.push(best)
    relSum += rel[best]
    for (const [g, v] of Object.entries(mixes[best])) sum[g] = (sum[g] ?? 0) + v
  }
  return chosen.map((i) => items[i])
}

// ---- Stop rule (plan J13) and list metrics (plan J12) ------------------------------------

/** Below this posterior P(genre weight > 0), after FRONTIER_MAX_RATED rated books, a genre is retired from stretch nudges. */
export const RETIRE_P = 0.2

/**
 * Genres to stop nudging (J13): at least FRONTIER_MAX_RATED rated books carry
 * the tag, and the posterior says P(w_g > 0) = Φ(μ_g/σ_g) < RETIRE_P. Three
 * ratings is when the frontier element ends (frontierElements); this is the
 * matching exit for a genre you tried and didn't take to. It is a posterior
 * statement, so a later 5★ book in the genre can bring it back.
 */
export function retiredGenres(model: DiscoveryModel, books: BookRecord[]): Set<string> {
  const out = new Set<string>()
  const rated = books.filter((b) => (b.rating ?? 0) > 0)
  const { names, index } = model.post.space
  for (const name of names) {
    if (!name.startsWith("tag:")) continue
    const i = index[name]
    const n = rated.filter((b) => (vectorOf(model, b)[i] ?? 0) >= FRONTIER_PRESENT).length
    if (n < FRONTIER_MAX_RATED) continue
    const sd = Math.sqrt(Math.max(1e-12, model.post.cov[i][i]))
    if (normCdf(model.post.mean[i] / sd) < RETIRE_P) out.add(name.slice(4))
  }
  return out
}

export interface ListMetrics {
  /** Distinct base genres carried (feature ≥ FRONTIER_PRESENT) across the list. */
  coverage: number
  /** 1 − mean pairwise similarity (Vargas & Castells 2011's intra-list diversity), 0 for < 2 items. */
  diversity: number
  /** KL(target ‖ list mix) when a target is given (Steck 2018), else null. */
  kl: number | null
}

/** Beyond-accuracy metrics of a list (plan J12), for replay reports and tests. */
export function listMetrics(
  model: DiscoveryModel,
  list: (BookRecord | { book: BookRecord })[],
  authors: Author[],
  target?: Record<string, number> | null
): ListMetrics {
  const bs = list.map((x) => ("book" in x ? x.book : x))
  const { names, index } = model.post.space
  const genres = new Set<string>()
  for (const b of bs) {
    const x = vectorOf(model, b)
    for (const n of names) if (n.startsWith("tag:") && (x[index[n]] ?? 0) >= FRONTIER_PRESENT) genres.add(n)
  }
  const profiles = bs.map((b) => similarityProfile(b, authors))
  let sum = 0
  let pairs = 0
  for (let i = 0; i < profiles.length; i++)
    for (let j = i + 1; j < profiles.length; j++) {
      sum += profileSimilarity(profiles[i], profiles[j])
      pairs++
    }
  return {
    coverage: genres.size,
    diversity: pairs ? 1 - sum / pairs : 0,
    kl: target ? klTo(target, tagMix(model, bs)) : null,
  }
}

// ---- J11: live scouting --------------------------------------------------------

/** Upper quantile for ordering scouted books (z = 1, as author suggestions' Bayes-UCB, expansion.UCB_Z). */
export const SCOUT_UCB_Z = 1

/**
 * Screens books from a live theme search before they join the catalogue
 * (plan J11). The search engine returns whatever matches the query text, so:
 *   1. a book whose tags are only the query's fallback tags carries no
 *      evidence beyond the search hit: its subjects mapped to none of the
 *      reader's genres, so the model would score it from the query alone.
 *      It is dropped;
 *   2. a confident dislike (84th percentile of stars below the like line,
 *      J15) is dropped: showing it teaches nothing the model doesn't know;
 *   3. the rest are ordered by Bayes-UCB, μ + z·σ of utility (Kaufmann,
 *      Cappé & Garivier 2012): scouting is exploration, so plausible upside
 *      counts, and the reader sees the most promising `limit`.
 * Dedupe against the catalogue stays in live-catalog.mergeFetchedBooks.
 */
export function screenScouted(
  model: DiscoveryModel,
  found: BookRecord[],
  opts: { fallbackTags?: string[]; limit?: number } = {}
): BookRecord[] {
  const fb = new Set(opts.fallbackTags ?? [])
  const scored: { book: BookRecord; ucb: number }[] = []
  for (const b of found) {
    const tags = b.tags ?? []
    if (fb.size > 0 && tags.every((t) => fb.has(t))) continue
    const p = predict(model.post, model.featuresOf(b))
    if (isConfidentDislike(p)) continue
    scored.push({ book: b, ucb: p.utility + SCOUT_UCB_Z * Math.sqrt(Math.max(0, p.utilityVar)) })
  }
  scored.sort((a, b) => b.ucb - a.ucb || (a.book.id < b.book.id ? -1 : a.book.id > b.book.id ? 1 : 0))
  return scored.slice(0, opts.limit ?? scored.length).map((s) => s.book)
}
