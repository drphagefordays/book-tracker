import type { BookRecord, ScoredBook, TasteData } from "./types"

/**
 * Imprint fingerprints: how well each publisher imprint's list matches the
 * reader, learned from the evidence on its books and shrunk towards neutral.
 *
 * Each book from an imprint contributes an observation x ∈ [−1, 1] with a
 * weight w:
 *   - your star rating          x = (stars − 3) / 2          w = 1
 *   - Boost / Dismiss           x = +0.5 / −0.75             w = 0.6
 *   - content match (weak)      x = clamp(z / 2, −1, 1)      w = 0.25
 *     where z is the book's match score without imprint, launch or
 *     feedback terms, standardised against the whole catalogue.
 *
 * The fingerprint is the posterior mean of a normal–normal model with a
 * neutral prior worth PRIOR_STRENGTH observations (a Bayesian average):
 *   μ = Σ w·x / (Σ w + m)
 * so one 5★ book moves an imprint to μ = 0.25, not to the top. The spread is
 * σ/√(Σ w + m) with an assumed per-observation σ of 0.5, reported as an 80%
 * interval. The score boost is μ × POINTS_PER_UNIT, capped at ±MAX_BOOST, so
 * an imprint can nudge a book but never outweigh its subgenres or author.
 *
 * Mirrored in scripts/build_feeds.py (imprint_fingerprints) so the Tuesday
 * email ranks the same way. Keep the constants in sync.
 */

export const PRIOR_STRENGTH = 3
export const POINTS_PER_UNIT = 8
export const MAX_BOOST = 4
const OBS_SD = 0.5
const Z80 = 1.2816

const W_RATING = 1
const W_SIGNAL = 0.6
const W_CONTENT = 0.25

export interface ImprintEvidence {
  bookId: string
  title: string
  kind: "rating" | "boost" | "dismiss" | "content"
  x: number
  w: number
}

export interface ImprintFingerprint {
  key: string
  /** Display name (the most common spelling seen). */
  name: string
  books: number
  ratedBooks: number
  /** Σ w: effective number of observations. */
  weight: number
  /** Raw weighted mean of the evidence, before shrinkage. */
  rawMean: number
  /** Posterior (shrunk) mean in [−1, 1]. */
  mean: number
  lo80: number
  hi80: number
  /** Score points added to this imprint's books. */
  boost: number
  evidence: ImprintEvidence[]
}

/** "Tor Books" → "tor", "Saga Press" → "saga", "Little, Brown" → "little brown". */
export function normalizeImprint(name?: string | null): string {
  return (name ?? "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/\b(books?|publishing|publishers?|press|imprint|ltd|inc|llc)\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
}

function round(n: number, places = 3): number {
  const f = 10 ** places
  return Math.round(n * f) / f
}

/**
 * `contentScore` returns a book's taste match without the imprint, launch and
 * feedback terms (so the fingerprint never feeds on itself).
 */
export function computeImprintFingerprints(
  books: BookRecord[],
  contentScore: (book: BookRecord) => number | null
): ImprintFingerprint[] {
  const content = new Map<string, number>()
  for (const b of books) {
    const s = contentScore(b)
    if (s !== null && Number.isFinite(s)) content.set(b.id, s)
  }
  const values = [...content.values()]
  const mean = values.reduce((a, v) => a + v, 0) / Math.max(1, values.length)
  const sd =
    Math.sqrt(values.reduce((a, v) => a + (v - mean) ** 2, 0) / Math.max(1, values.length - 1)) || 1

  const groups = new Map<string, { names: Map<string, number>; books: BookRecord[] }>()
  for (const b of books) {
    const key = normalizeImprint(b.imprint)
    if (!key) continue
    const g = groups.get(key) ?? { names: new Map<string, number>(), books: [] as BookRecord[] }
    const display = (b.imprint ?? "").trim()
    g.names.set(display, (g.names.get(display) ?? 0) + 1)
    g.books.push(b)
    groups.set(key, g)
  }

  const out: ImprintFingerprint[] = []
  for (const [key, g] of groups) {
    const evidence: ImprintEvidence[] = []
    for (const b of g.books) {
      if (b.rating && b.rating > 0) {
        evidence.push({ bookId: b.id, title: b.title, kind: "rating", x: (b.rating - 3) / 2, w: W_RATING })
      }
      if (b.user_signal === "liked") {
        evidence.push({ bookId: b.id, title: b.title, kind: "boost", x: 0.5, w: W_SIGNAL })
      } else if (b.user_signal === "dismissed") {
        evidence.push({ bookId: b.id, title: b.title, kind: "dismiss", x: -0.75, w: W_SIGNAL })
      }
      const c = content.get(b.id)
      if (c !== undefined) {
        const x = Math.max(-1, Math.min(1, (c - mean) / sd / 2))
        evidence.push({ bookId: b.id, title: b.title, kind: "content", x, w: W_CONTENT })
      }
    }
    const sw = evidence.reduce((a, e) => a + e.w, 0)
    const swx = evidence.reduce((a, e) => a + e.w * e.x, 0)
    const post = swx / (sw + PRIOR_STRENGTH)
    const half = (Z80 * OBS_SD) / Math.sqrt(sw + PRIOR_STRENGTH)
    const boost = Math.max(-MAX_BOOST, Math.min(MAX_BOOST, post * POINTS_PER_UNIT))
    const name = [...g.names.entries()].sort((a, b) => b[1] - a[1])[0][0]
    out.push({
      key,
      name,
      books: g.books.length,
      ratedBooks: g.books.filter((b) => (b.rating ?? 0) > 0).length,
      weight: round(sw, 2),
      rawMean: round(sw > 0 ? swx / sw : 0),
      mean: round(post),
      lo80: round(post - half),
      hi80: round(post + half),
      boost: round(boost, 1),
      evidence,
    })
  }
  return out.sort((a, b) => b.mean - a.mean || b.weight - a.weight)
}

export function fingerprintBoosts(fps: ImprintFingerprint[]): Record<string, number> {
  const out: Record<string, number> = {}
  for (const fp of fps) if (fp.boost !== 0) out[fp.key] = fp.boost
  return out
}

/** Taste with the learned boosts attached, for scoring only (never persisted). */
export function withLearnedImprints(
  taste: TasteData,
  books: BookRecord[],
  score: (book: BookRecord, taste: TasteData) => ScoredBook
): { taste: TasteData; fingerprints: ImprintFingerprint[] } {
  const base: TasteData = { ...taste, learned_imprint_boosts: undefined }
  const fingerprints = computeImprintFingerprints(books, (b) => {
    const s = score(b, base)
    if (s.tier === "muted") return null
    const bd = s.breakdown
    return bd.tierBase + bd.affinityBonus + bd.tagScore + bd.awardScore
  })
  return { taste: { ...taste, learned_imprint_boosts: fingerprintBoosts(fingerprints) }, fingerprints }
}
