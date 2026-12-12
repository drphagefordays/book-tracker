import type { BookHonor, BookRecord, TasteData } from "./types"
import catalogJson from "../../data/award_catalog.json"

/*
 * Award catalog: data/award_catalog.json is the single source of truth, also
 * loaded by scripts/award_catalog.py. Edit the JSON, not this file.
 * `boost` names the taste.award_boosts entry the award scores against (the
 * preference model reads it through awardBoostOf, see lib/model/features.ts).
 */
export interface AwardInfo {
  key: string
  label: string
  short: string
  boost: string
}

/** Approximate announcement months (1–12); see the catalog's _about note. */
export interface AwardCalendar {
  approximate: boolean
  longlist_months: number[]
  shortlist_months: number[]
  winner_month: number | null
  note?: string
}

/** One catalog row as stored in data/award_catalog.json. */
export interface AwardCatalogEntry extends AwardInfo {
  /** Lower-cased substrings of the award's English Wikidata label. */
  patterns: string[]
  /** What a Wikidata "nominated for" usually means for this award. */
  default_stage?: string
  /** Categories this reader follows (informational). */
  categories: string[]
  calendar: AwardCalendar
}

export const AWARD_CATALOG_ENTRIES: AwardCatalogEntry[] = (
  catalogJson as { awards: AwardCatalogEntry[] }
).awards

export const AWARD_CATALOG: AwardInfo[] = AWARD_CATALOG_ENTRIES.map(({ key, label, short, boost }) => ({
  key,
  label,
  short,
  boost,
}))

const BY_KEY = new Map(AWARD_CATALOG.map((a) => [a.key, a]))

export function awardInfo(key: string): AwardInfo {
  return BY_KEY.get(key) ?? { key, label: key, short: key, boost: key }
}

export function isWin(h: BookHonor): boolean {
  return h.result === "won"
}

/** "Won", "Finalist", "Shortlist", "Longlist" or "Nominee". */
export function honorStageLabel(h: BookHonor): string {
  if (h.result === "won") return "Won"
  if (h.stage === "finalist") return "Finalist"
  if (h.stage === "shortlist") return "Shortlist"
  if (h.stage === "longlist") return "Longlist"
  return "Nominee"
}

/** "Hugo Award · Best Novel · 2027" */
export function honorTitle(h: BookHonor): string {
  return [awardInfo(h.award).label, h.category, h.year].filter(Boolean).join(" · ")
}

/** Wins first, then finalists/shortlists, then longlists; newest year first. */
export function sortHonors(honors: BookHonor[] | undefined): BookHonor[] {
  const rank = (h: BookHonor) =>
    h.result === "won" ? 0 : h.stage === "longlist" ? 2 : 1
  return [...(honors ?? [])].sort(
    (a, b) => rank(a) - rank(b) || (b.year ?? 0) - (a.year ?? 0)
  )
}

export interface HonorSummary {
  wins: number
  nominations: number
  top: BookHonor | null
}

export function summarizeHonors(honors: BookHonor[] | undefined): HonorSummary {
  const sorted = sortHonors(honors)
  return {
    wins: sorted.filter(isWin).length,
    nominations: sorted.filter((h) => !isWin(h)).length,
    top: sorted[0] ?? null,
  }
}

/**
 * LEGACY score only (lib/scoring.ts and build_feeds.py score_book). The
 * preference model does not use this: there, honors are the features
 * honor:won / honor:nominated / pedigree (boost/12, whole-word wordMatch, see
 * lib/model/features.ts) with learned weights. Remove once the legacy score is.
 *
 * A book's own honors outrank its author's pedigree: a win scores 1.5× the
 * award's boost, a finalist/shortlist nomination 1×, a longlist 0.5×.
 * Mirrors honor_score() in scripts/build_feeds.py.
 * @deprecated Legacy match score only; use the model's honor features.
 */
export function honorScore(honors: BookHonor[] | undefined, taste: TasteData): number {
  let best = 0
  for (const h of honors ?? []) {
    const boost = Number(taste.award_boosts?.[awardInfo(h.award).boost] ?? 5)
    const factor = h.result === "won" ? 1.5 : h.stage === "longlist" ? 0.5 : 1
    best = Math.max(best, Math.round(boost * factor * 10) / 10)
  }
  return best
}

/** Stable id for one honor at one result, so nominee → winner alerts again. */
export function honorKey(bookId: string, h: BookHonor): string {
  return [bookId, h.award, h.category ?? "", h.year ?? "", h.result].join("|")
}

export interface HonorAlert {
  key: string
  book: BookRecord
  honor: BookHonor
  /** When the radar first saw it (falls back to the announcement date). */
  date: string
}

export function collectHonorAlerts(books: BookRecord[]): HonorAlert[] {
  const out: HonorAlert[] = []
  for (const book of books) {
    for (const honor of book.honors ?? []) {
      out.push({
        key: honorKey(book.id, honor),
        book,
        honor,
        date: honor.detected ?? honor.announced ?? "",
      })
    }
  }
  return out.sort(
    (a, b) =>
      b.date.localeCompare(a.date) ||
      Number(isWin(b.honor)) - Number(isWin(a.honor))
  )
}

/* ------------------------------------------------------------------------ *
 * Award season: which awards are expected to announce a list or a winner
 * soon, for the weekly scan brief. The catalog calendar is approximate and
 * month-level, so an announcement month counts as "soon" when any day of it
 * falls inside [today, today + 7·weeks]. Pure (no clock); mirrors
 * award_season() in scripts/award_catalog.py, tested against the same
 * expected output from both sides.
 * ------------------------------------------------------------------------ */

export type AwardSeasonKind = "longlist" | "shortlist" | "winner"

export interface AwardSeasonEvent {
  kind: AwardSeasonKind
  /** Expected month, "YYYY-MM" (approximate). */
  month: string
}

export interface AwardSeasonEntry {
  key: string
  label: string
  short: string
  events: AwardSeasonEvent[]
}

const KIND_ORDER: AwardSeasonKind[] = ["longlist", "shortlist", "winner"]

function monthEvents(a: AwardCatalogEntry): [AwardSeasonKind, number][] {
  const c = a.calendar
  const out: [AwardSeasonKind, number][] = []
  for (const m of c?.longlist_months ?? []) out.push(["longlist", m])
  for (const m of c?.shortlist_months ?? []) out.push(["shortlist", m])
  if (c?.winner_month) out.push(["winner", c.winner_month])
  return out
}

export function awardSeason(todayIso: string, weeks: number): AwardSeasonEntry[] {
  const [y, m, d] = todayIso.slice(0, 10).split("-").map(Number)
  const startMs = Date.UTC(y, m - 1, d)
  const end = new Date(startMs + 7 * Math.max(0, Math.trunc(weeks)) * 86_400_000)
  const lo = y * 12 + (m - 1)
  const hi = end.getUTCFullYear() * 12 + end.getUTCMonth()
  const ranked: { first: string; order: number; entry: AwardSeasonEntry }[] = []
  AWARD_CATALOG_ENTRIES.forEach((a, order) => {
    const events: AwardSeasonEvent[] = []
    for (const [kind, month] of monthEvents(a)) {
      for (let year = y; year <= end.getUTCFullYear(); year++) {
        const idx = year * 12 + (month - 1)
        if (idx >= lo && idx <= hi) {
          events.push({ kind, month: `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}` })
        }
      }
    }
    if (!events.length) return
    events.sort((p, q) => p.month.localeCompare(q.month) || KIND_ORDER.indexOf(p.kind) - KIND_ORDER.indexOf(q.kind))
    ranked.push({ first: events[0].month, order, entry: { key: a.key, label: a.label, short: a.short, events } })
  })
  ranked.sort((p, q) => p.first.localeCompare(q.first) || p.order - q.order)
  return ranked.map((r) => r.entry)
}
