import type { ScoredBook, TasteData } from "./types"
import { getSubgenreStyle, type SubgenreStyle } from "./subgenres"
import { subgenreEmblemPath } from "./assets"
import { hash01 } from "./similarity"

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
