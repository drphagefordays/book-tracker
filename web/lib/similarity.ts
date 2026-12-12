import type { Author, BookRecord, ScoredBook, TasteData } from "./types"
import { findAuthor as findAuthorWithAliases, tagValues } from "./model/features"

/*
 * Book similarity: cosine over [tag features ‖ synopsis embedding].
 *
 * Tag block. A book is a sparse vector over subgenre tags, built exactly as
 * the preference model builds its tag features (model/features.ts
 * `tagValues`): own tags most-defining first with decaying weights
 * (1, 0.8, 0.64, …), +0.35 for each of the author's usual tags, and, when the
 * weekly scan supplied `tag_probs`, ½·hand + ½·p. Sharing the builder keeps
 * "similar" and "what the model scores" talking about the same vector.
 *
 * Embedding block. The scan's `embedding` is a PCA projection (k≈16) of a
 * Sentence-BERT synopsis embedding (Reimers & Gurevych 2019). PCA centres the
 * data, so the cosine of two projections behaves like a correlation: ≈0 for
 * unrelated synopses, negative for opposed ones.
 *
 * Combining. Each block is L2-normalised, then scaled by √α and √(1−α) and
 * concatenated; the concatenation has unit length, so its cosine is exactly
 *     s(a, b) = α·cos_tag(a, b) + (1 − α)·cos_emb(a, b).
 * Without normalisation the block with more mass would dominate (the tag
 * block has 2–6 non-zeros of size ≤1.35, the embedding 16 dense dims on PCA
 * scale); normalising each group before concatenating is the standard fix
 * when combining heterogeneous content representations.
 *
 * α = TAG_BLOCK_WEIGHT = 0.5: equal weight. Each block then contributes at
 * most ½ to the score, so neither can decide a neighbour on its own. With 28
 * books and no ratings there is nothing to tune α against; equal weight is
 * the no-information choice. Revisit with the offline replay (nDCG@10 of
 * "neighbours of liked books") once there are ratings. Tags are 11 coarse,
 * hand-checked categories; the embedding is finer but noisier, which argues
 * against weighting it more.
 *
 * Missing embeddings. If either book lacks one (or the lengths differ, i.e.
 * projections from different PCA fits), the score is the tag cosine alone,
 * i.e. the missing embedding cosine is imputed by the tag cosine, its best
 * available predictor. Treating a missing block as zeros would cap such
 * pairs at α and silently rank every un-embedded book below every embedded one.
 *
 * With no embeddings and no tag_probs, s is today's tag cosine exactly.
 */
export type TagVector = Record<string, number>

/** α: share of the similarity carried by the tag block (see above). */
export const TAG_BLOCK_WEIGHT = 0.5

/** Finds the book's author by id, name or alias (shared with the model). */
export function findAuthor(book: BookRecord, authors: Author[]): Author | undefined {
  return findAuthorWithAliases(book, authors)
}

/** The book's subgenre vector (same values as the model's tag features). */
export function bookVector(book: BookRecord, authors: Author[]): TagVector {
  return tagValues(book, findAuthor(book, authors))
}

export function dot(a: TagVector, b: TagVector): number {
  let s = 0
  for (const k in a) if (k in b) s += a[k] * b[k]
  return s
}

export function norm(a: TagVector): number {
  return Math.sqrt(dot(a, a))
}

export function cosine(a: TagVector, b: TagVector): number {
  const d = norm(a) * norm(b)
  return d === 0 ? 0 : dot(a, b) / d
}

/** A book prepared for similarity: raw tag vector plus unit-length blocks. */
export interface SimilarityProfile {
  tags: TagVector
  /** Tag block scaled to unit length (empty if the book has no tags). */
  tagUnit: TagVector
  /** Embedding scaled to unit length, or null if absent or all zeros. */
  embUnit: number[] | null
}

export function similarityProfile(book: BookRecord, authors: Author[]): SimilarityProfile {
  const tags = bookVector(book, authors)
  const n = norm(tags)
  const tagUnit: TagVector = {}
  if (n > 0) for (const k in tags) tagUnit[k] = tags[k] / n
  const e = book.embedding ?? []
  const en = Math.sqrt(e.reduce((s, x) => s + x * x, 0))
  const embUnit = e.length > 0 && en > 0 && e.every(Number.isFinite) ? e.map((x) => x / en) : null
  return { tags, tagUnit, embUnit }
}

/** s = α·cos_tag + (1−α)·cos_emb, or cos_tag alone if either embedding is missing. */
export function profileSimilarity(a: SimilarityProfile, b: SimilarityProfile): number {
  const t = dot(a.tagUnit, b.tagUnit)
  if (!a.embUnit || !b.embUnit || a.embUnit.length !== b.embUnit.length) return t
  let e = 0
  for (let i = 0; i < a.embUnit.length; i++) e += a.embUnit[i] * b.embUnit[i]
  return TAG_BLOCK_WEIGHT * t + (1 - TAG_BLOCK_WEIGHT) * e
}

/** Similarity of two books in [−1, 1] (≥ 0 when only tags are compared). */
export function bookSimilarity(a: BookRecord, b: BookRecord, authors: Author[]): number {
  return profileSimilarity(similarityProfile(a, authors), similarityProfile(b, authors))
}

export interface Neighbour<B extends BookRecord = BookRecord> {
  book: B
  similarity: number
  shared: string[]
}

/** The k books most like this one (tags, plus synopsis embedding when both have one). */
export function nearestNeighbours<B extends BookRecord>(
  target: BookRecord,
  pool: B[],
  authors: Author[],
  k = 7,
  minSimilarity = 0.15
): Neighbour<B>[] {
  const tp = similarityProfile(target, authors)
  const tv = tp.tags
  return pool
    .filter((b) => b.id !== target.id)
    .map((b) => {
      const bp = similarityProfile(b, authors)
      const bv = bp.tags
      return {
        book: b,
        similarity: profileSimilarity(tp, bp),
        shared: Object.keys(tv)
          .filter((t) => t in bv)
          .sort((x, y) => tv[y] * bv[y] - tv[x] * bv[x]),
      }
    })
    .filter((n) => n.similarity >= minSimilarity)
    .sort((a, b) => b.similarity - a.similarity || a.book.id.localeCompare(b.book.id))
    .slice(0, k)
}

/*
 * Your taste as a vector, centred on its mean weight. Raw weights are all
 * positive (0.2–2.0), so every book would look aligned; centring makes
 * below-average subgenres negative, and a book's cosine with this vector then
 * runs from −1 (made of what you rank lowest) to +1 (made of your favourites).
 */
export function tasteVector(taste: TasteData): TagVector {
  const entries = Object.entries(taste.tag_weights ?? {})
  if (entries.length === 0) return {}
  const mean = entries.reduce((s, [, w]) => s + Number(w.weight), 0) / entries.length
  const v: TagVector = {}
  for (const [k, w] of entries) v[k] = Number(w.weight) - mean
  return v
}

export function tasteAlignment(book: BookRecord, authors: Author[], taste: TasteData): number {
  return cosine(bookVector(book, authors), tasteVector(taste))
}

/** Small deterministic hash → [0, 1), for stable per-week choices and layouts. */
export function hash01(text: string): number {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return ((h >>> 0) % 100000) / 100000
}

/** ISO 8601 week, e.g. "2026-W50" (weeks start Monday; week 1 holds Jan 4). */
export function isoWeek(iso: string): string {
  const d = new Date(`${iso}T12:00:00Z`)
  const day = (d.getUTCDay() + 6) % 7
  d.setUTCDate(d.getUTCDate() - day + 3) // Thursday of this week
  const year = d.getUTCFullYear()
  const jan4 = new Date(Date.UTC(year, 0, 4))
  const week =
    1 + Math.round(((d.getTime() - jan4.getTime()) / 86_400_000 - 3 + ((jan4.getUTCDay() + 6) % 7)) / 7)
  return `${year}-W${String(week).padStart(2, "0")}`
}

export interface WildcardPick {
  book: ScoredBook
  alignment: number
  quality: number
  /** The book's subgenres you weight below average: why it's outside your orbit. */
  outside: string[]
  reasons: string[]
}

/*
 * Weekly wildcard: one well-regarded book just outside your profile, to keep
 * the radar from only ever showing you more of the same (the diversity /
 * serendipity problem in recommender systems, e.g. Ziegler et al. 2005,
 * "Improving recommendation lists through topic diversification").
 *
 * Candidates: not read, not abandoned, not dismissed, not skipped this week.
 * "Just outside" = alignment near the library's 20th percentile, scored with
 * a Gaussian of width 0.25 around it, so far-off books lose too. Quality comes
 * from the book's honors, author pedigree and imprint. A per-week hash jitters
 * the score ±15% so near-ties rotate between weeks.
 */
export function pickWildcard(
  books: ScoredBook[],
  authors: Author[],
  taste: TasteData,
  week: string,
  skipped: string[] = [],
  /** Score only this book (to re-describe a pick already made this week). */
  onlyId?: string
): WildcardPick | null {
  const tv = tasteVector(taste)
  const scored = books.map((b) => ({ b, a: cosine(bookVector(b, authors), tv) }))
  if (scored.length < 3) return null
  const sortedA = scored.map((s) => s.a).sort((x, y) => x - y)
  const target = sortedA[Math.floor(sortedA.length * 0.2)]

  const candidates = scored.filter(
    ({ b }) =>
      b.reading_status !== "read" &&
      b.reading_status !== "dnf" &&
      b.reading_status !== "reading" &&
      b.user_signal !== "dismissed" &&
      !b.is_cataloged &&
      !skipped.includes(b.id) &&
      (!onlyId || b.id === onlyId)
  )

  let best: { pick: WildcardPick; score: number } | null = null
  for (const { b, a } of candidates) {
    const quality =
      1 + Math.min(1, (b.breakdown.awardScore + b.breakdown.imprintScore) / 20)
    const closeness = Math.exp(-0.5 * Math.pow((a - target) / 0.25, 2))
    const jitter = 0.85 + 0.3 * hash01(`${week}:${b.id}`)
    const score = quality * closeness * jitter
    if (!best || score > best.score) {
      const bv = bookVector(b, authors)
      const outside = Object.keys(bv)
        .filter((t) => (tv[t] ?? 0) < 0)
        .sort((x, y) => (tv[x] ?? 0) - (tv[y] ?? 0))
      const reasons: string[] = []
      const honors = b.honors ?? []
      const won = honors.find((h) => h.result === "won")
      if (won) reasons.push("Award winner")
      else if (honors.length) reasons.push("Award nominee")
      if ((b.awards ?? []).length) reasons.push("Award-winning author")
      if (b.breakdown.imprintScore > 0 && b.imprint) reasons.push(`${b.imprint} imprint`)
      best = { score, pick: { book: b, alignment: a, quality, outside, reasons } }
    }
  }
  return best?.pick ?? null
}
