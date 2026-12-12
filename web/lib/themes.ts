import type { ScoredBook, TasteData } from "./types"
import { getSubgenreStyle, type SubgenreStyle } from "./subgenres"
import { subgenreEmblemPath } from "./assets"
import { hash01 } from "./similarity"
import { BASE_TAGS, NEUTRAL_TAG_WEIGHT, TAG_SCALE, type Model, type ResolvedTheme } from "./model"

export interface DynamicTheme {
  key: string
  label: string
  weight: number
  count: number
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
 * appearing on tracked books — automatically surfacing newly discovered themes
 * without any hardcoded 8-genre ceiling.
 */
export function buildDynamicThemes(taste: TasteData, books: ScoredBook[]): DynamicTheme[] {
  const counts = new Map<string, number>()
  const allKeys = new Set<string>(Object.keys(taste.tag_weights ?? {}))

  for (const book of books) {
    const seenForBook = new Set<string>([...(book.matched_tags ?? []), ...(book.tags ?? [])])
    for (const raw of seenForBook) {
      const k = raw.trim().toLowerCase()
      if (!k) continue
      allKeys.add(k)
      counts.set(k, (counts.get(k) ?? 0) + 1)
    }
  }

  const list: DynamicTheme[] = []
  for (const key of allKeys) {
    const entry = taste.tag_weights?.[key]
    const style = resolveThemeStyle(key)
    const emblemSrc = subgenreEmblemPath(key)
    list.push({
      key,
      label: entry?.label ?? prettifyThemeKey(key),
      weight: Number(entry?.weight ?? 1.0),
      count: counts.get(key) ?? 0,
      hex: style.hex,
      softBg: style.softBg,
      border: style.border,
      emblemSrc,
      style,
      isCustom: !emblemSrc,
    })
  }

  // Sort active themes (with books) first, then highest taste weight, then count
  list.sort((a, b) => {
    const aHas = a.count > 0 ? 1 : 0
    const bHas = b.count > 0 ? 1 : 0
    if (aHas !== bHas) return bHas - aHas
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
    hex: "#6366f1",
    softBg: "rgba(99, 102, 241, 0.14)",
    border: "rgba(99, 102, 241, 0.34)",
    emblemSrc: subgenreEmblemPath("hard-sf"),
    style: getSubgenreStyle("hard-sf"),
    isCustom: false,
  }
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
