/*
 * Scoring: the Bayesian preference model's predictions in the shape the UI
 * already reads (ScoredBook), plus the date helpers shared across the app.
 *
 * scoreBooks() replaces the old additive points score. match_score is now
 * round(100 · P(you'd rate it ≥ 4★)) from lib/model (posterior predictive,
 * Gaussian utility + rating noise), so it is a calibrated probability, not a
 * sum of hand-picked points. legacyScoreBook() keeps the old points score for
 * offline comparison only.
 */
import type {
  Author,
  BookRecord,
  BookTier,
  ScoreBreakdown,
  ScoredBook,
  TasteData,
} from "./types"
import { awardInfo, honorScore } from "./honors"
import {
  type Model,
  LIKE_THRESHOLD,
  buildModel,
  contributions,
  definingTags,
  findAuthor,
  normCdf,
  predict,
} from "./model"

export function slugify(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "item"
  )
}

/** Today's date in the reader's own time zone (toISOString() would give UTC). */
export function localIsoDate(date: Date = new Date()): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, "0")
  const d = String(date.getDate()).padStart(2, "0")
  return `${y}-${m}-${d}`
}

export function daysUntil(isoDate?: string, referenceDateIso?: string | null): number | null {
  if (!isoDate || isoDate.length < 10 || !referenceDateIso) return null
  const target = new Date(`${isoDate}T00:00:00`)
  const today = new Date(`${referenceDateIso}T00:00:00`)
  if (Number.isNaN(target.getTime()) || Number.isNaN(today.getTime())) return null
  return Math.round((target.getTime() - today.getTime()) / 86_400_000)
}

export function formatRelativeDate(days: number | null, isoDate?: string): string {
  if (days === null) return isoDate || "TBA"
  if (days < 0) return `Released ${isoDate}`
  if (days === 0) return "Out today"
  if (days === 1) return "Tomorrow"
  if (days <= 7) return `In ${days} days · Launch week`
  return `In ${days} days · ${isoDate}`
}

// ---- Model score ------------------------------------------------------------------

/** What the model expects for one book (rounded for display and storage). */
export interface BookPrediction {
  /** Expected stars (0.5–5). */
  rating: number
  /** Predictive sd of the rating, stars. */
  sd: number
  /** P(you'd rate it ≥ 4★), 0–1. */
  pLike: number
  /** Posterior mean utility, stars relative to your mean rating. */
  utility: number
  /** μᵢxᵢ summed per feature group (bias, tag, tier, honor, pedigree, imprint, series, emb), stars. */
  contributions: Record<string, number>
}

/** A ScoredBook whose score comes from the preference model. */
export interface ModelScoredBook extends ScoredBook {
  prediction: BookPrediction
}

/**
 * An honor counts as news for this many days after the radar detected it:
 * one weekly scan cycle, so a new shortlist reaches exactly one digest.
 */
export const FRESH_HONOR_DAYS = 7

/** The book has an honor detected (or, lacking that, announced) in the last FRESH_HONOR_DAYS. */
export function hasFreshHonor(book: BookRecord, todayIso: string): boolean {
  return (book.honors ?? []).some((h) => {
    const d = daysUntil(h.detected ?? h.announced, todayIso)
    return d !== null && d <= 0 && d >= -FRESH_HONOR_DAYS
  })
}

/**
 * ScoreBreakdown kept for UI compatibility (dossier bar, calibration card,
 * wildcard quality), mapped from the model's per-group contributions.
 *
 * Mapping, as an ordered (sequential) attribution of match_score: start at
 * the score the book would get from the bias and tier terms alone, then add
 * each group's contribution in a fixed order and credit that group with the
 * change in round(100·Φ((r̄ + u − 3.75)/sd)):
 *
 *   tierBase      bias + tier:*                 (the baseline score)
 *   tagScore      tag:* + emb:*                 (subgenres and synopsis embedding)
 *   awardScore    honor:* + pedigree
 *   imprintScore  imprint
 *   affinityBonus series:continuation           (affinity is no longer a feature;
 *                                                "you finished this series" is the
 *                                                closest thing to it)
 *   launchBonus   0  launch week is timing, not taste; the model has no such term
 *   feedbackBonus 0  your signals act through the posterior (B9: no ±points)
 *
 * The parts are whole points and sum to match_score exactly. Groups can be
 * negative (a disliked subgenre). Because Φ is non-linear the credit depends
 * on the order; this order mirrors the old breakdown's (Shapley values would
 * be order-free but cost 5! evaluations for no visible gain).
 */
export function breakdownFromContributions(
  contrib: Record<string, number>,
  ratingMean: number,
  sd: number,
  matchScore: number
): ScoreBreakdown {
  const c = (...g: string[]) => g.reduce((s, k) => s + (contrib[k] ?? 0), 0)
  const steps: [keyof ScoreBreakdown, number][] = [
    ["tierBase", c("bias", "tier")],
    ["tagScore", c("tag", "emb")],
    ["awardScore", c("honor", "pedigree")],
    ["imprintScore", c("imprint")],
    ["affinityBonus", c("series")],
  ]
  const out: ScoreBreakdown = {
    tierBase: 0,
    affinityBonus: 0,
    tagScore: 0,
    awardScore: 0,
    imprintScore: 0,
    launchBonus: 0,
    feedbackBonus: 0,
  }
  let u = 0
  let prev = 0
  steps.forEach(([key, add], i) => {
    u += add
    const cum = i === steps.length - 1 ? matchScore : Math.round(100 * normCdf((ratingMean + u - LIKE_THRESHOLD) / sd))
    out[key] = cum - prev
    prev = cum
  })
  return out
}

const r3 = (x: number) => Math.round(x * 1000) / 1000

/**
 * Score books with the preference model. Pass `model` to reuse one already
 * built (e.g. with legacyPairs for old A/B entries); otherwise one is built
 * from these books, authors and taste, drifted to todayIso.
 *
 *   match_score    round(100 · pLike)
 *   matched_tags   definingTags: own tags in listed order, then the author's (B1)
 *   triggers_email core author, or match_score ≥ taste.email_threshold, or an
 *                  honor detected in the last 7 days; never for muted authors
 *                  or dismissed books
 *   prediction     {rating, sd, pLike, utility, contributions}
 *   breakdown      see breakdownFromContributions
 *
 * B9: a dismissed book gets no −30. It is scored like any other (its own
 * dismiss is already one observation in the posterior); callers filter it.
 * Muted authors keep an honest prediction too, but never trigger email.
 */
export function scoreBooks(
  books: BookRecord[],
  authors: Author[],
  taste: TasteData,
  todayIso: string,
  model?: Model
): ModelScoredBook[] {
  const m =
    model ??
    buildModel({ books, authors, taste, awardBoostOf: (k) => awardInfo(k).boost, today: todayIso })
  const known = new Set(Object.keys(taste.tag_weights ?? {}))
  const threshold = Number(taste.email_threshold ?? DEFAULT_EMAIL_THRESHOLD)
  return books.map((book) => {
    const author = findAuthor(book, authors)
    const tier: BookTier = author?.tier ?? book.tier ?? "discovered"
    const x = m.vectors.get(book.id) ?? m.featuresOf(book)
    const p = predict(m.post, x)
    const contrib = contributions(m.post, x)
    const match_score = Math.round(100 * p.pLike)
    const triggers_email =
      tier !== "muted" &&
      book.user_signal !== "dismissed" &&
      (tier === "core" || match_score >= threshold || hasFreshHonor(book, todayIso))
    const prediction: BookPrediction = {
      rating: r3(p.rating),
      sd: r3(p.sd),
      pLike: r3(p.pLike),
      utility: r3(p.utility),
      contributions: Object.fromEntries(Object.entries(contrib).map(([k, v]) => [k, r3(v)])),
    }
    return {
      ...book,
      match_score,
      tier,
      days_until_release: daysUntil(book.release_date, todayIso),
      triggers_email,
      matched_tags: definingTags(book, author, known),
      breakdown: breakdownFromContributions(contrib, m.post.ratingMean, p.sd, match_score),
      prediction,
    }
  })
}

/**
 * Recommended taste.email_threshold now that match_score is P(≥4★)·100.
 *
 * 73 ≈ 100·Φ(0.5/0.8): once the model is sure of a book (utility sd → 0,
 * leaving only the 0.8★ rating noise), it fires for books predicted half a
 * star above the 3.75 like line, i.e. ≈ 4.25★. Before that, prior
 * predictive sd is ≈ 1★, which squeezes every book into 53–85 on the
 * shipped data (2026-12, 28 books, no ratings): core 70–84 (they email
 * anyway), watchlist 62–75, discovered 62–64 (rating noise 0.8, triage 1.0).
 * 85 (the old points cut-off) would never fire for a non-core book; 73 fires
 * for the 3 strongest watchlist matches (Watts ×2, Kunsken), 75 for only
 * one, 62 for all 28. A book
 * the model knows nothing about scores 100·Φ(0.05/0.76) ≈ 53.
 * scoring.test.ts pins these numbers. Revisit after ~20 ratings, when the
 * spread widens.
 */
export const DEFAULT_EMAIL_THRESHOLD = 73

// ---- Legacy points score (evaluation only) ----------------------------------------------

/**
 * The pre-model additive points score (tier base + affinity + tags + awards
 * + imprint + launch week ± feedback). Kept only to compare against the
 * model offline. Has B1 (alphabetical matched_tags) and B9 (−30 dismiss).
 */
export function legacyScoreBook(
  book: BookRecord,
  authors: Author[],
  taste: TasteData,
  referenceDateIso?: string | null
): ScoredBook {
  const aid = book.author_id || slugify(book.author)
  const author = authors.find(
    (a) => a.id === aid || a.name.toLowerCase() === book.author.toLowerCase()
  )
  const tier: BookTier = author ? author.tier : book.tier || "discovered"

  if (tier === "muted") {
    return {
      ...book,
      match_score: 0,
      tier: "muted",
      days_until_release: daysUntil(book.release_date, referenceDateIso),
      triggers_email: false,
      matched_tags: [],
      breakdown: {
        tierBase: 0,
        affinityBonus: 0,
        tagScore: 0,
        awardScore: 0,
        imprintScore: 0,
        launchBonus: 0,
        feedbackBonus: 0,
      },
    }
  }

  const tierBase = Number(taste.tier_base_scores?.[tier] ?? 34)
  const affinity = author ? Number(author.affinity || 3) : 3
  const affinityBonus = Math.max(0, affinity - 3) * 3

  const tagSet = new Set([
    ...(book.tags ?? []),
    ...(author?.tags ?? []),
  ])
  let tagPts = 0
  const matched_tags: string[] = []
  for (const tag of [...tagSet].sort()) {
    const entry = taste.tag_weights?.[tag]
    if (entry) {
      tagPts += Number(entry.weight || 1) * 5
      matched_tags.push(tag)
    }
  }
  const tagScore = Math.min(24, Math.round(tagPts * 10) / 10)

  let awardScore = 0
  for (const aw of book.awards ?? []) {
    for (const [k, v] of Object.entries(taste.award_boosts ?? {})) {
      if (aw.toLowerCase().includes(k.toLowerCase())) {
        awardScore = Math.max(awardScore, Number(v))
      }
    }
  }

  // The book's own wins and nominations outrank the author's pedigree.
  awardScore = Math.max(awardScore, honorScore(book.honors, taste))

  let imprintScore = 0
  const imp = (book.imprint ?? "").toLowerCase()
  for (const [k, v] of Object.entries(taste.imprint_boosts ?? {})) {
    if (imp.includes(k.toLowerCase())) {
      imprintScore = Math.max(imprintScore, Number(v))
    }
  }

  const days_until_release = daysUntil(book.release_date, referenceDateIso)
  const launchBonus =
    days_until_release !== null &&
    days_until_release >= 0 &&
    days_until_release <= 7
      ? Number(taste.launch_week_boost ?? 6)
      : 0

  const feedbackBonus =
    book.user_signal === "liked"
      ? 8
      : book.user_signal === "dismissed"
        ? -30
        : 0

  const match_score = Math.max(
    0,
    Math.min(
      100,
      Math.round(
        tierBase +
          affinityBonus +
          tagScore +
          awardScore +
          imprintScore +
          launchBonus +
          feedbackBonus
      )
    )
  )

  const threshold = Number(taste.email_threshold ?? 85)
  const triggers_email = tier === "core" || match_score >= threshold

  const breakdown: ScoreBreakdown = {
    tierBase,
    affinityBonus,
    tagScore,
    awardScore,
    imprintScore,
    launchBonus,
    feedbackBonus,
  }

  return {
    ...book,
    match_score,
    tier,
    days_until_release,
    triggers_email,
    matched_tags,
    breakdown,
  }
}

/**
 * @deprecated Points score. Use scoreBooks (the model). Kept so callers
 * build until they are rewired.
 */
export const scoreBook = legacyScoreBook

/**
 * Top three subgenres to explore around: highest posterior tag mean when a
 * model is given, else the slider prior (which orders tags the same way the
 * prior mean does, since μ₀ = TAG_SCALE·(w − w̄)). Ties break by key.
 */
export function computeDiscoveryFocus(taste: TasteData, model?: Model): string[] {
  const tags = Object.keys(taste.tag_weights ?? {})
  const score = (t: string): number => {
    const i = model?.post.space.index[`tag:${t}`]
    return model && i !== undefined ? model.post.mean[i] : Number(taste.tag_weights[t].weight)
  }
  return tags
    .map((t) => ({ t, s: score(t) }))
    .sort((a, b) => b.s - a.s || a.t.localeCompare(b.t))
    .slice(0, 3)
    .map((e) => e.t)
}

/**
 * @deprecated Feedback no longer nudges tag_weights (the model replays
 * events instead). Still imported by components/rate-prompt.tsx and
 * components/book-radar-workspace.tsx; remove once they are rewired.
 *
 * How far a star rating moves the subgenre weights of the book's tags.
 * Linear around a neutral 3 stars: 5★ is +0.08, 1★ is −0.08, half stars in
 * between. Re-rating applies only the difference from the previous rating, so
 * changing your mind never counts a book twice.
 */
export function ratingTasteDelta(rating?: number | null): number {
  if (!rating || rating <= 0) return 0
  return Math.round((rating - 3) * 0.04 * 1000) / 1000
}

export function ratingWord(rating: number): string {
  if (rating >= 4.5) return "Loved it"
  if (rating >= 3.5) return "Liked it"
  if (rating >= 2.5) return "It was fine"
  if (rating >= 1.5) return "Not for me"
  if (rating > 0) return "Disliked it"
  return "Tap a star"
}

/**
 * @deprecated See ratingTasteDelta; the model's DNF likelihood replaces it
 * (lib/model/posterior.ts). Still imported by book-radar-workspace.tsx.
 *
 * Abandoning a book (DNF) nudges the subgenre weights of its top three tags
 * by −0.02. That is deliberately weaker than any explicit negative here
 * (dismiss −0.03, a 1★ rating −0.08): giving up is implicit feedback, and
 * people abandon books for reasons unrelated to taste (timing, mood, prose,
 * a slow opening), so it is a noisier signal than saying "not for me" (cf.
 * Hu, Koren & Volinsky 2008 on weighting implicit feedback by confidence).
 * It is also separate from rating: a DNF book can still be rated, and both
 * signals then apply. Un-marking DNF reverses the nudge.
 */
export const DNF_TASTE_DELTA = -0.02
