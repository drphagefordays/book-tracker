/*
 * Follow authors and series, and turn what the scanner records into alerts:
 * new announcements, release dates that slip or move up, and the next
 * preorder dates for everything followed.
 *
 * Follows are personal, so they live in localStorage per profile rather than
 * in the shared data files. Date changes come from two places: the scanner's
 * `release_history` on each book (authoritative, written by
 * scripts/build_feeds.py), and the date this browser saw when you followed,
 * which catches a change even between scanner runs.
 */
import type { BookRecord } from "./types"
import { slugify } from "./scoring"

export interface FollowState {
  /** author id → ISO date followed */
  authors: Record<string, string>
  /** series key (see seriesKey) → { name, followed } */
  series: Record<string, { name: string; followed: string }>
  /** Book ids already known when the follow began (not "new"). */
  known: string[]
  /** book id → release date this browser last acknowledged */
  dates: Record<string, string>
  /** Alert keys already read. */
  seen: string[]
}

export const EMPTY_FOLLOWS: FollowState = { authors: {}, series: {}, known: [], dates: {}, seen: [] }

export function followsStorageKey(profileId: string): string {
  return `perihelion_follows_${profileId}_v1`
}

export function loadFollows(profileId: string): FollowState {
  try {
    const raw = JSON.parse(localStorage.getItem(followsStorageKey(profileId)) || "null")
    if (raw && typeof raw === "object") return { ...EMPTY_FOLLOWS, ...raw }
  } catch {
    // Fall through
  }
  return EMPTY_FOLLOWS
}

export function saveFollows(profileId: string, state: FollowState): void {
  try {
    localStorage.setItem(followsStorageKey(profileId), JSON.stringify(state))
  } catch {
    // Ignore quota errors
  }
}

export function seriesKey(name: string): string {
  return slugify(name)
}

const SERIES_PATTERNS: RegExp[] = [
  /\b(?:book|volume|vol\.|part|installment)\s+(\d+(?:\.\d+)?)\s+(?:in|of)\s+(?:the\s+)?(?:acclaimed\s+|beloved\s+)?([A-Z][\w'’\- ]+?)\s+(?:series|saga|sequence|cycle|trilogy|universe|duology)\b/i,
  /\bopening volume of (?:the\s+)?([A-Z][\w'’\- ]+?)(?:\s+(?:series|saga))?\b[,.]/i,
]

/**
 * The book's series: the explicit field if the scanner set it, otherwise a
 * best guess from phrases like "Book 5 in the Tyrant Philosophers series".
 */
export function seriesOf(book: BookRecord): { name: string; number?: number } | null {
  if (book.series) return { name: book.series, number: book.series_number }
  const text = book.synopsis ?? ""
  const m0 = text.match(SERIES_PATTERNS[0])
  if (m0) return { name: m0[2].trim(), number: Number(m0[1]) }
  const m1 = text.match(SERIES_PATTERNS[1])
  if (m1) return { name: m1[1].trim(), number: 1 }
  return null
}

export function authorIdOf(book: BookRecord): string {
  return book.author_id || slugify(book.author)
}

export function isFollowed(book: BookRecord, f: FollowState): boolean {
  if (f.authors[authorIdOf(book)]) return true
  const s = seriesOf(book)
  return Boolean(s && f.series[seriesKey(s.name)])
}

export type FollowAlertKind = "announced" | "slipped" | "moved-up" | "dated"

export interface FollowAlert {
  key: string
  kind: FollowAlertKind
  book: BookRecord
  /** Why it's followed: the author name or the series name. */
  via: string
  from?: string
  to?: string
  /** Positive = later. */
  shiftDays?: number
  /** ISO date the change happened or was recorded. */
  date?: string
}

function daysBetween(a?: string, b?: string): number | undefined {
  if (!a || !b || a.length < 10 || b.length < 10) return undefined
  const da = Date.parse(`${a.slice(0, 10)}T00:00:00Z`)
  const db = Date.parse(`${b.slice(0, 10)}T00:00:00Z`)
  if (Number.isNaN(da) || Number.isNaN(db)) return undefined
  return Math.round((db - da) / 86_400_000)
}

function dateAlertKind(from: string, to: string): FollowAlertKind {
  const shift = daysBetween(from, to)
  if (shift === undefined) return "dated" // e.g. "2027" → "2027-05-04"
  return shift > 0 ? "slipped" : "moved-up"
}

function followedSince(book: BookRecord, f: FollowState): { via: string; since: string } | null {
  const aid = authorIdOf(book)
  const s = seriesOf(book)
  const viaSeries = s ? f.series[seriesKey(s.name)] : undefined
  const viaAuthor = f.authors[aid]
  if (!viaAuthor && !viaSeries) return null
  // The earliest follow wins: that's when we started watching.
  if (viaAuthor && (!viaSeries || viaAuthor <= viaSeries.followed)) {
    return { via: book.author, since: viaAuthor }
  }
  return { via: viaSeries!.name, since: viaSeries!.followed }
}

/** Every alert for followed books, newest first. */
export function collectFollowAlerts(books: BookRecord[], f: FollowState): FollowAlert[] {
  const known = new Set(f.known)
  const out: FollowAlert[] = []
  for (const b of books) {
    const fol = followedSince(b, f)
    if (!fol) continue

    // Books already on your shelf are not news.
    if (b.is_cataloged || b.reading_status === "read") continue

    if (!known.has(b.id)) {
      // New to you: one alert, carrying its current date.
      out.push({
        key: `announced:${b.id}`,
        kind: "announced",
        book: b,
        via: fol.via,
        to: b.release_date,
        date: b.last_reported,
      })
      continue
    }

    // Changes the scanner recorded since the follow began.
    const hist = b.release_history ?? []
    const keys = new Set<string>()
    hist.forEach((h, i) => {
      if (h.changed_on < fol.since) return
      const to = hist[i + 1]?.date ?? b.release_date
      if (!to || to === h.date) return
      const key = `date:${b.id}:${h.date}>${to}`
      keys.add(key)
      out.push({
        key,
        kind: dateAlertKind(h.date, to),
        book: b,
        via: fol.via,
        from: h.date,
        to,
        shiftDays: daysBetween(h.date, to),
        date: h.changed_on,
      })
    })

    // A change this browser noticed that the history doesn't have yet.
    const ack = f.dates[b.id]
    if (ack && b.release_date && ack !== b.release_date) {
      const key = `date:${b.id}:${ack}>${b.release_date}`
      if (!keys.has(key)) {
        out.push({
          key,
          kind: dateAlertKind(ack, b.release_date),
          book: b,
          via: fol.via,
          from: ack,
          to: b.release_date,
          shiftDays: daysBetween(ack, b.release_date),
          date: b.last_reported,
        })
      }
    }
  }
  return out.sort((a, b) => (b.date ?? "").localeCompare(a.date ?? "") || a.key.localeCompare(b.key))
}

/** Following something marks its current books as known and their dates as seen. */
export function snapshotFor(books: BookRecord[], f: FollowState): Pick<FollowState, "known" | "dates"> {
  const known = new Set(f.known)
  const dates = { ...f.dates }
  for (const b of books) {
    if (!isFollowed(b, f)) continue
    known.add(b.id)
    if (!dates[b.id] && b.release_date) dates[b.id] = b.release_date
  }
  return { known: [...known], dates }
}

export function toggleAuthor(f: FollowState, authorId: string, books: BookRecord[], today: string): FollowState {
  const authors = { ...f.authors }
  if (authors[authorId]) delete authors[authorId]
  else authors[authorId] = today
  const next = { ...f, authors }
  return { ...next, ...snapshotFor(books, next) }
}

export function toggleSeries(f: FollowState, name: string, books: BookRecord[], today: string): FollowState {
  const series = { ...f.series }
  const k = seriesKey(name)
  if (series[k]) delete series[k]
  else series[k] = { name, followed: today }
  const next = { ...f, series }
  return { ...next, ...snapshotFor(books, next) }
}

/** Mark alerts read; date alerts also move the acknowledged date forward. */
export function markAlertsSeen(f: FollowState, alerts: FollowAlert[]): FollowState {
  const seen = new Set(f.seen)
  const known = new Set(f.known)
  const dates = { ...f.dates }
  for (const a of alerts) {
    seen.add(a.key)
    known.add(a.book.id)
    if (a.book.release_date) dates[a.book.id] = a.book.release_date
  }
  return { ...f, seen: [...seen], known: [...known], dates }
}

/** All series present in the data, with their books in reading order. */
export function seriesIndex(books: BookRecord[]): { name: string; books: BookRecord[] }[] {
  const map = new Map<string, { name: string; books: BookRecord[] }>()
  for (const b of books) {
    const s = seriesOf(b)
    if (!s) continue
    const k = seriesKey(s.name)
    if (!map.has(k)) map.set(k, { name: s.name, books: [] })
    map.get(k)!.books.push(b)
  }
  for (const v of map.values()) {
    v.books.sort(
      (a, b) =>
        (seriesOf(a)?.number ?? 999) - (seriesOf(b)?.number ?? 999) ||
        (a.release_date || "9999").localeCompare(b.release_date || "9999")
    )
  }
  return [...map.values()].sort((a, b) => a.name.localeCompare(b.name))
}
