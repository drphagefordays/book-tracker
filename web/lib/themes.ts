import type { Author, ScoredBook, TasteData } from "./types"
import { getSubgenreStyle, type SubgenreStyle } from "./subgenres"
import { subgenreEmblemPath } from "./assets"
import { sameAuthor } from "./follows"
import { hash01 } from "./similarity"
import { BASE_TAGS, NEUTRAL_TAG_WEIGHT, TAG_SCALE, type Model, type ResolvedTheme } from "./model"
import { FRONTIER_MAX_RATED as FRONTIER_MAX_RATED_TAGS, isConfidentDislikeStored, stretchList } from "./discovery"
import type { DiscoveryHints } from "./discovery-hints"

/** Match-score threshold separating comfort-zone picks from <75% horizon stretch books. */
export const FRONTIER_MATCH_CUTOFF = 75

/**
 * The stretch ("Horizon") lane is the lower tail of the reader's own predicted
 * distribution, not only the books under a fixed 75% P(≥4★).
 *
 * match_score = round(100·P(rating ≥ 3.75★)) is calibrated to an absolute star
 * line, so its whole distribution moves with the reader's mean rating r̄ and
 * with the tier priors (posterior.ts: tier:core +0.5★, tier:watchlist +0.25★).
 * A book by a core author that the model knows nothing else about already
 * predicts 3.8 + 0.5 = 4.3★ ± 0.9, i.e. Φ(0.55/0.91) ≈ 73%. A profile built by
 * onboarding (every chosen author is core) plus generous ratings therefore puts
 * almost every unread book at or above 75%, and a fixed cut-off leaves the lane
 * empty. A threshold on a probability whose distribution is not stationary is
 * the wrong tool for a "relatively least expected" lane; a quantile is the
 * standard scale-free choice.
 *
 * Rule: the lane holds every unread book under 75%, and at least the lowest
 * HORIZON_MIN_SHARE of the unread pool (never fewer than HORIZON_MIN_BOOKS).
 * The cut-off only ever rises above 75, to the score just above the k-th lowest
 * book (ties included), and never above HORIZON_MAX_CUTOFF so the 75–89 band
 * keeps meaning "high signal".
 */
export const HORIZON_MIN_SHARE = 0.2
export const HORIZON_MIN_BOOKS = 3
export const HORIZON_MAX_CUTOFF = 85

type HorizonPoolBook = Pick<ScoredBook, "match_score" | "user_signal" | "reading_status" | "prediction">

/**
 * Books the lane is drawn from: unread, not dismissed, not already elected,
 * and not a confident dislike (plan J15, discovery.isConfidentDislike): low
 * because the model doesn't know yet, not because it knows you won't like it.
 */
export function inHorizonPool(b: HorizonPoolBook): boolean {
  return (
    b.user_signal !== "dismissed" &&
    b.user_signal !== "liked" &&
    b.reading_status !== "read" &&
    b.reading_status !== "dnf" &&
    !(b.prediction && isConfidentDislikeStored(b.prediction))
  )
}

/** The match_score below which a book sits in the stretch lane, for this list of books. */
export function horizonCutoff(books: readonly HorizonPoolBook[]): number {
  const scores = books
    .filter(inHorizonPool)
    .map((b) => b.match_score)
    .filter((x) => Number.isFinite(x))
    .sort((a, b) => a - b)
  if (scores.length === 0) return FRONTIER_MATCH_CUTOFF
  const k = Math.min(scores.length, Math.max(HORIZON_MIN_BOOKS, Math.ceil(HORIZON_MIN_SHARE * scores.length)))
  const under = scores.filter((x) => x < FRONTIER_MATCH_CUTOFF).length
  if (under >= k) return FRONTIER_MATCH_CUTOFF
  return Math.min(HORIZON_MAX_CUTOFF, Math.max(FRONTIER_MATCH_CUTOFF, scores[k - 1] + 1))
}

/**
 * Seed vocabulary of adjacent speculative genres: live-scouting queries and the
 * taste drawer's grouping. Whether a theme is frontier for the reader is decided
 * by evidence in buildDynamicThemes (plan J2), not by this list.
 */
export const FRONTIER_THEME_KEYS = new Set<string>([
  "biopunk-ecology",
  "cyberpunk-noir",
  "temporal-paradox",
  "weird-slipstream",
  "solarpunk-futures",
  "science-fantasy",
])

export type ThemeHorizonKind = "core" | "frontier" | "custom"

export interface DynamicTheme {
  key: string
  label: string
  description?: string
  weight: number
  count: number
  frontierCount: number
  newAuthorCount: number
  avgMatch: number | null
  horizonKind: ThemeHorizonKind
  hex: string
  softBg: string
  border: string
  emblemSrc: string | null
  style: SubgenreStyle
  isCustom: boolean
}

const EMERGENT_PALETTE = [
  "#38bdf8", // ion sky
  "#fb7185", // insurgent rose
  "#a3e635", // biopunk lime
  "#fbbf24", // solar gold
  "#2dd4bf", // xeno teal
  "#c084fc", // warp orchid
  "#fb923c", // ember orange
  "#60a5fa", // deep orbital blue
]

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace("#", "")
  const r = parseInt(clean.slice(0, 2), 16)
  const g = parseInt(clean.slice(2, 4), 16)
  const b = parseInt(clean.slice(4, 6), 16)
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

export function prettifyThemeKey(key: string): string {
  return key
    .split(/[-_]+/)
    .filter(Boolean)
    .map((w) => (w.length <= 2 ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1)))
    .join(" ")
}

export function slugifyTheme(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
}

export function resolveThemeStyle(key: string): SubgenreStyle {
  const base = getSubgenreStyle(key)
  if (base.hex !== "#737373") return base
  const idx = Math.floor(hash01(`theme:${key}`) * EMERGENT_PALETTE.length) % EMERGENT_PALETTE.length
  const hex = EMERGENT_PALETTE[idx]
  return {
    ...base,
    hex,
    softBg: hexToRgba(hex, 0.14),
    border: hexToRgba(hex, 0.34),
  }
}

/**
 * Dynamically builds the active theme set from `taste.tag_weights` union every tag
 * appearing on tracked books — automatically surfacing core, frontier (<75%), and
 * user-created themes without any hardcoded ceiling.
 */
export function buildDynamicThemes(
  taste: TasteData,
  books: ScoredBook[],
  authors: readonly Author[] = []
): DynamicTheme[] {
  const counts = new Map<string, number>()
  const frontierCounts = new Map<string, number>()
  const newAuthorCounts = new Map<string, number>()
  const matchSums = new Map<string, number>()
  const allKeys = new Set<string>(Object.keys(taste.tag_weights ?? {}))
  const activeAuthors = authors.filter((a) => a.tier !== "muted")
  const cutoff = horizonCutoff(books)

  const isTrackedAuthor = (book: ScoredBook): boolean => {
    if (authors.length === 0) return book.tier !== "discovered"
    return activeAuthors.some(
      (a) =>
        (book.author_id && a.id === book.author_id) ||
        sameAuthor({ id: book.author_id, name: book.author }, a, activeAuthors)
    )
  }

  const familiarCounts = new Map<string, number>()
  for (const book of books) {
    if (book.user_signal === "dismissed") continue
    const seenForBook = new Set<string>([...(book.matched_tags ?? []), ...(book.tags ?? [])])
    const familiar =
      book.reading_status === "read" ||
      book.reading_status === "reading" ||
      (book.rating ?? 0) > 0 ||
      book.user_signal === "liked" ||
      isTrackedAuthor(book)
    if (familiar) {
      for (const raw of seenForBook) {
        const k = raw.trim().toLowerCase()
        if (k) familiarCounts.set(k, (familiarCounts.get(k) ?? 0) + 1)
      }
    }
    const isFrontier = book.match_score < cutoff
    const isNewAuthor = book.tier === "discovered" || !isTrackedAuthor(book)
    for (const raw of seenForBook) {
      const k = raw.trim().toLowerCase()
      if (!k) continue
      allKeys.add(k)
      counts.set(k, (counts.get(k) ?? 0) + 1)
      matchSums.set(k, (matchSums.get(k) ?? 0) + book.match_score)
      if (isFrontier) frontierCounts.set(k, (frontierCounts.get(k) ?? 0) + 1)
      if (isNewAuthor) newAuthorCounts.set(k, (newAuthorCounts.get(k) ?? 0) + 1)
    }
  }

  const baseSet = new Set<string>(BASE_TAGS)
  const list: DynamicTheme[] = []
  for (const key of allKeys) {
    const entry = taste.tag_weights?.[key]
    const style = resolveThemeStyle(key)
    const emblemSrc = subgenreEmblemPath(key)
    const count = counts.get(key) ?? 0
    // Frontier by evidence (plan J2), not by a fixed list: a theme is
    // frontier while fewer than FRONTIER_MAX_RATED books carrying it are in
    // familiar territory (read, reading, rated, elected, or by an author
    // you track). It graduates to core/custom by itself as you engage.
    const horizonKind: ThemeHorizonKind =
      (familiarCounts.get(key) ?? 0) < FRONTIER_MAX_RATED_TAGS
        ? "frontier"
        : baseSet.has(key) || Boolean(emblemSrc)
          ? "core"
          : "custom"
    list.push({
      key,
      label: entry?.label ?? prettifyThemeKey(key),
      description: entry?.description,
      weight: Number(entry?.weight ?? 1.0),
      count,
      frontierCount: frontierCounts.get(key) ?? 0,
      newAuthorCount: newAuthorCounts.get(key) ?? 0,
      avgMatch: count > 0 ? Math.round((matchSums.get(key) ?? 0) / count) : null,
      horizonKind,
      hex: style.hex,
      softBg: style.softBg,
      border: style.border,
      emblemSrc,
      style,
      isCustom: !emblemSrc,
    })
  }

  // Sort: core themes with books first, then frontier/custom themes with books, then by weight & count
  const kindRank = (k: ThemeHorizonKind) => (k === "core" ? 0 : k === "frontier" ? 1 : 2)
  list.sort((a, b) => {
    const aHas = a.count > 0 ? 1 : 0
    const bHas = b.count > 0 ? 1 : 0
    if (aHas !== bHas) return bHas - aHas
    if (kindRank(a.horizonKind) !== kindRank(b.horizonKind)) {
      return kindRank(a.horizonKind) - kindRank(b.horizonKind)
    }
    if (Math.abs(b.weight - a.weight) > 0.01) return b.weight - a.weight
    if (b.count !== a.count) return b.count - a.count
    return a.label.localeCompare(b.label)
  })

  return list
}

export function primaryThemeForBook(book: ScoredBook, themes: DynamicTheme[]): DynamicTheme {
  const byKey = new Map(themes.map((t) => [t.key, t]))
  for (const tag of [...(book.matched_tags ?? []), ...(book.tags ?? [])]) {
    const hit = byKey.get(tag)
    if (hit) return hit
  }
  return themes[0] ?? {
    key: "hard-sf",
    label: "Hard SF",
    weight: 1,
    count: 1,
    frontierCount: 0,
    newAuthorCount: 0,
    avgMatch: 75,
    horizonKind: "core",
    hex: "#6366f1",
    softBg: "rgba(99, 102, 241, 0.14)",
    border: "rgba(99, 102, 241, 0.34)",
    emblemSrc: subgenreEmblemPath("hard-sf"),
    style: getSubgenreStyle("hard-sf"),
    isCustom: false,
  }
}

export interface HorizonNudge {
  book: ScoredBook
  isNewAuthor: boolean
  themeKey: string
  themeLabel: string
  themeHex: string
  kind: "new-genre" | "new-author" | "adjacent-bridge"
  badge: string
  reason: string
}

export interface HorizonNudgeContext {
  /** The model the scores came from (workspace `model`). */
  model: Model
  /** ISO week (lib/similarity isoWeek): seeds the explore and frontier draws. */
  week: string
  /** model.themes: child themes for frontier picks and explanations. */
  themes?: ResolvedTheme[]
  /** Weekly-enrichment tie-breakers (stretch neighbours, J10). */
  hints?: DiscoveryHints
}

/**
 * The Horizon nudges: the stretch lane's list from discovery.stretchList
 * (plan J1), one book per author. Each slot keeps its meaning:
 *   frontier slot → "new-genre" (an under-rated genre or child theme) or
 *                   "new-author" (an author with < 3 rated books)
 *   explore slot  → Thompson pick: "new-author" when untracked, else "adjacent-bridge"
 *   exploit slot  → best expected stars inside the lane, MMR-diversified
 * The reason is the model's own explanation (frontier element first). No hand
 * weights: what used to be 30·new genre + 24·new author + 0.45·score + 6·award
 * is now the posterior's Thompson draw and expected rating.
 */
export function pickHorizonNudges(
  books: readonly ScoredBook[],
  authors: readonly Author[],
  taste: TasteData,
  limit = 6,
  cutoff: number = horizonCutoff(books),
  ctx?: HorizonNudgeContext
): HorizonNudge[] {
  if (!ctx || limit <= 0) return []
  const activeAuthors = authors.filter((a) => a.tier !== "muted")
  const isTracked = (b: ScoredBook) =>
    activeAuthors.some(
      (a) =>
        (b.author_id && a.id === b.author_id) ||
        sameAuthor({ id: b.author_id, name: b.author }, a, activeAuthors)
    )
  const list = stretchList(ctx.model, [...books], {
    authors: [...authors],
    week: ctx.week,
    taste,
    themes: ctx.themes,
    k: limit,
    cutoff,
    hints: ctx.hints,
  })
  const ratedTagCounts = new Map<string, number>()
  for (const b of books) {
    if (!((b.rating ?? 0) > 0)) continue
    for (const t of new Set(b.tags ?? [])) ratedTagCounts.set(t, (ratedTagCounts.get(t) ?? 0) + 1)
  }
  return list.map((item) => {
    const book = item.book
    const isNewAuthor = book.tier === "discovered" || !isTracked(book)
    const tags = [...new Set([...(book.tags ?? []), ...(book.matched_tags ?? [])])]
    const el = item.frontier
    const genreKey =
      el && el.kind !== "author"
        ? el.key
        : tags.find((t) => (ratedTagCounts.get(t) ?? 0) < FRONTIER_MAX_RATED_TAGS) ?? tags[0] ?? "weird-slipstream"
    const themeLabel = el && el.kind !== "author" ? el.label : taste.tag_weights?.[genreKey]?.label ?? prettifyThemeKey(genreKey)
    const kind: HorizonNudge["kind"] =
      item.slot === "frontier" && el && el.kind !== "author"
        ? "new-genre"
        : isNewAuthor || (el && el.kind === "author")
          ? "new-author"
          : "adjacent-bridge"
    const badge =
      kind === "new-genre"
        ? `New Genre · ${book.match_score}%`
        : kind === "new-author"
          ? `New Voice · ${book.match_score}%`
          : `Stretch Orbit · ${book.match_score}%`
    return {
      book,
      isNewAuthor,
      themeKey: genreKey,
      themeLabel,
      themeHex: resolveThemeStyle(genreKey).hex,
      kind,
      badge,
      reason: item.explanation || item.uncertainty || `Stretch in ${themeLabel}`,
    }
  })
}

const PERIHELION_THEME_QUERIES: Record<string, string> = {
  "biopunk-ecology": "biopunk ecological science fiction novel",
  "cyberpunk-noir": "cyberpunk noir espionage science fiction novel",
  "temporal-paradox": "time travel paradox science fiction novel",
  "weird-slipstream": "new weird speculative slipstream novel",
  "solarpunk-futures": "solarpunk climate hope science fiction novel",
  "science-fantasy": "science fantasy dying earth novel",
  "hard-sf": "hard science fiction orbital physics novel",
  "space-opera": "space opera interstellar novel",
  "first-contact": "first contact alien xenolinguistics novel",
  "political-imperial-sf": "galactic empire political science fiction novel",
  "near-future-tech": "near future techno thriller science fiction novel",
  "post-human-ai": "artificial intelligence posthuman science fiction novel",
  "alien-biology-uplift": "alien biology evolution science fiction novel",
  "climate-sf": "climate fiction ecological science fiction novel",
  cosmology: "deep time cosmology megastructure science fiction novel",
  "cozy-humanist-sf": "cozy hopeful humanist science fiction novel",
  "speculative-history": "alternate history speculative science fiction novel",
}

export function themeSearchQuery(themeKey: string, label: string): string {
  return PERIHELION_THEME_QUERIES[themeKey] ?? `${label} science fiction speculative novel`
}

// ---- Theme distribution (plan F6, data part) ------------------------------------

/**
 * A theme counts as present on a book when its feature value is at least
 * this: an own tag in the first four positions (0.8³ ≈ 0.51), an author tag
 * plus anything, or an enrichment probability of "more likely than not".
 */
export const THEME_PRESENT = 0.5
/** Children shown under each parent: enough to show the spread, few enough to read on a radar spoke. */
export const CHILDREN_PER_PARENT = 3
/** Fewer rated books than this carrying a theme = little evidence (the discovery frontier, F5). */
export const FRONTIER_MAX_RATED = 3

export interface ThemeAxis {
  key: string
  label: string
  kind: "parent" | "child"
  /** Model feature behind it: tag:<key> or theme:<key> (child deviation from its parent). */
  feature: "tag" | "theme"
  parent: string | null
  /** Posterior mean on the 0.2–2.0 slider scale (a child: parent + its deviation). */
  weight: number
  /** Posterior sd on the slider scale. */
  sd: number
  /** Books in the catalogue carrying it (feature value ≥ THEME_PRESENT). */
  support: number
  /** Rated books carrying it (the evidence behind `weight`). */
  rated: number
  /** Ranking key: weight × support ("posterior mass × support"). */
  score: number
  /** Fewer than FRONTIER_MAX_RATED rated books: the estimate is mostly prior. */
  frontier: boolean
  children: ThemeAxis[]
}

type DistributionModel = Pick<Model, "post" | "vectors" | "observations" | "sliders">

/**
 * The theme distribution the radar should draw (plan F6): the n parents with
 * the most posterior mass × support, each with its CHILDREN_PER_PARENT
 * strongest active children, posterior mean ± sd on the slider scale.
 *
 *   parent (tag:p)   weight = w̄ + μ_p/TAG_SCALE,  sd = σ_p/TAG_SCALE
 *   child (theme:c)  weight = w̄ + (μ_p + μ_c)/TAG_SCALE,
 *                    sd = √(Σ_pp + Σ_cc + 2Σ_pc)/TAG_SCALE (a book with the
 *                    child at full strength gets both features, so its
 *                    utility is w_p + δ_c; the covariance term matters once
 *                    ratings make them correlated)
 *   child (tag-backed, migrated custom theme): its own tag, like a parent
 * with w̄ = mean slider over BASE_TAGS (referenceTagWeight). Weights are
 * clamped to 0.2–2.0 like tagWeightView. Ranking: weight × support, ties by
 * key (code units), so the output is a pure function of the model and
 * vocabulary. Unlike the old fixed 8 axes, accepted themes appear as soon as
 * books carry them, and a parent with no books drops out.
 *
 * "Posterior mass" is read as the slider-scale mean (positive, what a radar
 * radius shows); a disliked subgenre with many books still shows, short.
 * Thin data: with no ratings every weight is the slider prior and every sd
 * the prior sd (0.5 for tags, √(0.25²+0.15²)/0.5 ≈ 0.58 for children), so
 * the ordering is mostly support until ratings arrive.
 */
export function themeDistribution(
  model: DistributionModel,
  themes: ResolvedTheme[],
  n: number,
  opts: { taste?: TasteData; childrenPerParent?: number } = {}
): ThemeAxis[] {
  const { post } = model
  const { index } = post.space
  const sliders = model.sliders ?? {}
  const base = BASE_TAGS.filter((t) => t in sliders)
  const wbar = base.length ? base.reduce((s, t) => s + sliders[t], 0) / base.length : NEUTRAL_TAG_WEIGHT
  const r2 = (x: number) => Math.round(x * 100) / 100
  const r3 = (x: number) => Math.round(x * 1000) / 1000
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

  const ratedIds = new Set(model.observations.filter((o) => o.kind === "rating").map((o) => ("bookId" in o ? o.bookId : "")))
  const counts = (i: number) => {
    let support = 0
    let rated = 0
    for (const [id, x] of model.vectors) {
      if ((x[i] ?? 0) >= THEME_PRESENT) {
        support++
        if (ratedIds.has(id)) rated++
      }
    }
    return { support, rated }
  }
  const labelOf = (key: string) =>
    themes.find((t) => t.key === key)?.label ?? opts.taste?.tag_weights?.[key]?.label ?? prettifyThemeKey(key)
  const axis = (
    key: string,
    kind: "parent" | "child",
    feature: "tag" | "theme",
    parent: string | null,
    mean: number,
    variance: number,
    i: number
  ): ThemeAxis => {
    const weight = r2(Math.max(0.2, Math.min(2, wbar + mean / TAG_SCALE)))
    const { support, rated } = counts(i)
    return {
      key,
      label: labelOf(key),
      kind,
      feature,
      parent,
      weight,
      sd: r3(Math.sqrt(Math.max(0, variance)) / TAG_SCALE),
      support,
      rated,
      score: r3(weight * support),
      frontier: rated < FRONTIER_MAX_RATED,
      children: [],
    }
  }
  const order = (a: ThemeAxis, b: ThemeAxis) => b.score - a.score || b.weight - a.weight || cmp(a.key, b.key)

  const active = themes.filter((t) => t.status === "active")
  const childKeys = new Set(active.filter((t) => t.parent).map((t) => t.key))
  const parents: ThemeAxis[] = []
  for (const tag of post.space.tags) {
    if (childKeys.has(tag)) continue
    const i = index[`tag:${tag}`]
    parents.push(axis(tag, "parent", "tag", null, post.mean[i], post.cov[i][i], i))
  }
  // Top-level child-feature themes (no parent) stand as their own axis.
  for (const t of active) {
    const i = index[`theme:${t.key}`]
    if (t.parent || t.feature !== "theme" || i === undefined) continue
    parents.push(axis(t.key, "parent", "theme", null, post.mean[i], post.cov[i][i], i))
  }

  const k = Math.max(0, opts.childrenPerParent ?? CHILDREN_PER_PARENT)
  for (const p of parents) {
    const kids: ThemeAxis[] = []
    for (const t of active) {
      if (t.parent !== p.key) continue
      if (t.feature === "tag") {
        const i = index[`tag:${t.key}`]
        if (i !== undefined) kids.push(axis(t.key, "child", "tag", p.key, post.mean[i], post.cov[i][i], i))
        continue
      }
      const c = index[`theme:${t.key}`]
      const pi = index[`tag:${p.key}`]
      if (c === undefined || pi === undefined) continue
      const variance = post.cov[pi][pi] + post.cov[c][c] + 2 * post.cov[pi][c]
      kids.push(axis(t.key, "child", "theme", p.key, post.mean[pi] + post.mean[c], variance, c))
    }
    p.children = kids.sort(order).slice(0, k)
  }
  return parents.sort(order).slice(0, Math.max(0, n))
}
