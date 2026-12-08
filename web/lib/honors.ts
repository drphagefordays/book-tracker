import type { BookHonor, BookRecord, TasteData } from "./types"

/*
 * Award catalog shared with scripts/award_catalog.py (keep the keys in step).
 * `boost` names the taste.award_boosts entry the award scores against.
 */
export interface AwardInfo {
  key: string
  label: string
  short: string
  boost: string
}

export const AWARD_CATALOG: AwardInfo[] = [
  { key: "hugo", label: "Hugo Award", short: "Hugo", boost: "Hugo" },
  { key: "nebula", label: "Nebula Award", short: "Nebula", boost: "Nebula" },
  { key: "clarke", label: "Arthur C. Clarke Award", short: "Clarke", boost: "Arthur C. Clarke" },
  { key: "bsfa", label: "BSFA Award", short: "BSFA", boost: "BSFA" },
  { key: "locus", label: "Locus Award", short: "Locus", boost: "Locus" },
  { key: "pkd", label: "Philip K. Dick Award", short: "PKD", boost: "Philip K. Dick" },
  { key: "campbell", label: "John W. Campbell Memorial Award", short: "Campbell", boost: "Campbell Memorial" },
  { key: "world-fantasy", label: "World Fantasy Award", short: "World Fantasy", boost: "World Fantasy" },
  { key: "british-fantasy", label: "British Fantasy Award", short: "British Fantasy", boost: "British Fantasy" },
  { key: "kitschies", label: "The Kitschies", short: "Kitschies", boost: "Kitschies" },
  { key: "le-guin", label: "Ursula K. Le Guin Prize", short: "Le Guin", boost: "Le Guin" },
  { key: "otherwise", label: "Otherwise Award", short: "Otherwise", boost: "Otherwise" },
  { key: "booker", label: "Booker Prize", short: "Booker", boost: "Booker" },
  { key: "international-booker", label: "International Booker Prize", short: "Intl Booker", boost: "Booker" },
  { key: "womens-prize", label: "Women's Prize for Fiction", short: "Women's Prize", boost: "Women's Prize" },
  { key: "national-book", label: "National Book Award", short: "NBA", boost: "National Book Award" },
  { key: "pulitzer", label: "Pulitzer Prize for Fiction", short: "Pulitzer", boost: "Pulitzer" },
]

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

/*
 * A book's own honors outrank its author's pedigree: a win scores 1.5× the
 * award's boost, a finalist/shortlist nomination 1×, a longlist 0.5×.
 * Mirrors honor_score() in scripts/build_feeds.py.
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
