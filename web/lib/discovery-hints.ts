/*
 * Weekly-enrichment outputs as discovery tie-breakers.
 *
 * The weekly scan (scripts/enrich.py) writes two files discovery can read:
 *   data/candidates.json   books ranked by personalised PageRank from the
 *                          reader's seeds over the author/series/award graph
 *                          (Haveliwala 2002), with `rank` (1 = most central);
 *   data/taste_query.json  a HyDE "ideal next book" description embedded in
 *                          the same PCA basis as the books (Gao et al. 2022),
 *                          tagged with that basis' `basis_id`.
 *
 * Both are used only to break ties in the model's order, never to move a
 * book past one the model prefers. The posterior is the one calibrated
 * quantity (principle 1: one model); PPR mass and a HyDE cosine are
 * unvalidated on ~28 books and no ratings, so letting them outweigh the
 * model would add a second, private notion of taste. Ties are common today
 * (11 hand tags, many books sharing a tag set), which is exactly where a
 * weak prior from the graph or the synopsis is better than ordering by id.
 *
 * The taste query is only comparable to book embeddings built with the same
 * basis: a refit (new encoder or `--refit-basis`) changes the PCA axes, so a
 * query whose `basis_id` differs from data/embedding_basis.json's `id` is
 * ignored rather than compared in mismatched coordinates.
 */
import type { BookRecord } from "./types"

export interface DiscoveryHints {
  /** Book id → rank in data/candidates.json (1 = closest to the reader's seeds). */
  candidateRank: Record<string, number>
  /** HyDE taste-query embedding, or null when absent or from another basis. */
  tasteQuery: number[] | null
  /**
   * Book id → rank in candidates.json `stretch` (plan J10): embedding
   * neighbours of 4★+ books filed outside the reader's top genres. The
   * stretch lane breaks model ties by it (`forStretch`).
   */
  stretchRank?: Record<string, number>
}

export const NO_HINTS: DiscoveryHints = { candidateRank: {}, tasteQuery: null, stretchRank: {} }

/**
 * Hints for the stretch lane: stretch-neighbour rank first, then the PPR
 * rank (offset past every stretch rank), so a model tie goes to the book
 * whose content is closest to what the reader loved outside their genres.
 */
export function forStretch(hints: DiscoveryHints): DiscoveryHints {
  const st = hints.stretchRank ?? {}
  const offset = Object.keys(st).length + 1
  const candidateRank: Record<string, number> = {}
  for (const [id, r] of Object.entries(hints.candidateRank)) candidateRank[id] = offset + r
  for (const [id, r] of Object.entries(st)) candidateRank[id] = r
  return { ...hints, candidateRank }
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v)
const isFiniteNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v)

/**
 * Hints from the raw JSON of candidates.json, taste_query.json and the id of
 * the current embedding basis. Anything missing or malformed is dropped.
 */
export function parseDiscoveryHints(
  candidates: unknown,
  tasteQuery: unknown,
  basisId: string | undefined
): DiscoveryHints {
  const candidateRank: Record<string, number> = {}
  if (isObj(candidates) && Array.isArray(candidates.books)) {
    candidates.books.forEach((row, i) => {
      if (!isObj(row) || typeof row.id !== "string" || row.id in candidateRank) return
      candidateRank[row.id] = isFiniteNum(row.rank) ? row.rank : i + 1
    })
  }
  const stretchRank: Record<string, number> = {}
  const st = isObj(candidates) && isObj(candidates.stretch) ? candidates.stretch : null
  if (st && Array.isArray(st.books)) {
    st.books.forEach((row, i) => {
      if (!isObj(row) || typeof row.id !== "string" || row.id in stretchRank) return
      stretchRank[row.id] = isFiniteNum(row.rank) ? row.rank : i + 1
    })
  }
  let query: number[] | null = null
  if (
    basisId &&
    isObj(tasteQuery) &&
    tasteQuery.basis_id === basisId &&
    Array.isArray(tasteQuery.embedding) &&
    tasteQuery.embedding.length > 0 &&
    tasteQuery.embedding.every(isFiniteNum)
  ) {
    query = tasteQuery.embedding as number[]
  }
  return { candidateRank, tasteQuery: query, stretchRank }
}

/** Cosine between a book's embedding and the taste query, or null if either is missing or lengths differ. */
export function queryCosine(book: Pick<BookRecord, "embedding">, query: number[] | null): number | null {
  const e = book.embedding
  if (!query || !e || e.length !== query.length) return null
  let d = 0
  let na = 0
  let nb = 0
  for (let i = 0; i < e.length; i++) {
    d += e[i] * query[i]
    na += e[i] * e[i]
    nb += query[i] * query[i]
  }
  return na > 0 && nb > 0 ? d / Math.sqrt(na * nb) : null
}

/**
 * Comparator for books the model ties: candidate rank (lower first, unranked
 * last), then taste-query cosine (higher first, missing last). 0 when the
 * hints don't separate them; callers then fall back to id.
 */
export function compareByHints(hints: DiscoveryHints): (a: BookRecord, b: BookRecord) => number {
  return (a, b) => {
    const ra = hints.candidateRank[a.id] ?? Infinity
    const rb = hints.candidateRank[b.id] ?? Infinity
    if (ra !== rb) return ra < rb ? -1 : 1
    const ca = queryCosine(a, hints.tasteQuery) ?? -Infinity
    const cb = queryCosine(b, hints.tasteQuery) ?? -Infinity
    if (ca !== cb) return ca > cb ? -1 : 1
    return 0
  }
}
