/*
 * Weekly wildcard: one book from outside the reader's usual orbit that might
 * still turn out to be great.
 *
 * Serendipity = unexpected AND relevant (Kaminskas & Bridge 2016, "Diversity,
 * serendipity, novelty, and coverage", ACM TiiS 7(1)). Both halves come from
 * the one preference model (lib/model):
 *
 *   unexpected   posterior mean utility m_b below the reader's median predicted
 *                utility over the catalogue ("outside your orbit");
 *   relevant     P(u_b > q75), the posterior probability that the book's true
 *                utility clears the catalogue's 75th-percentile utility, i.e.
 *                that it would sit among your favourites after all.
 *
 *   wildcard = argmax over eligible b with m_b < median of P(u_b > q75)
 *            = argmax Φ((m_b − q75) / √v_b),     v_b = x_bᵀ Σ x_b
 *
 * This is the probability-of-improvement acquisition (Kushner 1964, J. Basic
 * Eng. 86(1)) with the incumbent set at your top quartile, i.e. optimism in
 * the face of uncertainty (Auer, Cesa-Bianchi & Fischer 2002): among books the
 * model expects you to like less than usual, it picks the one it is least
 * sure about relative to how far below the bar it sits. A confident "meh"
 * book (small v_b) gets P ≈ 0; an uncertain one gets a real chance.
 *
 * Why v_b excludes rating noise: the question is whether the book IS a
 * top-quartile book for you (latent utility), not whether one noisy rating
 * of it would land there. Rating noise (sd 0.8★, NOISE.rating) is the same
 * for every book and irreducible, so adding it only inflates every variance
 * equally, compressing the differences in model (epistemic) uncertainty that
 * exploration is meant to reward, and it can't be learned away by asking.
 * Optimistic exploration rules (UCB, Thompson sampling) likewise use the
 * posterior of the mean reward, not the predictive of one outcome.
 *
 * Data is thin (~28 books, few events): the median and q75 then move with
 * every new book, and P differences of a point or two are within the model's
 * approximation error (ADF posterior, guessed prior sds), so near-ties are
 * broken by a per-ISO-week seeded hash (TIE_EPS below), which also rotates
 * the pick between weeks when nothing has been learned.
 */
import type { BookRecord } from "./types"
import {
  type Model,
  type Vec,
  NOISE,
  BOOST_ABOVE,
  DISMISS_BELOW,
  baldBits,
  dot,
  fnv1a,
  matVec,
  mulberry32,
  normCdf,
  predict,
  quad,
} from "./model"

/**
 * Books within this many probability points of the best P count as tied and
 * are chosen between by the week's hash. One percentage point: below the
 * resolution the Gaussian (ADF) posterior and its hand-set prior sds can
 * honestly claim.
 */
export const TIE_EPS = 0.01

/**
 * "The radar is unsure about X" is said only while X's posterior variance is
 * still at least this fraction of its prior variance, i.e. the evidence so
 * far hasn't yet been worth one prior's worth of information on that tag
 * (for a Gaussian, posterior variance halves when the data carry as much
 * precision as the prior).
 */
export const UNSURE_FRACTION = 0.5

/**
 * A subgenre is listed as "outside your orbit" only if it pulls the book's
 * utility down by at least one slider notch: step 0.05 of weight × TAG_SCALE
 * 0.5 = 0.025★. Smaller pulls are rounding noise around your average tag
 * (e.g. a 1.10 tag against a 1.1045 mean) and would mislabel near-average
 * subgenres as foreign.
 */
export const OUTSIDE_MIN_PULL = 0.025

/** Below this many books a median and a 75th percentile mean nothing. */
export const MIN_BOOKS = 3

export interface WildcardPick<B extends BookRecord = BookRecord> {
  book: B
  /**
   * Cosine between the book's subgenre mix and your posterior tag weights,
   * −1 (made of what you like least) to +1 (made of your favourites). Tag
   * posterior means are already centred on your average slider weight
   * (prior μ = TAG_SCALE·(w − w̄)), so this is the old "cosine with your
   * centred taste vector", now read from the model rather than the sliders.
   * Only tags enter: honors, tier and imprint aren't part of an "orbit".
   */
  alignment: number
  /** P(u_b > q75): the chance this book is one of your top-quartile books. */
  quality: number
  /** Subgenre keys whose contribution μᵢxᵢ pulls the book's utility down by ≥ OUTSIDE_MIN_PULL, most negative first. */
  outside: string[]
  reasons: string[]
  /** Posterior mean utility (stars relative to your mean rating) and its sd (model only). */
  utility: number
  utilitySd: number
  /** Your median and 75th-percentile predicted utility over the catalogue. */
  median: number
  bar: number
  /** The tag contributing most to the model's uncertainty about this book, if still unsure. */
  unsureAbout: string | null
  /** Expected bits learned about your taste from your yes/no answer (wildcardLearningValue). */
  learningBits: number
}

function quantile(sorted: number[], p: number): number {
  // Linear interpolation between order statistics (Hyndman & Fan 1996, type 7).
  const h = (sorted.length - 1) * p
  const lo = Math.floor(h)
  const hi = Math.min(sorted.length - 1, lo + 1)
  return sorted[lo] + (h - lo) * (sorted[hi] - sorted[lo])
}

function vectorOf(model: Model, book: BookRecord): Vec {
  return model.vectors.get(book.id) ?? model.featuresOf(book)
}

function weekKey(week: string, id: string): number {
  return mulberry32(fnv1a(`wildcard:${week}:${id}`))()
}

function isMuted(b: BookRecord): boolean {
  return b.tier === "muted"
}

/** Books the wildcard may show: nothing you've read, started, quit, dismissed, logged or muted. */
export function isWildcardEligible(b: BookRecord): boolean {
  return (
    b.reading_status !== "read" &&
    b.reading_status !== "reading" &&
    b.reading_status !== "dnf" &&
    !(Number(b.rating) > 0) &&
    b.user_signal !== "dismissed" &&
    !b.is_cataloged &&
    !isMuted(b)
  )
}

const humanise = (tag: string) => tag.replace(/-/g, " ")

/**
 * Expected information (bits) about your taste w from your answer to the
 * wildcard, modelled as one yes/no response (keep it / dismiss it). Its
 * likelihood is the boost/dismiss probit of posterior.ts (noise NOISE.signal),
 * whose two cut points (u > 0.2 for a boost, u < −0.1 for a dismiss) are
 * merged at their midpoint so BALD's closed form applies (Houlsby et al.
 * 2011, via lib/model/active.ts). High only when the model is unsure of
 * the answer AND the answer would move w.
 */
export function wildcardLearningValue(model: Model, book: BookRecord): number {
  const x = vectorOf(model, book)
  const cut = (BOOST_ABOVE + DISMISS_BELOW) / 2
  return baldBits(dot(model.post.mean, x) - cut, Math.max(0, quad(model.post.cov, x)), NOISE.signal)
}

/**
 * This week's wildcard, or null when there is nothing honest to show.
 *
 * - `books`: the whole catalogue (median and q75 are taken over its non-muted
 *   books, read ones included: they are part of your orbit too). Pass
 *   ScoredBooks so `tier` reflects the author's current tier (muted).
 * - `skipped`: ids skipped this week, oldest first. Each skip moves to the
 *   next-best book; once every candidate has been skipped the pick cycles
 *   round-robin, least recently skipped first, so "Another" never dead-ends.
 * - `onlyId`: re-describe the pick already made this week. It is returned as
 *   long as it is still eligible and not skipped, even if your taste has
 *   since moved it above the median, so the pick holds for the week.
 * - `labelOf`: tag key → display label, for the "unsure about" reason.
 */
export function pickWildcard<B extends BookRecord>(
  model: Model,
  books: B[],
  week: string,
  skipped: string[] = [],
  onlyId?: string,
  labelOf: (tag: string) => string = humanise
): WildcardPick<B> | null {
  const catalogue = books.filter((b) => !isMuted(b))
  if (catalogue.length < MIN_BOOKS) return null

  const post = model.post
  const preds = new Map<string, { x: Vec; m: number; v: number }>()
  for (const b of books) {
    const x = vectorOf(model, b)
    const p = predict(post, x)
    preds.set(b.id, { x, m: p.utility, v: p.utilityVar })
  }
  const sorted = catalogue.map((b) => preds.get(b.id)!.m).sort((a, b) => a - b)
  const median = quantile(sorted, 0.5)
  const bar = quantile(sorted, 0.75)
  const quality = (id: string) => {
    const { m, v } = preds.get(id)!
    if (v <= 1e-12) return m > bar ? 1 : 0
    return normCdf((m - bar) / Math.sqrt(v))
  }

  let chosen: B | undefined
  if (onlyId) {
    chosen = books.find((b) => b.id === onlyId && isWildcardEligible(b) && !skipped.includes(b.id))
  } else {
    const outsideOrbit = books.filter((b) => isWildcardEligible(b) && preds.get(b.id)!.m < median)
    const fresh = outsideOrbit.filter((b) => !skipped.includes(b.id))
    if (fresh.length) {
      const scored = fresh.map((b) => ({ b, q: quality(b.id), k: weekKey(week, b.id) }))
      const best = Math.max(...scored.map((s) => s.q))
      const tied = scored.filter((s) => s.q >= best - TIE_EPS)
      tied.sort((a, b) => a.k - b.k || a.b.id.localeCompare(b.b.id))
      chosen = tied[0].b
    } else if (outsideOrbit.length) {
      // Everything skipped: cycle, least recently skipped first.
      const last = (id: string) => skipped.lastIndexOf(id)
      chosen = [...outsideOrbit].sort((a, b) => last(a.id) - last(b.id) || a.id.localeCompare(b.id))[0]
    }
  }
  if (!chosen) return null
  return describe(model, chosen, preds.get(chosen.id)!, median, bar, quality(chosen.id), labelOf)
}

function describe<B extends BookRecord>(
  model: Model,
  book: B,
  { x, m, v }: { x: Vec; m: number; v: number },
  median: number,
  bar: number,
  quality: number,
  labelOf: (tag: string) => string
): WildcardPick<B> {
  const post = model.post
  const { index, tags } = post.space
  const Sx = matVec(post.cov, x)

  let num = 0
  let nx = 0
  let nw = 0
  const outside: { t: string; c: number }[] = []
  let unsure: { t: string; share: number } | null = null
  for (const t of tags) {
    const i = index[`tag:${t}`]
    const wi = post.mean[i]
    nw += wi * wi
    if (!x[i]) continue
    num += x[i] * wi
    nx += x[i] * x[i]
    if (wi * x[i] <= -OUTSIDE_MIN_PULL) outside.push({ t, c: wi * x[i] })
    // x_i·(Σx)_i: tag i's share of v = xᵀΣx (shares sum to v).
    const share = x[i] * Sx[i]
    if (post.cov[i][i] >= UNSURE_FRACTION * post.priorVariance[i] && (!unsure || share > unsure.share)) {
      unsure = { t, share }
    }
  }
  const alignment = nx > 0 && nw > 0 ? num / Math.sqrt(nx * nw) : 0

  const reasons: string[] = []
  const honors = book.honors ?? []
  if (honors.some((h) => h.result === "won")) reasons.push("Award winner")
  else if (honors.length) reasons.push("Award nominee")
  if ((book.awards ?? []).length) reasons.push("Award-winning author")
  if (book.imprint && x[index.imprint] > 0) reasons.push(`${book.imprint} imprint`)
  const unsureAbout = unsure && unsure.share > 0 ? unsure.t : null
  if (unsureAbout) reasons.push(`The radar is unsure about ${labelOf(unsureAbout)}`)

  return {
    book,
    alignment,
    quality,
    outside: outside.sort((a, b) => a.c - b.c || a.t.localeCompare(b.t)).map((o) => o.t),
    reasons,
    utility: m,
    utilitySd: Math.sqrt(v),
    median,
    bar,
    unsureAbout,
    learningBits: wildcardLearningValue(model, book),
  }
}
