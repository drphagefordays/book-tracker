import type { BookHonor, BookRecord, TasteData } from "./types"
import catalogJson from "../../data/award_catalog.json"
import { isBacklist } from "./backlist"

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
 * LEGACY score only (lib/scoring.ts legacyScoreBook). The preference model
 * does not use this: there, honors are the features honor:won /
 * honor:nominated / pedigree (boost/12, whole-word wordMatch, see
 * lib/model/features.ts) with learned weights. Remove once the legacy score is.
 *
 * A book's own honors outrank its author's pedigree: a win scores 1.5× the
 * award's boost, a finalist/shortlist nomination 1×, a longlist 0.5×.
 * No Python twin: the weekly scan scores only through the model.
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

/** Identity of one honor at one result (display keys). Same as honor_key() in scripts/award_catalog.py. */
export function honorKey(bookId: string, h: BookHonor): string {
  return [bookId, h.award, h.category ?? "", h.year ?? "", h.result].join("|")
}

const isLonglist = (h: BookHonor) => h.result !== "won" && h.stage === "longlist"

/**
 * Award Watch / alert-ledger key: one alert per honor per step it reaches.
 * honorKey plus "|longlist" while on a longlist, so longlist → shortlist (the
 * only stage upgrade merge_honor makes) alerts again, as nominee → winner does
 * through the result. Wins and non-longlist nominations keep honorKey, so
 * seen-lists stored before this change still match. Mirrors honor_alert_key().
 */
export function honorAlertKey(bookId: string, h: BookHonor): string {
  const key = honorKey(bookId, h)
  return isLonglist(h) ? `${key}|longlist` : key
}

/**
 * Keys whose presence in a seen-list / ledger means this alert was already
 * raised: the alert key; the same key with the year blank (raised before the
 * year was known, then filled in); for a longlist, the pre-stage honorKey
 * (stages never go down, so on a still-longlisted honor it can only mean this
 * longlist). Mirrors honor_alert_aliases() in scripts/award_catalog.py.
 */
export function honorAlertAliases(bookId: string, h: BookHonor): string[] {
  const keys = [honorAlertKey(bookId, h)]
  if (isLonglist(h)) keys.push(honorKey(bookId, h))
  if (h.year) {
    for (const k of honorAlertAliases(bookId, { ...h, year: undefined })) if (!keys.includes(k)) keys.push(k)
  }
  return keys
}

export interface HonorAlert {
  key: string
  /** Keys that mean "already seen" (see honorAlertAliases); includes key. */
  aliases: string[]
  book: BookRecord
  honor: BookHonor
  /** When the radar first saw it (falls back to the announcement date). */
  date: string
}

export interface BookHonorAlertGroup {
  book: BookRecord
  alerts: HonorAlert[]
  keys: string[]
  /** Most recent detection/announcement date across this book's honors. */
  date: string
  hasWin: boolean
}

/**
 * Every distinct honor of every book as an alert, newest first, wins first on ties.
 * Deduplicates identical alert keys and suppresses superseded nominations when a win
 * (or shortlist over longlist) already exists for the same book + award + year.
 * Muted books, dismissed books, and backlist books are skipped, matching the Python ledger.
 */
export function collectHonorAlerts(books: BookRecord[]): HonorAlert[] {
  const byKey = new Map<string, HonorAlert>()
  const seenBooks = new Set<string>()
  for (const book of books) {
    if (seenBooks.has(book.id)) continue
    seenBooks.add(book.id)
    if (book.tier === "muted" || book.user_signal === "dismissed") continue
    // Backlist books (plan B7) carry the ballots they came from; those are
    // old news, not alerts (Python mirror: build_feeds.update_honor_alerts).
    if (isBacklist(book)) continue
    const honors = book.honors ?? []
    if (honors.length === 0) continue

    const wonSlots = new Set<string>()
    const shortlistSlots = new Set<string>()
    for (const h of honors) {
      const slot = `${h.award}|${h.year ?? ""}`
      if (isWin(h)) wonSlots.add(slot)
      else if (!isLonglist(h)) shortlistSlots.add(slot)
    }

    for (const honor of honors) {
      const slot = `${honor.award}|${honor.year ?? ""}`
      // If the book already won this award/year, suppress the earlier nomination alert.
      if (!isWin(honor) && wonSlots.has(slot)) continue
      // If the book reached shortlist/finalist for this award/year, suppress the longlist alert.
      if (isLonglist(honor) && shortlistSlots.has(slot)) continue

      const key = honorAlertKey(book.id, honor)
      const date = honor.detected ?? honor.announced ?? ""
      const existing = byKey.get(key)
      if (!existing || date > existing.date) {
        byKey.set(key, {
          key,
          aliases: honorAlertAliases(book.id, honor),
          book,
          honor,
          date,
        })
      }
    }
  }
  return [...byKey.values()].sort(
    (a, b) =>
      b.date.localeCompare(a.date) ||
      Number(isWin(b.honor)) - Number(isWin(a.honor))
  )
}

/**
 * Group multiple honors for the same book into one display row so a book with
 * two prizes (e.g. Clarke + BSFA) never appears as duplicate stacked alerts.
 */
export function groupHonorAlertsByBook(alerts: HonorAlert[]): BookHonorAlertGroup[] {
  const byBook = new Map<string, BookHonorAlertGroup>()
  for (const a of alerts) {
    const existing = byBook.get(a.book.id)
    if (!existing) {
      byBook.set(a.book.id, {
        book: a.book,
        alerts: [a],
        keys: [a.key],
        date: a.date,
        hasWin: isWin(a.honor),
      })
    } else {
      existing.alerts.push(a)
      if (!existing.keys.includes(a.key)) existing.keys.push(a.key)
      if (a.date > existing.date) existing.date = a.date
      if (isWin(a.honor)) existing.hasWin = true
    }
  }
  return [...byBook.values()].map((g) => ({
    ...g,
    alerts: [...g.alerts].sort(
      (a, b) =>
        Number(isWin(b.honor)) - Number(isWin(a.honor)) ||
        b.date.localeCompare(a.date) ||
        (b.honor.year ?? 0) - (a.honor.year ?? 0)
    ),
  }))
}

/** Alerts none of whose aliases is in `seen` (Award Watch's unread list). */
export function unseenHonorAlerts(alerts: HonorAlert[], seen: ReadonlySet<string>): HonorAlert[] {
  return alerts.filter((a) => !a.aliases.some((k) => seen.has(k)))
}

/**
 * `seen` plus the key of every alert seen through an alias, for views that
 * test `seen.has(alert.key)` (components/award-watch.tsx). Pure; never
 * written back, so the stored seen-list keeps exactly what the reader opened.
 */
export function seenAlertKeys(alerts: HonorAlert[], seen: ReadonlySet<string>): Set<string> {
  const out = new Set(seen)
  for (const a of alerts) if (a.aliases.some((k) => seen.has(k))) out.add(a.key)
  return out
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
