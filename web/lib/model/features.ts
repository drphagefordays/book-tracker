/*
 * Book features for the preference model.
 *
 * A book is a vector x over a fixed, named feature space. Utility is linear:
 * u = wᵀx, in star units relative to the reader's mean rating. Mirrored in
 * scripts/perihelion/model.py (feature_vector()).
 *
 * Feature groups and their values:
 *   bias                    1 for every book (absorbs a global offset)
 *   tag:<key>               own tags 0.8^i in listed order (most defining first),
 *                           +0.35 for each of the author's usual tags; when the
 *                           scanner supplied tag_probs (Claude or embedding
 *                           tagger), value = ½·hand + ½·p
 *   tier:core, tier:watchlist   1 if the author is in that tier
 *   honor:won, honor:nominated  strongest own honor, boost/12 (longlist ×0.5)
 *   pedigree                strongest boost/12 over the book's own `awards` labels
 *                           (free-text awards the author won for earlier work), a label
 *                           counting when it contains a taste.award_boosts name as whole
 *                           words (wordMatch); not read from authors.json
 *   imprint                 strongest imprint boost/4
 *   series:continuation     1 if you've finished another book in its series
 *   theme:<key>             active child theme (lib/model/themes.ts): the book's
 *                           theme_probs[key] (max over keys merged into it),
 *                           clamped to 0–1; the parent's tag:<parent> stays as is
 *   emb:0…k−1               the book's PCA'd synopsis embedding, if present
 */
import type { Author, BookRecord, TasteData } from "../types"
import { type ResolvedTheme, themeFeatureKeys } from "./themes"

export const OWN_DECAY = 0.8
export const AUTHOR_TAG_WEIGHT = 0.35
export const AWARD_SCALE = 12
export const IMPRINT_SCALE = 4

export interface FeatureSpace {
  names: string[]
  index: Record<string, number>
  tags: string[]
  embeddingDims: number
  /** Active child themes with a `theme:<key>` feature, sorted (absent = none). */
  themes?: string[]
  /** theme key → theme_probs keys that count for it (itself, then keys merged into it). */
  themeSources?: Record<string, string[]>
}

export function slug(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "item"
  )
}

export function findAuthor(book: BookRecord, authors: Author[]): Author | undefined {
  const aid = book.author_id || slug(book.author)
  const name = book.author.toLowerCase()
  return authors.find(
    (a) =>
      a.id === aid ||
      a.name.toLowerCase() === name ||
      (a.aliases ?? []).some((x) => x.toLowerCase() === name)
  )
}

/** Whole-word, case-insensitive match of an award or imprint key inside a label. */
export function wordMatch(label: string, key: string): boolean {
  const esc = key.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  return new RegExp(`(^|[^a-z0-9])${esc}($|[^a-z0-9])`).test(label.toLowerCase())
}

/**
 * Feature names in a fixed order. Child-theme features (`theme:<key>`, from
 * `themes` = resolveThemes(...)) come right after the tags; without active
 * child themes the space is exactly the pre-theme one.
 */
/**
 * The per-author key (plan J7): the roster author's id when the book resolves
 * to one (aliases included), else the book's author_id, else a slug of the name.
 */
export function authorFeatureKey(book: BookRecord, authors: Author[]): string {
  return findAuthor(book, authors)?.id ?? (book.author_id || slug(book.author ?? ""))
}

/**
 * Authors that get an `author:<key>` feature: at least AUTHOR_FEATURE_MIN_BOOKS
 * books in the catalogue. One book's author effect is indistinguishable from
 * that book's own residual, so a feature would only add a dimension.
 */
export const AUTHOR_FEATURE_MIN_BOOKS = 2

export function authorFeatureKeys(books: BookRecord[], authors: Author[]): string[] {
  const n = new Map<string, number>()
  const seen = new Set<string>()
  for (const b of books) {
    if (seen.has(b.id)) continue
    seen.add(b.id)
    const k = authorFeatureKey(b, authors)
    if (k) n.set(k, (n.get(k) ?? 0) + 1)
  }
  return [...n.entries()]
    .filter(([, c]) => c >= AUTHOR_FEATURE_MIN_BOOKS)
    .map(([k]) => k)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}

export function buildFeatureSpace(
  taste: TasteData,
  books: BookRecord[],
  themes: ResolvedTheme[] = [],
  authors: Author[] = []
): FeatureSpace {
  const tags = Object.keys(taste.tag_weights ?? {}).sort()
  const authorKeys = authorFeatureKeys(books, authors)
  const themeKeys = themeFeatureKeys(themes)
  const themeSources: Record<string, string[]> = {}
  for (const t of themes) if (themeKeys.includes(t.key)) themeSources[t.key] = [t.key, ...t.merged_from]
  let embeddingDims = 0
  for (const b of books) embeddingDims = Math.max(embeddingDims, b.embedding?.length ?? 0)
  const names = [
    "bias",
    ...tags.map((t) => `tag:${t}`),
    ...themeKeys.map((t) => `theme:${t}`),
    "tier:core",
    "tier:watchlist",
    "honor:won",
    "honor:nominated",
    "pedigree",
    "imprint",
    "series:continuation",
    ...authorKeys.map((a) => `author:${a}`),
    ...Array.from({ length: embeddingDims }, (_, i) => `emb:${i}`),
  ]
  const index: Record<string, number> = {}
  names.forEach((n, i) => (index[n] = i))
  return { names, index, tags, embeddingDims, themes: themeKeys, themeSources }
}

/** A book's value for an active child theme: max clamped theme_probs over the theme's source keys. */
export function themeValue(book: BookRecord, sources: string[]): number {
  const p = book.theme_probs
  if (!p) return 0
  let v = 0
  for (const k of sources) {
    const x = p[k]
    if (typeof x === "number" && Number.isFinite(x)) v = Math.max(v, Math.min(1, x))
  }
  return v
}

/** Canonical award-boost key for an honor's catalog key (see lib/honors.ts). */
export type AwardBoostOf = (awardKey: string) => string

export function seriesKeyOf(book: BookRecord): string | null {
  return book.series ? slug(book.series) : null
}

/**
 * Series key → ids of books in it that you've finished (for series:continuation).
 * With `before` (an ISO date, point-in-time evaluation), only books whose
 * read_date is strictly before it count; a book without read_date never does.
 */
export function finishedSeries(books: BookRecord[], before?: string): Map<string, Set<string>> {
  const s = new Map<string, Set<string>>()
  for (const b of books) {
    const k = seriesKeyOf(b)
    if (!k || b.reading_status !== "read") continue
    if (before !== undefined && !(b.read_date && b.read_date.slice(0, 10) < before)) continue
    if (!s.has(k)) s.set(k, new Set())
    s.get(k)!.add(b.id)
  }
  return s
}

/** Tag values for one book, before projection into the feature space. */
export function tagValues(book: BookRecord, author: Author | undefined): Record<string, number> {
  const v: Record<string, number> = {}
  ;(book.tags ?? []).forEach((tag, i) => {
    v[tag] = Math.max(v[tag] ?? 0, Math.pow(OWN_DECAY, i))
  })
  for (const tag of author?.tags ?? []) v[tag] = (v[tag] ?? 0) + AUTHOR_TAG_WEIGHT
  const p = book.tag_probs
  if (p) {
    const keys = new Set([...Object.keys(v), ...Object.keys(p)])
    for (const k of keys) {
      const pk = Number(p[k] ?? 0)
      v[k] = 0.5 * (v[k] ?? 0) + 0.5 * (Number.isFinite(pk) ? Math.max(0, Math.min(1, pk)) : 0)
    }
  }
  return v
}

export function featureVector(
  book: BookRecord,
  space: FeatureSpace,
  authors: Author[],
  taste: TasteData,
  awardBoostOf: AwardBoostOf,
  readSeries: Map<string, Set<string>>
): number[] {
  const x = new Array(space.names.length).fill(0)
  // Scanner data can carry nulls or junk; one NaN would poison the whole posterior.
  const set = (name: string, value: unknown) => {
    const i = space.index[name]
    if (i !== undefined) x[i] = typeof value === "number" && Number.isFinite(value) ? value : 0
  }
  set("bias", 1)
  const author = findAuthor(book, authors)
  for (const [tag, value] of Object.entries(tagValues(book, author))) set(`tag:${tag}`, value)
  for (const t of space.themes ?? []) set(`theme:${t}`, themeValue(book, space.themeSources?.[t] ?? [t]))

  const tier = author?.tier ?? book.tier ?? "discovered"
  if (tier === "core") set("tier:core", 1)
  // Plan J7: the author's own effect, partially pooled under the tier
  // feature (prior mean 0, PRIOR_SD.author): tier says how your followed
  // authors do on average, this says how this one deviates.
  set(`author:${author?.id ?? (book.author_id || slug(book.author ?? ""))}`, 1)
  if (tier === "watchlist") set("tier:watchlist", 1)

  const boosts = taste.award_boosts ?? {}
  let won = 0
  let nom = 0
  for (const h of book.honors ?? []) {
    const boost = Number(boosts[awardBoostOf(h.award)] ?? 5) / AWARD_SCALE
    if (h.result === "won") won = Math.max(won, boost)
    else nom = Math.max(nom, boost * (h.stage === "longlist" ? 0.5 : 1))
  }
  set("honor:won", won)
  set("honor:nominated", nom)

  let pedigree = 0
  for (const label of book.awards ?? []) {
    for (const [k, v] of Object.entries(boosts)) {
      if (wordMatch(label, k)) pedigree = Math.max(pedigree, Number(v) / AWARD_SCALE)
    }
  }
  set("pedigree", pedigree)

  let imprint = 0
  for (const [k, v] of Object.entries(taste.imprint_boosts ?? {})) {
    if (book.imprint && wordMatch(book.imprint, k)) imprint = Math.max(imprint, Number(v) / IMPRINT_SCALE)
  }
  set("imprint", imprint)

  const sk = seriesKeyOf(book)
  const done = sk ? readSeries.get(sk) : undefined
  if (done && [...done].some((id) => id !== book.id)) set("series:continuation", 1)

  const e = book.embedding ?? []
  for (let i = 0; i < Math.min(e.length, space.embeddingDims); i++) set(`emb:${i}`, e[i])
  return x
}

/**
 * Subgenres a response about this book is evidence for, most defining first:
 * the book's own tags in listed order, then the author's tags. (B1: the old
 * code sorted alphabetically and nudged the first three.)
 */
export function definingTags(book: BookRecord, author: Author | undefined, known: Set<string>): string[] {
  const out: string[] = []
  for (const t of [...(book.tags ?? []), ...(author?.tags ?? [])]) {
    if (known.has(t) && !out.includes(t)) out.push(t)
  }
  return out
}
