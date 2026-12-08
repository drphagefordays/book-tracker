import type {
  Author,
  BookRecord,
  BookTier,
  ScoreBreakdown,
  ScoredBook,
  TasteData,
} from "./types"
import { honorScore } from "./honors"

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

export function scoreBook(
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

export function computeDiscoveryFocus(taste: TasteData): string[] {
  return Object.entries(taste.tag_weights ?? {})
    .sort((a, b) => b[1].weight - a[1].weight)
    .slice(0, 3)
    .map(([k]) => k)
}

/**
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
