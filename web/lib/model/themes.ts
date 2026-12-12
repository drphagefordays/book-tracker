/*
 * The open theme vocabulary (plan F1/F2/F4): base subgenres are parents
 * (taste.tag_weights, BASE_TAGS), finer themes are children in
 * data/themes.json, and the reader's decisions about them live in the
 * feedback log. Mirrored in scripts/perihelion/model.py (resolve_themes,
 * theme_decision_entry); parity is pinned by data/fixtures/model_golden.json.
 *
 *   themes.json   catalogue: candidates the weekly enrichment proposes,
 *                 written by scripts (never activates anything)
 *   taste log     decisions: theme-accept / theme-reject / theme-rename /
 *                 theme-merge entries with a `theme` record
 *   resolveThemes file + log (+ custom tags migrated on the fly) → the
 *                 vocabulary in force, a pure function, so a decision syncs
 *                 like any other event and replays identically everywhere
 *
 * Hierarchical shrinkage (Gelman & Hill 2007, "Data Analysis Using
 * Regression and Multilevel/Hierarchical Models", ch. 12–13): a book that
 * carries an active child theme keeps its parent's `tag:<parent>` feature
 * and gains `theme:<key>` with prior mean 0 and sd PRIOR_SD.theme (0.15,
 * posterior.ts). The child's utility is therefore the parent's plus a
 * deviation that starts at 0 and is learned only from books carrying it. A
 * new theme leaves every posterior mean, hence every predicted rating,
 * unchanged until there is evidence on books that carry it (tested).
 */
import type { Author, BookRecord, FeedbackEntry, TasteData, ThemeDecisionRecord, ThemeEntry, ThemesData } from "../types"

/** Same list as posterior.ts BASE_TAGS (copied: posterior.ts imports this module). */
const BASE = [
  "alien-biology-uplift",
  "climate-sf",
  "cosmology",
  "cozy-humanist-sf",
  "first-contact",
  "hard-sf",
  "near-future-tech",
  "political-imperial-sf",
  "post-human-ai",
  "space-opera",
  "speculative-history",
]

/** Log actions that carry a ThemeDecisionRecord. */
export const THEME_ACTIONS = ["theme-accept", "theme-reject", "theme-rename", "theme-merge"]

export interface ResolvedTheme extends ThemeEntry {
  feature: "theme" | "tag"
  aliases: string[]
  /** Keys merged into this one (transitively); their theme_probs count for it. */
  merged_from: string[]
  /** ISO date of the last decision applied, if any. */
  decided?: string
}

/** Code-unit order (Python parity), not localeCompare. */
function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

const day = (iso?: string) => (iso && iso.length >= 10 ? iso.slice(0, 10) : undefined)

/** Lower-case, accents and punctuation folded to single spaces: how labels and aliases are compared. */
export function normLabel(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
}

/** Theme key of a label: normLabel with dashes. */
export function themeKey(label: string): string {
  return normLabel(label).replace(/ /g, "-") || "theme"
}

/**
 * Raw hand-tag values of a book (own tags 0.8^i, author tags +0.35), without
 * the enrichment's tag_probs, so the migration parent depends only on what the
 * reader and scanner tagged.
 */
function handTagValues(book: BookRecord, authors: Author[]): Record<string, number> {
  const v: Record<string, number> = {}
  ;(book.tags ?? []).forEach((t, i) => {
    v[t] = Math.max(v[t] ?? 0, Math.pow(0.8, i))
  })
  const aid = book.author_id || ""
  const name = (book.author ?? "").toLowerCase()
  const author = authors.find(
    (a) => (aid && a.id === aid) || a.name.toLowerCase() === name || (a.aliases ?? []).some((x) => x.toLowerCase() === name)
  )
  for (const t of author?.tags ?? []) v[t] = (v[t] ?? 0) + 0.35
  return v
}

/**
 * Parent for a custom theme migrated from tag_weights: the base subgenre
 * with the largest co-occurrence Σ_books x_child·x_base over hand tags (the
 * empirical second moment; tag co-occurrence is the standard signal for
 * inducing a tag hierarchy: Heymann & Garcia-Molina 2006, "Collaborative
 * creation of communal hierarchical taxonomies in social tagging systems",
 * Stanford TR). Ties go to the first base tag in key order; no
 * co-occurrence → null (top-level). Display and grouping only: a migrated
 * theme keeps its own `tag:` feature, so the parent never touches a prediction.
 */
export function coOccurrenceParent(key: string, taste: TasteData, books: BookRecord[], authors: Author[]): string | null {
  const parents = BASE.filter((t) => t in (taste.tag_weights ?? {}) && t !== key)
  const score: Record<string, number> = {}
  for (const b of books) {
    const v = handTagValues(b, authors)
    const xk = v[key] ?? 0
    if (xk <= 0) continue
    for (const p of parents) if ((v[p] ?? 0) > 0) score[p] = (score[p] ?? 0) + xk * v[p]
  }
  let best: string | null = null
  for (const p of parents) if ((score[p] ?? 0) > 0 && (best === null || score[p] > score[best] + 1e-12)) best = p
  return best
}

function migratedSupport(key: string, books: BookRecord[], authors: Author[]): number {
  return books.filter((b) => (handTagValues(b, authors)[key] ?? 0) > 0).length
}

/** Order decisions are replayed in: oldest first; same day, the log's lower index (newer) last. */
function decisionsOf(taste: TasteData): { rec: ThemeDecisionRecord; date: string }[] {
  const log = taste.feedback_history ?? []
  const out: { rec: ThemeDecisionRecord; date: string; idx: number }[] = []
  log.forEach((f, idx) => {
    if (!THEME_ACTIONS.includes(f.action) || !f.theme || typeof f.theme.key !== "string") return
    out.push({ rec: f.theme, date: day(f.date) ?? "1970-01-01", idx })
  })
  out.sort((a, b) => cmp(a.date, b.date) || b.idx - a.idx)
  return out.map(({ rec, date }) => ({ rec, date }))
}

/**
 * The vocabulary in force: themes.json entries, plus custom tags migrated
 * (F1), with every logged decision replayed in date order. Sorted by key.
 *
 * Custom themes (taste.tag_weights keys outside BASE_TAGS, the app's old
 * theme_add) become active entries with feature "tag": they keep their
 * `tag:<key>` feature and slider prior, exactly as before, so migrating them
 * changes no prediction; only a parent (coOccurrenceParent) is added for
 * grouping. A themes.json entry whose key is a tag_weights key is also
 * tag-backed (one feature per key, never two). Entries whose key is a base
 * subgenre are dropped (a parent is not its own child).
 *
 * Decisions (THEME_ACTIONS; signals.ts recordThemeDecision, feeds.py `theme`):
 *   accept  candidate/retired → active (optional parent override)
 *   reject  → retired
 *   rename  label only; the key is stable, so features and logs stay valid
 *   merge   from → retired with merged_into; `into` gains from's key and
 *           aliases, and from's theme_probs count for it (max); merging an
 *           active theme into a candidate activates the candidate (the reader
 *           has kept the idea, under another name). `into` may be a base
 *           subgenre: the theme then simply folds into its parent tag.
 * Tag-backed themes ignore reject and merge (their feature is a slider;
 * remove the slider instead). Decisions on unknown keys are ignored.
 */
export function resolveThemes(
  file: ThemesData | undefined | null,
  taste: TasteData,
  books: BookRecord[] = [],
  authors: Author[] = []
): ResolvedTheme[] {
  const tags = taste.tag_weights ?? {}
  const byKey = new Map<string, ResolvedTheme>()
  for (const e of file?.themes ?? []) {
    if (!e || typeof e.key !== "string" || !e.key || byKey.has(e.key) || BASE.includes(e.key)) continue
    const parent = e.parent && e.parent in tags && e.parent !== e.key ? e.parent : null
    byKey.set(e.key, {
      ...e,
      parent,
      aliases: [...(e.aliases ?? [])],
      feature: e.key in tags ? "tag" : "theme",
      merged_from: [],
    })
  }
  const fallback = day(taste.updated_at) ?? "1970-01-01"
  for (const key of Object.keys(tags).sort(cmp)) {
    if (BASE.includes(key) || byKey.has(key)) continue
    const first = (taste.feedback_history ?? [])
      .filter((f) => f.target === key || f.deltas?.[key] !== undefined)
      .map((f) => day(f.date) ?? fallback)
      .sort(cmp)[0]
    byKey.set(key, {
      key,
      label: tags[key].label || key,
      ...(tags[key].description ? { description: tags[key].description } : {}),
      parent: coOccurrenceParent(key, taste, books, authors),
      aliases: [],
      status: "active",
      added: first ?? fallback,
      support: migratedSupport(key, books, authors),
      feature: "tag",
      source: "migration",
      merged_from: [],
    })
  }

  for (const { rec, date } of decisionsOf(taste)) {
    const t = byKey.get(rec.key)
    if (!t) continue
    switch (rec.decision) {
      case "accept":
        if (t.merged_into) break
        t.status = "active"
        if (rec.parent && rec.parent in tags && rec.parent !== t.key) t.parent = rec.parent
        t.decided = date
        break
      case "reject":
        if (t.feature === "tag") break
        t.status = "retired"
        t.decided = date
        break
      case "rename":
        if (rec.label && rec.label.trim()) {
          const old = t.label
          t.label = rec.label.trim()
          if (old && !t.aliases.includes(old)) t.aliases.push(old)
          t.decided = date
        }
        break
      case "merge": {
        const into = rec.into
        if (!into || into === t.key || t.feature === "tag" || t.merged_into) break
        const target = byKey.get(into)
        if (!target && !(into in tags)) break
        if (target && (target.merged_into || target.key === t.key)) break
        const wasActive = t.status === "active"
        t.status = "retired"
        t.merged_into = into
        t.decided = date
        if (target) {
          for (const a of [t.key, t.label, ...t.aliases]) if (a && !target.aliases.includes(a) && a !== target.label) target.aliases.push(a)
          for (const k of [t.key, ...t.merged_from]) if (!target.merged_from.includes(k)) target.merged_from.push(k)
          if (wasActive && target.status === "candidate") target.status = "active"
          target.decided = date
        }
        break
      }
    }
  }
  return [...byKey.values()].sort((a, b) => cmp(a.key, b.key))
}

/** Active themes with their own model feature, sorted by key: the `theme:<key>` features. */
export function themeFeatureKeys(themes: ResolvedTheme[]): string[] {
  return themes.filter((t) => t.status === "active" && t.feature === "theme").map((t) => t.key)
}

/** A theme by key, label or alias (normLabel compare): exact key first, then key, label, alias. */
export function findTheme(themes: ResolvedTheme[], text: string): ResolvedTheme | undefined {
  const n = normLabel(text)
  if (!n) return undefined
  const hit =
    themes.find((t) => t.key === text) ??
    themes.find((t) => normLabel(t.key) === n) ??
    themes.find((t) => normLabel(t.label) === n) ??
    themes.find((t) => t.aliases.some((a) => normLabel(a) === n))
  return hit
}

export interface ThemeDecisionArgs {
  decision: "accept" | "reject" | "rename" | "merge"
  /** Key, label or alias of the theme decided on. */
  theme: string
  /** rename: new label. */
  label?: string
  /** merge: key, label or alias of the theme (or a tag_weights key) to merge into. */
  into?: string
  /** accept: parent override (a tag_weights key). */
  parent?: string
}

/**
 * The log entry a decision writes, or null with a reason when it would change
 * nothing (unknown theme, already in that state, tag-backed theme rejected or
 * merged, merge into itself or into a merged theme). Shared by the app
 * (signals.ts recordThemeDecision) and email replies (feeds.py `theme …`),
 * which produce the same entry for the same command (golden fixture).
 */
export function themeDecisionEntry(
  themes: ResolvedTheme[],
  taste: TasteData,
  args: ThemeDecisionArgs,
  todayIso: string
): { entry: FeedbackEntry | null; reason: string } {
  const t = findTheme(themes, args.theme)
  if (!t) return { entry: null, reason: `unknown theme "${args.theme}"` }
  const date = todayIso
  const tags = taste.tag_weights ?? {}
  switch (args.decision) {
    case "accept": {
      const parent = args.parent ? (args.parent in tags ? args.parent : undefined) : undefined
      if (args.parent && !parent) return { entry: null, reason: `unknown parent "${args.parent}"` }
      if (t.merged_into) return { entry: null, reason: `"${t.label}" was merged into ${t.merged_into}` }
      if (t.status === "active" && (!parent || parent === t.parent))
        return { entry: null, reason: `"${t.label}" is already active` }
      return {
        entry: {
          date,
          action: "theme-accept",
          target: t.key,
          theme: { decision: "accept", key: t.key, ...(parent ? { parent } : {}) },
          note: `Accepted theme "${t.label}"${parent ? ` under ${tags[parent].label}` : ""}`,
        },
        reason: "",
      }
    }
    case "reject":
      if (t.feature === "tag") return { entry: null, reason: `"${t.label}" is a slider; remove the slider instead` }
      if (t.status === "retired") return { entry: null, reason: `"${t.label}" is already retired` }
      return {
        entry: {
          date,
          action: "theme-reject",
          target: t.key,
          theme: { decision: "reject", key: t.key },
          note: `Rejected theme "${t.label}"`,
        },
        reason: "",
      }
    case "rename": {
      const label = (args.label ?? "").trim()
      if (!label) return { entry: null, reason: "rename needs a new label" }
      if (label === t.label) return { entry: null, reason: `"${t.label}" already has that label` }
      return {
        entry: {
          date,
          action: "theme-rename",
          target: t.key,
          theme: { decision: "rename", key: t.key, label },
          note: `Renamed theme "${t.label}" to "${label}"`,
        },
        reason: "",
      }
    }
    case "merge": {
      if (t.feature === "tag") return { entry: null, reason: `"${t.label}" is a slider; it cannot be merged` }
      if (t.merged_into) return { entry: null, reason: `"${t.label}" was already merged into ${t.merged_into}` }
      const raw = (args.into ?? "").trim()
      const into = raw in tags ? undefined : findTheme(themes, raw)
      const intoKey = raw in tags ? raw : into?.key
      if (!intoKey) return { entry: null, reason: `unknown theme "${raw}"` }
      if (intoKey === t.key) return { entry: null, reason: "cannot merge a theme into itself" }
      if (into?.merged_into) return { entry: null, reason: `"${into.label}" was merged into ${into.merged_into}` }
      const intoLabel = into?.label ?? tags[intoKey]?.label ?? intoKey
      return {
        entry: {
          date,
          action: "theme-merge",
          target: t.key,
          theme: { decision: "merge", key: t.key, into: intoKey },
          note: `Merged theme "${t.label}" into "${intoLabel}"`,
        },
        reason: "",
      }
    }
  }
}
