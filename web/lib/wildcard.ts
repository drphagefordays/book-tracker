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
 *   well-regarded  a catalogued win, shortlist/finalist place or author
 *                pedigree (wildcardRegard, H10); a gate, not a score.
 *
 *   wildcard = argmax over eligible, regarded b with m_b < median of P(u_b > q75)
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
import type { BookHonor, BookRecord } from "./types"
import { AWARD_CATALOG_ENTRIES, type AwardCatalogEntry } from "./honors"
import { type Model, type Vec, fnv1a, matVec, mulberry32, normCdf, predict, wordMatch } from "./model"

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

/*
 * "Well-regarded" (H10). The pick must be relevant twice over: the model
 * gives a chance it is a favourite for YOU (quality, below), and outside
 * evidence says other readers and juries rate it. That outside evidence is
 * kept to what the award catalogue (data/award_catalog.json, the same
 * catalogue the honor features read through awardBoostOf) knows:
 *
 *   won        the book itself won a catalogued award;
 *   shortlist  the book reached a catalogued shortlist or finalist list
 *              (stage, or the award's default_stage when the source gave
 *              none). Longlists don't count: they run to 10–20+ titles per
 *              award and are often a submissions sift, while a juried or
 *              voted shortlist of ~5–8 is the conventional mark of
 *              recognition (the model already halves longlists for the same
 *              reason, lib/model/features.ts);
 *   pedigree   the author has won a catalogued award (book.awards matched
 *              with wordMatch against the catalogue's boost name, short name
 *              or label, exactly as the pedigree feature matches
 *              taste.award_boosts). Unknown strings don't count: the model
 *              gives them pedigree 0 too.
 *
 * Why not "predicted quality above a bar" instead: the candidates are
 * below-median by construction, so the model's own prediction already says
 * "probably not for you"; reusing it as the regard test would be circular.
 * Awards are evidence independent of this reader's events. They measure
 * critical regard, not guaranteed enjoyment (prize winners' reader ratings
 * even drop after the award as the audience widens: Kovács & Sharkey 2014,
 * "The paradox of publicity", Administrative Science Quarterly 59(1)), so
 * regard gates the pool and does not enter the ranking; the model's quality
 * still picks within it.
 *
 * Graceful fallback: when no below-median eligible book is regarded, the
 * whole below-median pool is used and the pick says `wellRegarded: false`,
 * so the card never claims what the data doesn't show.
 *
 * Data on main (2026-12, 28 books, no ratings): 18 of 28 books are
 * regarded (all by catalogued author pedigree; one, When There Are Wolves,
 * also by its own Clarke and BSFA wins). The other 10 have no award string
 * at all (Ruocchio ×3, Hamilton, Stephenson, Scalzi, Kunsken, Doctorow,
 * Reynolds, and one Tchaikovsky title whose awards list is empty), so the
 * gate drops about a third of the pool without starving it: in 2026-W50,
 * 13 eligible books sit below the median and 9 of them are regarded. The
 * week's pick (Peter Watts, Fold Catastrophes, Hugo pedigree) is the same
 * with or without the gate; the gate matters for the skip walk ("Another"
 * no longer reaches the 4 unregarded books) and as the catalogue grows.
 */
export type Regard = "won" | "shortlist" | "pedigree"

const CATALOG_BY_KEY = new Map<string, AwardCatalogEntry>(AWARD_CATALOG_ENTRIES.map((a) => [a.key, a]))

/** Stage a nomination reached, falling back to the award's catalogued default. */
function honorStage(h: BookHonor, entry: AwardCatalogEntry): string | undefined {
  return h.stage ?? entry.default_stage
}

/** Catalogued own honors: "won" beats "shortlist" (stage ≥ shortlist); longlists and unknown awards give null. */
export function catalogHonor(book: BookRecord): "won" | "shortlist" | null {
  let best: "won" | "shortlist" | null = null
  for (const h of book.honors ?? []) {
    const entry = CATALOG_BY_KEY.get(h.award)
    if (!entry) continue
    if (h.result === "won") return "won"
    const stage = honorStage(h, entry)
    if (stage === "shortlist" || stage === "finalist") best = "shortlist"
  }
  return best
}

/** True when one of the author's awards (book.awards) names a catalogued award. */
export function hasCatalogPedigree(book: BookRecord): boolean {
  return (book.awards ?? []).some((label) =>
    AWARD_CATALOG_ENTRIES.some(
      (a) => wordMatch(label, a.boost) || wordMatch(label, a.short) || wordMatch(label, a.label)
    )
  )
}

/** The strongest catalogued evidence that the book is well regarded, or null. */
export function wildcardRegard(book: BookRecord): Regard | null {
  return catalogHonor(book) ?? (hasCatalogPedigree(book) ? "pedigree" : null)
}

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
  /**
   * Strongest catalogued evidence of regard (wildcardRegard); null when the
   * pick came from the fallback pool (nothing below the median was regarded)
   * or is a kept pick from before an honor was withdrawn.
   */
  regard: Regard | null
  /** True when the pick passed the well-regarded gate. */
  wellRegarded: boolean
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
 * This week's wildcard, or null when there is nothing honest to show.
 *
 * - `books`: the whole catalogue (median and q75 are taken over its non-muted
 *   books, read ones included: they are part of your orbit too). Pass
 *   ScoredBooks so `tier` reflects the author's current tier (muted).
 * - Candidates are eligible books below the median; of those, only
 *   well-regarded ones (wildcardRegard) are used while any exist, else all
 *   of them (fallback, `wellRegarded: false`).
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
    const below = books.filter((b) => isWildcardEligible(b) && preds.get(b.id)!.m < median)
    // Well-regarded gate (H10) with fallback to the whole below-median pool.
    const regarded = below.filter((b) => wildcardRegard(b) !== null)
    const outsideOrbit = regarded.length ? regarded : below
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

  const regard = wildcardRegard(book)
  const reasons: string[] = []
  // Catalogued honors only, nominations only from the shortlist up (H10).
  const honor = catalogHonor(book)
  if (honor === "won") reasons.push("Award winner")
  else if (honor === "shortlist") reasons.push("Award nominee")
  if (hasCatalogPedigree(book)) reasons.push("Award-winning author")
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
    regard,
    wellRegarded: regard !== null,
  }
}
