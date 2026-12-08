import type { Author, BookRecord, ScoredBook, TasteData } from "./types"
import { slugify } from "./scoring"

/*
 * Subgenre vectors.
 *
 * A book is a sparse vector over subgenre tags. The book's own tags are
 * listed most-defining first, so they get decaying weights (1, 0.8, 0.64, …);
 * the author's usual tags add a smaller 0.35 each, since an author's catalogue
 * says something about a new book but less than its own tags do.
 *
 * Similarity is cosine similarity, cos θ = a·b / (|a||b|), which ignores how
 * many tags a book has and compares only the direction of its mix:
 * 1 = same mix, 0 = nothing shared.
 */
export type TagVector = Record<string, number>

const OWN_DECAY = 0.8
const AUTHOR_WEIGHT = 0.35

export function findAuthor(book: BookRecord, authors: Author[]): Author | undefined {
  const aid = book.author_id || slugify(book.author)
  return authors.find(
    (a) => a.id === aid || a.name.toLowerCase() === book.author.toLowerCase()
  )
}

export function bookVector(book: BookRecord, authors: Author[]): TagVector {
  const v: TagVector = {}
  ;(book.tags ?? []).forEach((tag, i) => {
    v[tag] = Math.max(v[tag] ?? 0, Math.pow(OWN_DECAY, i))
  })
  for (const tag of findAuthor(book, authors)?.tags ?? []) {
    v[tag] = (v[tag] ?? 0) + AUTHOR_WEIGHT
  }
  return v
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

export interface Neighbour<B extends BookRecord = BookRecord> {
  book: B
  similarity: number
  shared: string[]
}

/** The k books whose subgenre mix points the same way as this one's. */
export function nearestNeighbours<B extends BookRecord>(
  target: BookRecord,
  pool: B[],
  authors: Author[],
  k = 7,
  minSimilarity = 0.15
): Neighbour<B>[] {
  const tv = bookVector(target, authors)
  return pool
    .filter((b) => b.id !== target.id)
    .map((b) => {
      const bv = bookVector(b, authors)
      return {
        book: b,
        similarity: cosine(tv, bv),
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
