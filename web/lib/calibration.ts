/*
 * The calibration deck: which questions to ask the reader next, how much
 * each would teach the preference model, and when to stop asking.
 *
 * All taste lives in the Bayesian model (lib/model). A question is an
 * observation through one of the model's own likelihoods:
 *
 *   triage card   pass / radar / must = which interval u + ε falls in, with
 *                 cuts TRIAGE_CUTS and ε ~ N(0, NOISE.triage²)  (ordinal probit)
 *   A/B matchup   u_a − u_b + ε > 0, ε ~ N(0, pairNoiseSd(k)²)  (Thurstone pairwise probit;
 *                 k = sides that are catalogue books, whose own residual
 *                 appeal adds BOOK_RESIDUAL² each; archetypes add none)
 *
 * where u = wᵀx and w ~ N(μ, Σ) is the current posterior. The value of a
 * question is the mutual information I(y; w) between its answer and w
 * (Lindley 1956; MacKay 1992). Since y depends on w only through u = aᵀw,
 * I(y; w) = I(y; u) with u ~ N(aᵀμ, aᵀΣa), a one-dimensional integral we
 * compute exactly by Gauss–Hermite quadrature (20 nodes) rather than with
 * Houlsby et al.'s (2011) closed-form BALD approximation, which exists only
 * for the binary case. For the pairwise probit this *is* BALD on x_a − x_b,
 * just without the approximation error (≈1–2 %, see the tests).
 *
 * Batches are chosen greedily under fantasised updates: after each pick the
 * covariance is replaced by its expectation over the pick's possible answers
 * (the same ADF moment-matching update the model applies, averaged over the
 * predictive), so the next pick favours what the first does not already
 * teach. The (1 − 1/e) guarantee for greedy selection (Krause & Guestrin
 * 2005, "Near-optimal nonmyopic value of information in graphical models",
 * UAI) holds for the exact mutual information between w and a set of
 * observations that are conditionally independent given w, which is
 * submodular. Here each step scores exact one-question MI but conditions on
 * earlier picks through the ADF/Gaussian fantasy (expected covariance), so
 * the batch objective is only approximately that MI and the bound holds
 * only approximately. Ties break deterministically.
 *
 * Fixes B4 (A/B runaway): matchups are generated from archetypes, catalogue
 * books and read-book duels, a pair already answered is never dealt again,
 * and each answer is a probit observation whose effect shrinks as Σ does.
 * Fixes B8 (Radar counted as evidence): a Radar answer is the middle
 * interval of the ordinal likelihood, so it pulls the mean toward that band
 * and shrinks variance only as much as the likelihood says; contradicting
 * answers pull in opposite directions instead of counting as agreement.
 */
import type { BookRecord, FeedbackEntry, PairRecord, PairSide } from "./types"
import { couldHaveRead } from "./backlist"
import {
  type ArchetypeMatchup,
  type ArchetypeSide,
  type Model,
  type Posterior,
  type Vec,
  ARCHETYPES,
  NOISE,
  TAG_SCALE,
  TRIAGE_CUTS,
  dot,
  logDet,
  matVec,
  normCdf,
  pairNoiseSd,
  sub,
  truncatedMoments,
} from "./model"

// ---- Archetypes -------------------------------------------------------------

/*
 * The four hand-written archetype pairs live in lib/model/archetypes.ts (the
 * model defaults its `legacyPairs` to them, and model.py mirrors them).
 * Re-exported here for the deck. pickMatchups pairs every archetype side
 * with every other, not just these four.
 */
export { ARCHETYPES, LEGACY_PAIRS } from "./model"
export type { ArchetypeMatchup, ArchetypeSide } from "./model"

// ---- Information --------------------------------------------------------------

/**
 * Gauss–Hermite nodes and weights for ∫ e^{−x²} f(x) dx (Golub & Welsch
 * 1969; computed by Newton's method on the Hermite recurrence, Press et al.,
 * Numerical Recipes §4.6). 20 nodes integrate polynomials to degree 39; the
 * probit integrands here are smooth on the scale s ≥ 0.8 while the prior
 * spread of u is ≤ ~1, so 20 nodes are accurate to ~1e-6 bits (tested
 * against a dense trapezoid rule).
 */
function gaussHermite(n: number): { x: number[]; w: number[] } {
  const x = new Array<number>(n).fill(0)
  const w = new Array<number>(n).fill(0)
  const m = Math.floor((n + 1) / 2)
  const PIM4 = Math.pow(Math.PI, -0.25)
  let z = 0
  for (let i = 0; i < m; i++) {
    if (i === 0) z = Math.sqrt(2 * n + 1) - 1.85575 * Math.pow(2 * n + 1, -0.16667)
    else if (i === 1) z -= (1.14 * Math.pow(n, 0.426)) / z
    else if (i === 2) z = 1.86 * z - 0.86 * x[0]
    else if (i === 3) z = 1.91 * z - 0.91 * x[1]
    else z = 2 * z - x[i - 2]
    let pp = 0
    for (let it = 0; it < 100; it++) {
      let p1 = PIM4
      let p2 = 0
      for (let j = 1; j <= n; j++) {
        const p3 = p2
        p2 = p1
        p1 = z * Math.sqrt(2 / j) * p2 - Math.sqrt((j - 1) / j) * p3
      }
      pp = Math.sqrt(2 * n) * p2
      const z1 = z
      z = z1 - p1 / pp
      if (Math.abs(z - z1) <= 1e-14) break
    }
    x[i] = z
    x[n - 1 - i] = -z
    w[i] = 2 / (pp * pp)
    w[n - 1 - i] = w[i]
  }
  return { x, w }
}

const GH = gaussHermite(20)
const SQRT_PI = Math.sqrt(Math.PI)

function entropyBits(ps: number[]): number {
  let h = 0
  for (const p of ps) if (p > 1e-300) h -= p * Math.log2(p)
  return h
}

/** P(answer = k | u) for an ordinal probit with sorted cut points and noise sd s. */
function outcomeProbs(u: number, cuts: number[], s: number): number[] {
  const out: number[] = []
  let prev = 0
  for (const c of cuts) {
    const cdf = normCdf((c - u) / s)
    out.push(Math.max(0, cdf - prev))
    prev = cdf
  }
  out.push(Math.max(0, 1 - prev))
  return out
}

/**
 * Mutual information (bits) between an ordinal probit answer and w, when
 * u = aᵀw ~ N(m, v): answer k ⇔ u + ε ∈ (cuts[k−1], cuts[k]], ε ~ N(0, s²).
 * I = H(E_u p(y|u)) − E_u H(p(y|u)); the first term is closed-form (the
 * predictive is probit with sd √(v + s²)), the second by Gauss–Hermite.
 * With one cut this is exactly the quantity BALD approximates.
 */
export function ordinalInfoBits(m: number, v: number, s: number, cuts: number[]): number {
  if (!(v > 1e-12)) return 0
  const marginal = outcomeProbs(m, cuts, Math.sqrt(v + s * s))
  let expectedH = 0
  const spread = Math.sqrt(2 * v)
  for (let i = 0; i < GH.x.length; i++) {
    expectedH += (GH.w[i] / SQRT_PI) * entropyBits(outcomeProbs(m + spread * GH.x[i], cuts, s))
  }
  return Math.max(0, entropyBits(marginal) - expectedH)
}

/**
 * Expected rank-one shrink κ of the ADF update for this question, averaged
 * over its answers: E[Σ'] = Σ − κ·Σa(Σa)ᵀ. With z = u + ε ~ N(m, S²),
 * S² = v + s², the model's update after answer k is
 * Σ − (S² − Var(z | k))/S⁴ · Σa(Σa)ᵀ (posterior.ts updateLinear), so
 * κ = Σ_k P_k (S² − Var(z | k))/S⁴ = Var_k(E[z | k]) / S⁴.
 * The posterior mean is a martingale, so the fantasy leaves μ alone.
 */
export function expectedShrink(m: number, v: number, s: number, cuts: number[]): number {
  if (!(v > 1e-12)) return 0
  const S2 = v + s * s
  const S = Math.sqrt(S2)
  const edges = [-Infinity, ...cuts, Infinity]
  const probs = outcomeProbs(m, cuts, S)
  let k = 0
  for (let i = 0; i < probs.length; i++) {
    if (probs[i] < 1e-15) continue
    const t = truncatedMoments(m, S, edges[i], edges[i + 1])
    k += probs[i] * (S2 - t.variance)
  }
  return Math.max(0, k) / (S2 * S2)
}

const TRIAGE_CUT_LIST = [TRIAGE_CUTS.passBelow, TRIAGE_CUTS.mustAbove]
const PAIR_CUT_LIST = [0]

export type QuestionKind = "triage" | "pair"

/**
 * Cuts and noise of a question. A pair's noise depends on how many sides are
 * catalogue books (pairNoiseSd); `s` overrides the default, which for "pair"
 * is the archetype-vs-archetype noise NOISE.pair.
 */
function questionSpec(kind: QuestionKind, s?: number): { cuts: number[]; s: number } {
  return kind === "triage"
    ? { cuts: TRIAGE_CUT_LIST, s: s ?? NOISE.triage }
    : { cuts: PAIR_CUT_LIST, s: s ?? NOISE.pair }
}

/**
 * Expected information (bits) of asking `kind` about direction a at the
 * current posterior. For a matchup pass its noise (matchupNoise) as `s`.
 */
export function questionBits(post: Posterior, a: Vec, kind: QuestionKind, s?: number): number {
  const spec = questionSpec(kind, s)
  return ordinalInfoBits(dot(a, post.mean), Math.max(0, dot(a, matVec(post.cov, a))), spec.s, spec.cuts)
}

// ---- "Have you read it?" cards (plan B7) ---------------------------------------------

/*
 * A triage card for a book the reader could already have read (a backlist
 * book, or any book already released) has a fourth answer, "Already read",
 * after which the deck asks for a rating (workspace rate prompt). Whether the
 * reader has read it, R, is part of the answer. Assuming R is independent of
 * w (whether you happened to read a book says little about how your taste
 * weights sit, given its features),
 *
 *   I(answer; w) = I(R; w) + I(Y; w | R) = ρ·I_rating + (1 − ρ)·I_triage,
 *
 * with ρ = P(already read), I_rating the information of one rating (Gaussian,
 * noise NOISE.rating: ½·log₂(1 + v/0.8²)) and I_triage the ordinal triage
 * information. A rating is the model's strongest likelihood, so books that
 * could have been read win ties against upcoming ones in proportion to ρ.
 * The fantasised covariance update is the same mixture:
 * κ = ρ/(v + 0.8²) + (1 − ρ)·κ_triage (a Gaussian observation shrinks by
 * exactly 1/S²). Independence is optimistic (people read what they expect
 * to like), which only matters once ρ is large.
 */

/**
 * Beta prior on P(already read) for a released book dealt as a card:
 * Beta(1, 3), mean 0.25 and worth 4 answers. David tracks a 28-author SF
 * roster and the backlist starts with those authors' books of the last year,
 * so a quarter is a fair guess; 4 pseudo-answers let his own answers take
 * over after one or two rounds (Gelman et al. 2013, BDA3 §2.4, conjugate
 * Beta–Bernoulli).
 */
export const READ_PRIOR = { read: 1, unread: 3 } as const

/**
 * Posterior mean of P(already read) for a card about a book that could have
 * been read, from the deck's own answers: `mark-read` entries (Already read)
 * against `calibrate-*` entries (triage) on books that `couldHaveRead`.
 */
export function alreadyReadChance(
  books: Pick<BookRecord, "id" | "origin" | "release_date">[],
  history: FeedbackEntry[] | undefined,
  todayIso?: string | null
): number {
  const eligible = new Set(books.filter((b) => couldHaveRead(b, todayIso)).map((b) => b.id))
  let read = 0
  let unread = 0
  for (const f of history ?? []) {
    if (!f.book_id || !eligible.has(f.book_id)) continue
    if (f.action === "mark-read") read++
    else if (f.action.startsWith("calibrate-")) unread++
  }
  return (READ_PRIOR.read + read) / (READ_PRIOR.read + READ_PRIOR.unread + read + unread)
}

/** ρ per book for pickTriageRound / triageProbe: alreadyReadChance for books that could have been read, else 0. */
export function readChanceOf(
  books: Pick<BookRecord, "id" | "origin" | "release_date">[],
  history: FeedbackEntry[] | undefined,
  todayIso?: string | null
): (b: Pick<BookRecord, "origin" | "release_date">) => number {
  const rho = alreadyReadChance(books, history, todayIso)
  return (b) => (couldHaveRead(b, todayIso) ? rho : 0)
}

/** Information (bits) of one rating about w when u ~ N(·, v): Gaussian, noise NOISE.rating. */
export function ratingInfoBits(v: number): number {
  return v > 1e-12 ? 0.5 * Math.log2(1 + v / (NOISE.rating * NOISE.rating)) : 0
}

/** Bits of a triage card that is answered "Already read" (then rated) with probability rho. */
export function triageCardBits(m: number, v: number, rho = 0): number {
  const t = ordinalInfoBits(m, v, NOISE.triage, TRIAGE_CUT_LIST)
  return rho > 0 ? rho * ratingInfoBits(v) + (1 - rho) * t : t
}

/** Expected shrink κ of such a card (see expectedShrink), the same mixture. */
function triageCardShrink(m: number, v: number, rho = 0): number {
  const t = expectedShrink(m, v, NOISE.triage, TRIAGE_CUT_LIST)
  return rho > 0 ? rho / (v + NOISE.rating * NOISE.rating) + (1 - rho) * t : t
}

/** describeProbe for a triage card, with the read chance rho of its book (frozen cards). */
export function triageProbe(model: Pick<Model, "post">, x: Vec, rho = 0): Probe {
  const post = model.post
  const probe = describeProbe(model, x, "triage")
  const v = Math.max(0, dot(x, matVec(post.cov, x)))
  return { ...probe, bits: triageCardBits(dot(x, post.mean), v, rho) }
}

// ---- Greedy batch ---------------------------------------------------------------

interface Candidate<T> {
  item: T
  key: string
  a: Vec
  kind: QuestionKind
  /** Noise sd of the answer (default: questionSpec(kind)). */
  s?: number
  /** Higher first among equal-information candidates. */
  tie: number
  /** Ids this candidate uses; two picks in one round may not share any. */
  uses?: string[]
  /** Triage only: P(answered "Already read", then rated); see triageCardBits. */
  rho?: number
}

function candidateBits<T>(c: Candidate<T>, m: number, v: number): number {
  if (c.kind === "triage" && c.rho) return triageCardBits(m, v, c.rho)
  const { cuts, s } = questionSpec(c.kind, c.s)
  return ordinalInfoBits(m, v, s, cuts)
}

function candidateShrink<T>(c: Candidate<T>, m: number, v: number): number {
  if (c.kind === "triage" && c.rho) return triageCardShrink(m, v, c.rho)
  const { cuts, s } = questionSpec(c.kind, c.s)
  return expectedShrink(m, v, s, cuts)
}

/** Bits within this of each other count as a tie (quadrature noise is ~1e-6). */
const TIE_BITS = 1e-6

function greedyRound<T>(post: Posterior, cands: Candidate<T>[], k: number): { c: Candidate<T>; bits: number }[] {
  const n = cands.length
  const m = cands.map((c) => dot(c.a, post.mean))
  const Sa = cands.map((c) => matVec(post.cov, c.a))
  const v = cands.map((c, i) => Math.max(0, dot(c.a, Sa[i])))
  const taken = new Array<boolean>(n).fill(false)
  const used = new Set<string>()
  const out: { c: Candidate<T>; bits: number }[] = []
  while (out.length < k) {
    let best = -1
    let bestBits = -Infinity
    for (let i = 0; i < n; i++) {
      if (taken[i] || (cands[i].uses ?? []).some((u) => used.has(u))) continue
      const bits = candidateBits(cands[i], m[i], v[i])
      const better =
        best < 0 ||
        bits > bestBits + TIE_BITS ||
        (bits > bestBits - TIE_BITS &&
          (cands[i].tie > cands[best].tie ||
            (cands[i].tie === cands[best].tie && cands[i].key < cands[best].key)))
      if (better) {
        best = i
        bestBits = bits
      }
    }
    if (best < 0) break
    taken[best] = true
    for (const u of cands[best].uses ?? []) used.add(u)
    out.push({ c: cands[best], bits: bestBits })
    // Fantasise: Σ ← Σ − κ·Σa_b(Σa_b)ᵀ, applied to every remaining Σa_i and v_i.
    const kappa = candidateShrink(cands[best], m[best], v[best])
    if (kappa <= 0) continue
    const Sb = Sa[best].slice()
    for (let i = 0; i < n; i++) {
      if (taken[i]) continue
      const c = dot(cands[i].a, Sb)
      if (c === 0) continue
      v[i] = Math.max(0, v[i] - kappa * c * c)
      const row = Sa[i]
      for (let j = 0; j < row.length; j++) row[j] -= kappa * c * Sb[j]
    }
  }
  return out
}

// ---- Probes and certainty -----------------------------------------------------------

export interface Probe {
  /** The subgenres this card asks about, least certain first (sd in slider units). */
  tags: { tag: string; sd: number }[]
  bits: number
}

/** Tag loadings below this are background (e.g. one author tag) and not shown. */
const PROBE_MIN_LOADING = 0.1
/** At most this many tags per card, as the old deck showed (3 own tags + 1). */
const PROBE_MAX_TAGS = 4

/**
 * What a card asks about: the subgenre features it loads on (|x_i| ≥ 0.1),
 * each with its posterior sd on the 0.2–2.0 slider scale (as tagWeightView:
 * √Σᵢᵢ / TAG_SCALE, rounded to 3 places), least certain first; ties by
 * loading, then name. `bits` = expected information of asking it now.
 * For a matchup pass x = x_a − x_b, kind "pair" and its noise `s`
 * (matchupNoise), or use matchupProbe.
 */
export function describeProbe(model: Pick<Model, "post">, x: Vec, kind: QuestionKind = "triage", s?: number): Probe {
  const post = model.post
  const tags: { tag: string; sd: number; load: number }[] = []
  for (const t of post.space.tags) {
    const i = post.space.index[`tag:${t}`]
    const load = Math.abs(x[i] ?? 0)
    if (load < PROBE_MIN_LOADING) continue
    tags.push({ tag: t, sd: Math.round((Math.sqrt(Math.max(0, post.cov[i][i])) / TAG_SCALE) * 1000) / 1000, load })
  }
  tags.sort((p, q) => q.sd - p.sd || q.load - p.load || p.tag.localeCompare(q.tag))
  return {
    tags: tags.slice(0, PROBE_MAX_TAGS).map(({ tag, sd }) => ({ tag, sd })),
    bits: questionBits(post, x, kind, s),
  }
}

/**
 * Share of prior uncertainty about the reader's subgenre weights that has
 * been removed, 0–1:
 *
 *   certainty = 1 − (det Σ_T / det Σ₀,T)^(1/(2d))
 *
 * over the d tag features T (marginal block of Σ). det Σ is the volume of
 * the uncertainty ellipsoid (entropy = ½ log det + const), so this is one
 * minus the geometric-mean shrink of the posterior sd along its principal
 * axes. It counts correlated knowledge (a matchup teaching a − b) that a
 * mean of diagonal sds would miss, and stays on the sd scale of the old
 * meter (1 − σ/σ₀). Drift can push Σ above the prior after long silence;
 * the value is clamped to [0, 1].
 */
export function certainty(model: Pick<Model, "post">): number {
  const post = model.post
  const idx = post.space.tags.map((t) => post.space.index[`tag:${t}`])
  const d = idx.length
  if (d === 0) return 0
  const block = idx.map((i) => idx.map((j) => post.cov[i][j]))
  let logPrior = 0
  for (const i of idx) logPrior += Math.log(post.priorVariance[i])
  // J14: the tag prior is correlated; measure shrinkage against its own log det.
  if (post.priorTagLogDet !== undefined && Number.isFinite(post.priorTagLogDet)) logPrior = post.priorTagLogDet
  const ld = logDet(block)
  if (!Number.isFinite(ld)) return 1
  const c = 1 - Math.exp((ld - logPrior) / (2 * d))
  return Math.max(0, Math.min(1, c))
}

// ---- Triage rounds ---------------------------------------------------------------------

export interface CardPick<T> {
  item: T
  /** Marginal expected bits given the earlier picks of the round (fantasised). */
  bits: number
  /** Card label; `probe.bits` equals `bits`. */
  probe: Probe
}

export interface TriageOptions<B> {
  /** Higher first among equally informative cards (e.g. match_score). */
  tiebreak?: (book: B) => number
  /** Book ids not to deal (e.g. cards just skipped). */
  exclude?: Iterable<string>
  /**
   * P(the reader has already read it) per book (readChanceOf): such a card
   * can come back as a rating, worth more than a triage answer (plan B7).
   * Default 0 for every book: plain triage cards.
   */
  readChance?: (book: B) => number
}

/** Unread, unshelved, unrated books with no signal yet: the triage pool. */
export function isTriageCandidate(b: BookRecord): boolean {
  return !b.user_signal && !b.reading_status && !((b.rating ?? 0) > 0) && !b.is_cataloged
}

function vectorOf(model: Pick<Model, "vectors" | "featuresOf">, b: BookRecord): Vec {
  return model.vectors.get(b.id) ?? model.featuresOf(b)
}

/**
 * The k triage cards (pass / radar / must, or "Already read" for books that
 * could have been read) expected to teach the model the most together. Exact
 * ordinal mutual information, mixed with a rating's information by
 * `readChance` (triageCardBits), greedy under fantasised updates; ties by
 * `tiebreak` (higher first) then book id.
 */
export function pickTriageRound<B extends BookRecord>(
  model: Pick<Model, "post" | "vectors" | "featuresOf">,
  books: B[],
  k = 3,
  opts: TriageOptions<B> = {}
): CardPick<B>[] {
  const exclude = new Set(opts.exclude ?? [])
  const cands: Candidate<B>[] = books
    .filter((b) => isTriageCandidate(b) && !exclude.has(b.id))
    .map((b) => ({
      item: b,
      key: b.id,
      a: vectorOf(model, b),
      kind: "triage",
      tie: opts.tiebreak?.(b) ?? 0,
      rho: opts.readChance?.(b) ?? 0,
    }))
  return greedyRound(model.post, cands, k).map(({ c, bits }) => ({
    item: c.item,
    bits,
    probe: { ...describeProbe(model, c.a, "triage"), bits },
  }))
}

// ---- Matchups -----------------------------------------------------------------------

export type MatchupKind = "archetype" | "catalogue" | "duel"

export interface MatchupSide {
  title: string
  sub: string
  tags: string[]
  book_id?: string
}

/** Same shape as the deck's TasteMatchup, plus where it came from. */
export interface Matchup {
  /** Stable, order-independent: `pair:` + pairKey. */
  id: string
  kind: MatchupKind
  /** The question to show: duels ask about books already read. */
  prompt: string
  a: MatchupSide
  b: MatchupSide
}

export const MATCHUP_PROMPTS: Record<MatchupKind, string> = {
  archetype: "Which would you rather read?",
  catalogue: "Which would you rather read next?",
  duel: "Which did you enjoy more?",
}

function sideKey(s: { title: string; book_id?: string }): string {
  return s.book_id ? `book:${s.book_id}` : `arch:${s.title.trim().toLowerCase()}`
}

/** Order-independent key of an A/B pair (book id when known, else title). */
export function pairKey(a: { title: string; book_id?: string }, b: { title: string; book_id?: string }): string {
  return [sideKey(a), sideKey(b)].sort().join("|")
}

/**
 * Keys of every pair the reader has answered, from feedback_history:
 * `pair` records, plus legacy entries that only name the winner of one of
 * the `legacy` archetype pairs.
 */
export function answeredPairKeys(
  history: FeedbackEntry[] | undefined,
  legacy: ArchetypeMatchup[] = ARCHETYPES
): Set<string> {
  const out = new Set<string>()
  for (const f of history ?? []) {
    if (f.action !== "matchup") continue
    if (f.pair) {
      out.add(pairKey(f.pair.a, f.pair.b))
      continue
    }
    const m = legacy.find((p) => p.a.title === f.target || p.b.title === f.target)
    if (m) out.add(pairKey(m.a, m.b))
  }
  return out
}

/** The pair record to log for an answer (feedback_history entry `pair`, action "matchup"). */
export function pairRecord(m: Matchup | ArchetypeMatchup, winner: "a" | "b"): PairRecord {
  const side = (s: MatchupSide | ArchetypeSide): PairSide => {
    const out: PairSide = { title: s.title, tags: s.tags.slice() }
    if ("book_id" in s && s.book_id) out.book_id = s.book_id
    return out
  }
  return { a: side(m.a), b: side(m.b), winner }
}

export interface MatchupOptions {
  /**
   * Catalogue and duel pairs are formed among the N books of each pool with
   * the largest utility variance aᵀΣa. Var(u_a − u_b) ≤ (σ_a + σ_b)², so
   * the most informative pairs are among the most uncertain books; 24 books
   * give 276 pairs per pool, which keeps a round O(N·d²) for 1,000 books.
   */
  topN?: number
  /** Matchup ids not to deal (e.g. just skipped). */
  exclude?: Iterable<string>
}

const DEFAULT_TOP_N = 24

function bookSide(b: BookRecord): MatchupSide {
  return { title: b.title, sub: b.author, tags: (b.tags ?? []).slice(), book_id: b.id }
}

function hasRead(b: BookRecord): boolean {
  return (b.rating ?? 0) > 0 || b.reading_status === "read"
}

/** Not read, not abandoned, not dismissed: something the reader might still pick up. */
function isCatalogueCandidate(b: BookRecord): boolean {
  return !hasRead(b) && b.reading_status !== "dnf" && b.user_signal !== "dismissed" && !b.is_cataloged
}

const ratingOf = (b: BookRecord) => Number(b.rating ?? 0)

/**
 * A duel is worth asking only if the ratings do not already answer it:
 * deriveObservations drops an answer between two rated books whose ratings
 * differ (it would re-observe both books' residuals, which the ratings
 * already saw). Allowed: equal ratings (a tie the half-star scale hides), or
 * at least one side read but unrated.
 */
function duelAllowed(p: BookRecord, q: BookRecord): boolean {
  const rp = ratingOf(p)
  const rq = ratingOf(q)
  return !(rp > 0 && rq > 0 && rp !== rq)
}

/** Read books that can be in at least one allowed duel (before the topN cut, so it is not wasted). */
function duelPool(read: BookRecord[]): BookRecord[] {
  const unrated = read.filter((b) => !(ratingOf(b) > 0)).length
  const perRating = new Map<number, number>()
  for (const b of read) if (ratingOf(b) > 0) perRating.set(ratingOf(b), (perRating.get(ratingOf(b)) ?? 0) + 1)
  return read.filter((b) => {
    const r = ratingOf(b)
    if (!(r > 0)) return read.length > 1
    return unrated > 0 || (perRating.get(r) ?? 0) > 1
  })
}

/**
 * The k A/B matchups expected to teach the most together, from three pools:
 *  - archetype: every pair of distinct archetype sides (4 pairs → 8 sides → 28);
 *  - catalogue: pairs of books the reader might still read ("which next?");
 *  - duel: pairs of books the reader has read or rated ("which did you enjoy
 *    more?"), which put ratings on one scale (Thurstone 1927; Bradley &
 *    Terry 1952) and are logged as `pair` records with book ids. Only pairs
 *    the ratings leave open: equal ratings, or a side read but unrated
 *    (duelAllowed).
 * Answered pairs (`answered`, from answeredPairKeys) are never dealt again.
 * Score = BALD on x_a − x_b (exact pairwise-probit MI with noise
 * pairNoiseSd: 0 book sides for archetypes, 2 for catalogue and duel); greedy
 * under fantasised updates; no side appears twice in one round; ties by
 * kind (archetype, catalogue, duel) then id.
 */
export function pickMatchups(
  model: Pick<Model, "post" | "vectors" | "featuresOf" | "sideVector">,
  books: BookRecord[],
  archetypes: ArchetypeMatchup[] = ARCHETYPES,
  answered: Set<string> = new Set(),
  k = 3,
  opts: MatchupOptions = {}
): CardPick<Matchup>[] {
  const topN = opts.topN ?? DEFAULT_TOP_N
  const exclude = new Set(opts.exclude ?? [])
  const cands: Candidate<Matchup>[] = []
  const tieOf: Record<MatchupKind, number> = { archetype: 2, catalogue: 1, duel: 0 }

  const add = (kind: MatchupKind, a: MatchupSide, b: MatchupSide, xa: Vec, xb: Vec, bookSides: number) => {
    const key = pairKey(a, b)
    const id = `pair:${key}`
    if (answered.has(key) || exclude.has(id)) return
    const d = sub(xa, xb)
    if (d.every((x) => Math.abs(x) < 1e-12)) return // indistinguishable to the model
    cands.push({
      item: { id, kind, prompt: MATCHUP_PROMPTS[kind], a, b },
      key: id,
      a: d,
      kind: "pair",
      s: pairNoiseSd(bookSides),
      tie: tieOf[kind],
      uses: [sideKey(a), sideKey(b)],
    })
  }

  // Archetypes: every distinct side against every other.
  const sides: ArchetypeSide[] = []
  for (const m of archetypes) {
    for (const s of [m.a, m.b]) if (!sides.some((x) => sideKey(x) === sideKey(s))) sides.push(s)
  }
  const sideVecs = sides.map((s) => model.sideVector({ title: s.title, tags: s.tags }))
  for (let i = 0; i < sides.length; i++) {
    for (let j = i + 1; j < sides.length; j++) {
      add("archetype", { ...sides[i], tags: sides[i].tags.slice() }, { ...sides[j], tags: sides[j].tags.slice() }, sideVecs[i], sideVecs[j], 0)
    }
  }

  // Books: the topN most uncertain of each pool, then all pairs among them.
  const post = model.post
  const mostUncertain = (pool: BookRecord[]) =>
    pool
      .map((b) => {
        const x = vectorOf(model, b)
        return { b, x, v: dot(x, matVec(post.cov, x)) }
      })
      .sort((p, q) => q.v - p.v || p.b.id.localeCompare(q.b.id))
      .slice(0, topN)
  const pairUp = (
    kind: MatchupKind,
    pool: { b: BookRecord; x: Vec }[],
    allowed: (p: BookRecord, q: BookRecord) => boolean = () => true
  ) => {
    for (let i = 0; i < pool.length; i++) {
      for (let j = i + 1; j < pool.length; j++) {
        // Order sides by id so a pair always shows the same way round.
        const [p, q] = pool[i].b.id < pool[j].b.id ? [pool[i], pool[j]] : [pool[j], pool[i]]
        // Both sides are catalogue books: each carries its own residual.
        if (allowed(p.b, q.b)) add(kind, bookSide(p.b), bookSide(q.b), p.x, q.x, 2)
      }
    }
  }
  pairUp("catalogue", mostUncertain(books.filter(isCatalogueCandidate)))
  pairUp("duel", mostUncertain(duelPool(books.filter(hasRead))), duelAllowed)

  return greedyRound(post, cands, k).map(({ c, bits }) => ({
    item: c.item,
    bits,
    probe: { ...describeProbe(model, c.a, "pair", c.s), bits },
  }))
}

function isBookSide(model: Pick<Model, "vectors">, s: MatchupSide | ArchetypeSide): boolean {
  return "book_id" in s && !!s.book_id && model.vectors.has(s.book_id)
}

/** Noise sd of a matchup's answer: pairNoiseSd of its number of catalogue-book sides (as the model applies it). */
export function matchupNoise(model: Pick<Model, "vectors">, m: Matchup | ArchetypeMatchup): number {
  return pairNoiseSd((isBookSide(model, m.a) ? 1 : 0) + (isBookSide(model, m.b) ? 1 : 0))
}

/** describeProbe for a (frozen) matchup card, with the right direction and noise. */
export function matchupProbe(model: Pick<Model, "post" | "vectors" | "sideVector">, m: Matchup | ArchetypeMatchup): Probe {
  return describeProbe(model, matchupVector(model, m), "pair", matchupNoise(model, m))
}

/** Direction x_a − x_b of a matchup, for describeProbe on a frozen card. */
export function matchupVector(model: Pick<Model, "vectors" | "sideVector">, m: Matchup | ArchetypeMatchup): Vec {
  const side = (s: MatchupSide | ArchetypeSide) =>
    "book_id" in s && s.book_id && model.vectors.get(s.book_id)
      ? model.vectors.get(s.book_id)!
      : model.sideVector({ title: s.title, tags: s.tags })
  return sub(side(m.a), side(m.b))
}

// ---- Stopping ---------------------------------------------------------------------------

/**
 * Stop asking when the best card would teach less than this. A question
 * worth b bits shrinks the posterior sd along what it asks by at most a
 * factor 2^(−b) (Gaussian case): 0.03 bits ≈ 2 %, i.e. ±0.25★ of utility
 * uncertainty becomes ±0.245★, far inside the 0.8★ noise of a single
 * rating (NOISE.rating), so another card cannot visibly change any prediction. For scale,
 * on the Dec 2026 catalogue (prior only) the best triage card is worth
 * ~0.19 bits and the best matchup ~0.21 bits (a catalogue pair, with
 * book-residual noise pairNoiseSd(2)).
 * 0.03 sits at the low end of the 0.02–0.05 range the deck was planned
 * with: the data is thin (≈28 books), so we would rather ask one card too
 * many than stop while the reader is still willing to answer.
 */
export const STOP_BITS = 0.03

export interface StopDecision {
  stop: boolean
  /** Best card's expected bits this round (0 when the round is empty). */
  bestBits: number
  reason: string
}

export function shouldStop(round: { bits: number }[], threshold = STOP_BITS): StopDecision {
  if (round.length === 0) {
    return { stop: true, bestBits: 0, reason: "Nothing left to ask: every card has been answered." }
  }
  const bestBits = Math.max(...round.map((p) => p.bits))
  if (bestBits < threshold) {
    return {
      stop: true,
      bestBits,
      reason: `Calibrated: the best remaining card would teach only ${bestBits.toFixed(3)} bits (stop below ${threshold}). More answers would barely change any prediction.`,
    }
  }
  return {
    stop: false,
    bestBits,
    reason: `The best card is worth ${bestBits.toFixed(2)} bits, still worth asking.`,
  }
}
