/*
 * Reading pace, to-read queue and yearly recap.
 *
 * Pure functions over BookRecord so other features (time-to-finish estimates,
 * DNF tracking) can reuse them without touching the UI.
 *
 * Pace model. A finished book with a page count and a start date contributes
 * its pages spread evenly over the days from start to finish; without a start
 * date the pages land on the finish day. A book in progress contributes
 * current_page spread from its start to today. Pace is pages in the trailing
 * window divided by the window length in weeks. Spreading matters: a 600-page
 * book read over five weeks should raise each of those weeks a little, not one
 * week a lot, or the weekly series is mostly noise.
 *
 * Time to finish = remaining pages ÷ (pace / 7) days. When there is no page
 * history yet, the estimate falls back to the median days a finished book
 * took (start → finish), which needs no page counts at all.
 */
import type { BookRecord } from "./types"

const DAY_MS = 86_400_000

function parseIso(iso?: string): Date | null {
  if (!iso || iso.length < 10) return null
  const d = new Date(`${iso.slice(0, 10)}T00:00:00`)
  return Number.isNaN(d.getTime()) ? null : d
}

function dayIndex(d: Date): number {
  // Whole days since epoch in local time, robust to DST shifts.
  return Math.round(
    Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS
  )
}

function isoFromDayIndex(i: number): string {
  return new Date(i * DAY_MS).toISOString().slice(0, 10)
}

export interface PagesSpan {
  bookId: string
  startDay: number
  endDay: number
  pages: number
}

/** Each book's pages as a span of days (inclusive), per the pace model above. */
export function pageSpans(books: BookRecord[], todayIso: string): PagesSpan[] {
  const today = parseIso(todayIso)
  if (!today) return []
  const todayIdx = dayIndex(today)
  const spans: PagesSpan[] = []
  for (const b of books) {
    if (b.reading_status === "read") {
      const end = parseIso(b.read_date)
      if (!end || !b.pages || b.pages <= 0) continue
      const start = parseIso(b.started_date) ?? end
      const s = Math.min(dayIndex(start), dayIndex(end))
      spans.push({ bookId: b.id, startDay: s, endDay: dayIndex(end), pages: b.pages })
    } else if (b.reading_status === "dnf") {
      // Pages read before abandoning still count toward pace.
      const start = parseIso(b.started_date)
      const end = parseIso(b.dnf_date)
      const done = Math.min(b.current_page ?? 0, b.pages ?? Infinity)
      if (!start || !end || done <= 0) continue
      const s = Math.min(dayIndex(start), dayIndex(end))
      spans.push({ bookId: b.id, startDay: s, endDay: dayIndex(end), pages: done })
    } else if (b.reading_status === "reading") {
      const start = parseIso(b.started_date)
      const done = Math.min(b.current_page ?? 0, b.pages ?? Infinity)
      if (!start || done <= 0) continue
      spans.push({
        bookId: b.id,
        startDay: Math.min(dayIndex(start), todayIdx),
        endDay: todayIdx,
        pages: done,
      })
    }
  }
  return spans
}

function pagesBetween(spans: PagesSpan[], fromDay: number, toDay: number): number {
  let total = 0
  for (const s of spans) {
    const lo = Math.max(s.startDay, fromDay)
    const hi = Math.min(s.endDay, toDay)
    if (hi < lo) continue
    total += (s.pages * (hi - lo + 1)) / (s.endDay - s.startDay + 1)
  }
  return total
}

export interface WeekPages {
  /** ISO date of the first day of the 7-day bucket. */
  start: string
  pages: number
}

/** Pages per 7-day bucket, oldest first, the last bucket ending today. */
export function weeklyPages(
  books: BookRecord[],
  todayIso: string,
  weeks = 12
): WeekPages[] {
  const today = parseIso(todayIso)
  if (!today) return []
  const spans = pageSpans(books, todayIso)
  const end = dayIndex(today)
  const out: WeekPages[] = []
  for (let w = weeks - 1; w >= 0; w--) {
    const hi = end - w * 7
    const lo = hi - 6
    out.push({ start: isoFromDayIndex(lo), pages: Math.round(pagesBetween(spans, lo, hi)) })
  }
  return out
}

/** Average pages per week over the trailing window (default 8 weeks). */
export function pagesPerWeek(books: BookRecord[], todayIso: string, windowWeeks = 8): number {
  const series = weeklyPages(books, todayIso, windowWeeks)
  if (series.length === 0) return 0
  const total = series.reduce((s, w) => s + w.pages, 0)
  return Math.round((total / windowWeeks) * 10) / 10
}

/** Days from start to finish for finished books that recorded both. */
export function finishDurations(books: BookRecord[]): number[] {
  const out: number[] = []
  for (const b of books) {
    if (b.reading_status !== "read") continue
    const s = parseIso(b.started_date)
    const e = parseIso(b.read_date)
    if (!s || !e) continue
    out.push(Math.max(1, dayIndex(e) - dayIndex(s) + 1))
  }
  return out
}

function median(xs: number[]): number | null {
  if (xs.length === 0) return null
  const s = [...xs].sort((a, b) => a - b)
  const m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

export interface FinishEstimate {
  days: number
  /** ISO date the book would be finished at this pace. */
  date: string
  basis: "pace" | "median-duration"
  remainingPages?: number
}

/**
 * When the reader would finish a book at their current pace. Works for a
 * book in progress (remaining = pages − current_page) or one not started
 * (remaining = pages). Null when nothing is known to estimate from.
 */
export function estimateFinish(
  book: BookRecord,
  books: BookRecord[],
  todayIso: string,
  windowWeeks = 8
): FinishEstimate | null {
  const today = parseIso(todayIso)
  if (!today) return null
  const pace = pagesPerWeek(books, todayIso, windowWeeks)
  if (book.pages && book.pages > 0 && pace > 0) {
    const remaining = Math.max(0, book.pages - (book.current_page ?? 0))
    const days = Math.ceil(remaining / (pace / 7))
    return {
      days,
      date: isoFromDayIndex(dayIndex(today) + days),
      basis: "pace",
      remainingPages: remaining,
    }
  }
  const med = median(finishDurations(books))
  if (med === null) return null
  let days = Math.ceil(med)
  const started = parseIso(book.started_date)
  if (book.reading_status === "reading" && started) {
    days = Math.max(0, days - (dayIndex(today) - dayIndex(started)))
  }
  return { days, date: isoFromDayIndex(dayIndex(today) + days), basis: "median-duration" }
}

/**
 * The to-read queue: books marked Want to Read, in the reader's own order
 * (queue_rank, lower first), then unranked ones by match score if given.
 */
export function toReadQueue<T extends BookRecord>(
  books: T[],
  score: (b: T) => number = () => 0
): T[] {
  return books
    .filter((b) => b.reading_status === "want")
    .sort((a, b) => {
      const ra = a.queue_rank ?? Infinity
      const rb = b.queue_rank ?? Infinity
      if (ra !== rb) return ra - rb
      return score(b) - score(a)
    })
}

/** Rewrites queue_rank 0…n−1 so that `orderedIds` is the queue order. */
export function rankQueue(books: BookRecord[], orderedIds: string[]): BookRecord[] {
  const rank = new Map(orderedIds.map((id, i) => [id, i]))
  return books.map((b) => (rank.has(b.id) ? { ...b, queue_rank: rank.get(b.id) } : b))
}

export interface YearRecap {
  year: number
  books: BookRecord[]
  pages: number
  /** Books whose page count is known (pages total is over these). */
  pagedBooks: number
  ratedCount: number
  averageRating: number | null
  /** Primary subgenre → count, most read first. */
  genres: { tag: string; count: number }[]
  /** Books that themselves won an award. */
  awardWinners: BookRecord[]
  /** Books that were nominated (and did not win). */
  awardNominees: BookRecord[]
  topRated: BookRecord | null
  longest: BookRecord | null
  /** Books finished per month, Jan…Dec. */
  perMonth: number[]
}

/** Everything finished in a calendar year. */
export function yearRecap(books: BookRecord[], year: number): YearRecap {
  const done = books
    .filter((b) => b.reading_status === "read" && b.read_date?.startsWith(String(year)))
    .sort((a, b) => (a.read_date ?? "").localeCompare(b.read_date ?? ""))
  const rated = done.filter((b) => (b.rating ?? 0) > 0)
  const genreCount = new Map<string, number>()
  for (const b of done) {
    const tag = b.tags?.[0]
    if (tag) genreCount.set(tag, (genreCount.get(tag) ?? 0) + 1)
  }
  const perMonth = Array.from({ length: 12 }, () => 0)
  for (const b of done) {
    const m = Number(b.read_date?.slice(5, 7))
    if (m >= 1 && m <= 12) perMonth[m - 1]++
  }
  const paged = done.filter((b) => (b.pages ?? 0) > 0)
  const won = (b: BookRecord) => (b.honors ?? []).some((h) => h.result === "won")
  return {
    year,
    books: done,
    pages: paged.reduce((s, b) => s + (b.pages ?? 0), 0),
    pagedBooks: paged.length,
    ratedCount: rated.length,
    averageRating: rated.length
      ? Math.round((rated.reduce((s, b) => s + (b.rating ?? 0), 0) / rated.length) * 100) / 100
      : null,
    genres: [...genreCount.entries()]
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag)),
    awardWinners: done.filter(won),
    awardNominees: done.filter((b) => !won(b) && (b.honors?.length ?? 0) > 0),
    topRated:
      [...rated].sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0))[0] ?? null,
    longest: [...paged].sort((a, b) => (b.pages ?? 0) - (a.pages ?? 0))[0] ?? null,
    perMonth,
  }
}

/** Years that have at least one finished book, newest first. */
export function recapYears(books: BookRecord[]): number[] {
  const ys = new Set<number>()
  for (const b of books) {
    if (b.reading_status === "read" && b.read_date) {
      const y = Number(b.read_date.slice(0, 4))
      if (y > 1900) ys.add(y)
    }
  }
  return [...ys].sort((a, b) => b - a)
}
