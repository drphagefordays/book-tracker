import type { Author, BookRecord } from "./types"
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
