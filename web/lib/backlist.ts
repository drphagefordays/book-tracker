/*
 * Backlist books (plan B7): SF books first published in the year before they
 * were added, written into data/books.json by `scripts/enrich.py --backlist`
 * with `origin: "backlist"`. They exist to give the preference model evidence
 * it can get now: a reader can triage them, or, having read one, rate it
 * (the model's strongest likelihood, posterior.ts NOISE.rating). They are not
 * releases to wait for, so they never appear as upcoming: not on the radar
 * stage, the "Upcoming" filter, the next-perihelion beacon, launch day, award
 * or follow alerts, email triggers, iCal/RSS or the digest (Python mirror:
 * scripts/perihelion/schema.py `is_backlist`). They do appear in calibration,
 * the manifest and search (labelled "Backlist · <year>"), the reading log and
 * discovery, like any other catalogue book.
 *
 * Why a field and not a tier: a book's tier is its author's (scoring.ts,
 * features.ts `tier:core`), so a "backlist" tier would hide a core author's
 * backlist book from the tier feature. `origin` is an optional catalog field:
 * old files stay valid, merge.ts treats it as catalog-owned, no schema bump.
 */
import type { BookOrigin, BookRecord } from "./types"
import { formatRelativeDate } from "./scoring"

export const BACKLIST_ORIGIN: BookOrigin = "backlist"

/** True for a book added as calibration material rather than tracked as a release. */
export function isBacklist(b: Pick<BookRecord, "origin"> | null | undefined): boolean {
  return b?.origin === BACKLIST_ORIGIN
}

/** "Backlist · 2026" (the year of first publication), or "Backlist" when the date has no year. */
export function backlistLabel(b: Pick<BookRecord, "release_date">): string {
  const y = /^\d{4}/.exec(b.release_date ?? "")?.[0]
  return y ? `Backlist · ${y}` : "Backlist"
}

/** The date line of a list row: the backlist label, else the release countdown. */
export function releaseLabel(
  b: Pick<BookRecord, "origin" | "release_date"> & { days_until_release: number | null }
): string {
  return isBacklist(b) ? backlistLabel(b) : formatRelativeDate(b.days_until_release, b.release_date)
}

/**
 * Whether a book belongs on the release radar (the orbital stage, the
 * upcoming list, the countdown beacon). A backlist book does only once the
 * reader has put it on a shelf (want, reading, read, DNF) or rated it, the
 * way a hand-logged book does.
 */
export function onReleaseRadar(b: Pick<BookRecord, "origin" | "reading_status" | "rating">): boolean {
  return !isBacklist(b) || Boolean(b.reading_status) || (b.rating ?? 0) > 0
}

/**
 * Whether the reader could already have read the book: a backlist book, or
 * any book whose full release date is on or before `todayIso`. Calibration
 * deals such books as "have you read it?" cards (calibration.ts
 * alreadyReadChance), since a read book can be rated.
 */
export function couldHaveRead(b: Pick<BookRecord, "origin" | "release_date">, todayIso?: string | null): boolean {
  if (isBacklist(b)) return true
  const d = b.release_date ?? ""
  return Boolean(todayIso) && /^\d{4}-\d{2}-\d{2}/.test(d) && d.slice(0, 10) <= todayIso!
}
