import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { BookRecord } from "./types"
import {
  PAGES_PER_SITTING,
  PRIOR_DAYS,
  betaQuantile,
  estimateFinish,
  finishDurations,
  gammaQuantile,
  median,
  pacePosterior,
  pageSpans,
  pagesPerWeek,
  rankQueue,
  recapYears,
  studentTQuantile,
  tagMix,
  toReadQueue,
  weeklyPages,
  yearRecap,
} from "./reading-stats"

// Fixed "today": nothing here depends on the real clock.
const TODAY = "2026-06-30"

function book(id: string, patch: Partial<BookRecord> = {}): BookRecord {
  return { id, author: "A", title: id, release_date: "2025-01-01", ...patch }
}

function addDays(iso: string, n: number): string {
  const [y, m, d] = iso.split("-").map(Number)
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10)
}

/** `count` finished books of `pages` each, back to back, each taking `days`, ending today. */
function steadyHistory(count: number, pages: number, days: number, today = TODAY): BookRecord[] {
  return Array.from({ length: count }, (_, i) => {
    const end = addDays(today, -i * days)
    return book(`h${i}`, {
      reading_status: "read",
      pages,
      started_date: addDays(end, -(days - 1)),
      read_date: end,
    })
  })
}

const PRIOR_WEEKLY = 7 * PAGES_PER_SITTING // prior mean ≈ 198.5 pages/week

describe("special functions", () => {
  it("match known quantiles", () => {
    expect(gammaQuantile(0.5, 1, 1)).toBeCloseTo(Math.LN2, 6)
    expect(gammaQuantile(0.9, 1, 2)).toBeCloseTo(Math.log(10) / 2, 6)
    expect(betaQuantile(0.3, 1, 1)).toBeCloseTo(0.3, 6)
    expect(studentTQuantile(0.975, 1)).toBeCloseTo(12.706, 2)
    expect(studentTQuantile(0.975, 10)).toBeCloseTo(2.228, 2)
    expect(studentTQuantile(0.975, 1000)).toBeCloseTo(1.962, 2)
  })
})

describe("pace posterior", () => {
  it("is the prior with no history, and pagesPerWeek stays 0", () => {
    const p = pacePosterior([], TODAY)
    expect(p.mean).toBeCloseTo(PRIOR_WEEKLY, 6)
    expect(p.exposureDays).toBe(0)
    expect(p.lo80).toBeLessThan(p.mean)
    expect(p.hi80).toBeGreaterThan(p.mean)
    expect(pagesPerWeek([], TODAY)).toBe(0)
  })

  it("does not divide a one-week history by 8 weeks", () => {
    // 350 pages in the last 7 days (50/day). Old code: 350 / 8 ≈ 44.
    const books = steadyHistory(1, 350, 7)
    const pace = pagesPerWeek(books, TODAY)
    expect(pace).toBeGreaterThan(PRIOR_WEEKLY)
    expect(pace).toBeLessThan(350)
    // Shrinks toward the prior with ~2 weeks of prior vs ~1 week of data.
    expect(pace).toBeGreaterThan(220)
  })

  it("converges to the reader's own pace with a long history", () => {
    const books = steadyHistory(20, 350, 7) // 20 weeks at 350/week
    const pace = pagesPerWeek(books, TODAY)
    expect(pace).toBeGreaterThan(300)
    expect(pace).toBeLessThan(350)
  })

  it("weights recent weeks more than old ones", () => {
    const old = steadyHistory(10, 700, 7, addDays(TODAY, -70)) // fast, long ago
    const recent = steadyHistory(10, 140, 7) // slow, last 10 weeks
    const pace = pagesPerWeek([...old, ...recent], TODAY)
    expect(pace).toBeLessThan(300)
    expect(pace).toBeGreaterThan(140)
  })

  it("narrows with more history", () => {
    const short = pacePosterior(steadyHistory(2, 350, 7), TODAY)
    const long = pacePosterior(steadyHistory(20, 350, 7), TODAY)
    const width = (p: typeof short) => (p.hi80 - p.lo80) / p.mean
    expect(width(long)).toBeLessThan(width(short))
    for (const p of [short, long]) {
      expect(p.lo80).toBeLessThan(p.mean)
      expect(p.mean).toBeLessThan(p.hi80)
      expect(p.mean).toBeCloseTo(p.shape / p.rate, 6)
    }
    expect(short.shape).toBeGreaterThan(PRIOR_DAYS)
  })

  it("counts DNF pages, with or without a start date", () => {
    const base = steadyHistory(4, 200, 7)
    const dnf = book("d", {
      reading_status: "dnf",
      pages: 500,
      current_page: 150,
      started_date: addDays(TODAY, -6),
      dnf_date: TODAY,
    })
    const dnfNoStart = { ...dnf, started_date: undefined }
    const p0 = pagesPerWeek(base, TODAY)
    expect(pagesPerWeek([...base, dnf], TODAY)).toBeGreaterThan(p0)
    expect(pagesPerWeek([...base, dnfNoStart], TODAY)).toBeGreaterThan(p0)
    const span = pageSpans([dnfNoStart], TODAY)[0]
    expect(span.pages).toBe(150)
    expect(span.endDay - span.startDay + 1).toBeGreaterThan(1) // imputed, not a spike
  })

  it("spreads a finished book with no start date over the median duration", () => {
    const books = [
      ...steadyHistory(3, 300, 10, addDays(TODAY, -30)),
      book("x", { reading_status: "read", pages: 300, read_date: TODAY }),
    ]
    const span = pageSpans(books, TODAY).find((s) => s.bookId === "x")!
    expect(span.endDay - span.startDay + 1).toBe(10)
  })
})

describe("H6: spans with a missing endpoint", () => {
  it("spreads a DNF with no dnf_date forward from its start, not onto one day", () => {
    // Reader's own pace: 200 pages in 10 days = 20 pages/day.
    const base = steadyHistory(3, 200, 10, addDays(TODAY, -40))
    const dnf = book("d", {
      reading_status: "dnf",
      pages: 500,
      current_page: 100,
      started_date: addDays(TODAY, -20),
      dnf_date: null,
    })
    const span = pageSpans([...base, dnf], TODAY).find((s) => s.bookId === "d")!
    expect(span.pages).toBe(100)
    expect(span.endDay - span.startDay + 1).toBe(5) // 100 pages ÷ 20 p/d
    // Days −20…−16 lie in the bucket −20…−14; nothing lands on later weeks.
    const w = weeklyPages([...base, dnf], TODAY, 3)
    expect(w.map((x) => x.pages)).toEqual([100, 0, 0])
  })

  it("caps a DNF with no dnf_date at today", () => {
    const base = steadyHistory(3, 200, 10, addDays(TODAY, -40))
    const dnf = book("d", {
      reading_status: "dnf",
      pages: 500,
      current_page: 400,
      started_date: addDays(TODAY, -3),
    })
    const span = pageSpans([...base, dnf], TODAY).find((s) => s.bookId === "d")!
    expect(span.endDay - span.startDay + 1).toBe(4) // would be 20 d, only 4 have passed
    expect(span.pages).toBe(400)
  })

  it("skips a DNF with neither date", () => {
    const dnf = book("d", { reading_status: "dnf", pages: 300, current_page: 50 })
    expect(pageSpans([dnf], TODAY)).toEqual([])
  })

  it("imputes a missing start from the book's length at the reader's median pace", () => {
    const books = [
      ...steadyHistory(3, 300, 10, addDays(TODAY, -60)), // 30 p/d
      book("short", { reading_status: "read", pages: 150, read_date: TODAY }),
      book("long", { reading_status: "read", pages: 900, read_date: TODAY }),
    ]
    const len = (id: string) => {
      const s = pageSpans(books, TODAY).find((x) => x.bookId === id)!
      return s.endDay - s.startDay + 1
    }
    expect(len("short")).toBe(5)
    expect(len("long")).toBe(30)
  })

  it("uses the median pace, robust to one stalled book", () => {
    const books = [
      ...steadyHistory(4, 300, 10, addDays(TODAY, -100)), // 30 p/d
      book("stalled", {
        reading_status: "read",
        pages: 300,
        started_date: addDays(TODAY, -300),
        read_date: addDays(TODAY, -101),
      }),
      book("x", { reading_status: "read", pages: 300, read_date: TODAY }),
    ]
    const s = pageSpans(books, TODAY).find((b) => b.bookId === "x")!
    expect(s.endDay - s.startDay + 1).toBe(10)
  })

  it("falls back to the median duration when finished books have no page counts", () => {
    const books = [
      book("a", { reading_status: "read", started_date: addDays(TODAY, -50), read_date: addDays(TODAY, -43) }),
      book("x", { reading_status: "read", pages: 900, read_date: TODAY }),
    ]
    const s = pageSpans(books, TODAY).find((b) => b.bookId === "x")!
    expect(s.endDay - s.startDay + 1).toBe(8)
  })
})

describe("estimateFinish", () => {
  const history = steadyHistory(12, 280, 7, addDays(TODAY, -14)) // ~40 pages/day

  it("keeps its old fields and adds an 80% interval", () => {
    const b = book("r", { reading_status: "reading", pages: 400, current_page: 100, started_date: addDays(TODAY, -5) })
    const est = estimateFinish(b, [...history, b], TODAY)!
    expect(est.basis).toBe("pace")
    expect(est.remainingPages).toBe(300)
    expect(est.days).toBeGreaterThan(0)
    expect(est.date).toBe(addDays(TODAY, est.days))
    expect(est.concurrent).toBe(1)
    expect(est.share).toBe(1)
    const iv = est.interval80!
    expect(iv.loDays).toBeLessThanOrEqual(est.days)
    expect(iv.hiDays).toBeGreaterThanOrEqual(est.days)
    expect(iv.hiDays).toBeGreaterThan(iv.loDays)
    expect(iv.loDate).toBe(addDays(TODAY, iv.loDays))
    expect(iv.hiDate).toBe(addDays(TODAY, iv.hiDays))
    // Point estimate = remaining / posterior mean pace.
    const pace = pacePosterior([...history, b], TODAY).mean / 7
    expect(est.days).toBe(Math.ceil(300 / pace))
  })

  it("is 0 days when nothing remains", () => {
    const b = book("r", { reading_status: "reading", pages: 400, current_page: 400, started_date: addDays(TODAY, -5) })
    const est = estimateFinish(b, [...history, b], TODAY)!
    expect(est.days).toBe(0)
    expect(est.interval80).toMatchObject({ loDays: 0, hiDays: 0 })
  })

  it("shares pace among books in progress", () => {
    const a = book("a", { reading_status: "reading", pages: 400, current_page: 50, started_date: addDays(TODAY, -4) })
    const b = book("b", { reading_status: "reading", pages: 400, current_page: 50, started_date: addDays(TODAY, -4) })
    const alone = estimateFinish(a, [...history, a], TODAY)!
    const both = estimateFinish(a, [...history, a, b], TODAY)!
    expect(both.concurrent).toBe(2)
    expect(both.share).toBeCloseTo(0.5, 6)
    // Equal books finish together: twice the pages read in all.
    expect(both.days).toBeGreaterThan(1.7 * alone.days)
    expect(both.interval80!.hiDays).toBeGreaterThan(alone.interval80!.hiDays)
  })

  it("gives the recently favoured book the larger share", () => {
    const fast = book("f", { reading_status: "reading", pages: 600, current_page: 250, started_date: addDays(TODAY, -6) })
    const slow = book("s", { reading_status: "reading", pages: 600, current_page: 20, started_date: addDays(TODAY, -6) })
    const all = [...history, fast, slow]
    const ef = estimateFinish(fast, all, TODAY)!
    const es = estimateFinish(slow, all, TODAY)!
    expect(ef.share!).toBeGreaterThan(0.5)
    expect(ef.share! + es.share!).toBeCloseTo(1, 6)
    expect(ef.days).toBeLessThan(es.days)
  })

  it("passes a finished book's share on (processor sharing)", () => {
    // Short other book: once it's done, the long one gets the full pace.
    const long = book("l", { reading_status: "reading", pages: 600, current_page: 0, started_date: TODAY })
    const short = book("s", { reading_status: "reading", pages: 30, current_page: 0, started_date: TODAY })
    const alone = estimateFinish(long, [...history, long], TODAY)!
    const both = estimateFinish(long, [...history, long, short], TODAY)!
    // Only ~30 extra pages of work, not double.
    expect(both.days).toBeLessThan(alone.days + 3)
  })

  it("a book not started joins the books in progress with an equal share", () => {
    const r = book("r", { reading_status: "reading", pages: 1000, current_page: 10, started_date: addDays(TODAY, -2) })
    const w = book("w", { reading_status: "want", pages: 300 })
    const est = estimateFinish(w, [...history, r, w], TODAY)!
    expect(est.concurrent).toBe(2)
    expect(est.share).toBeCloseTo(0.5, 6)
    expect(est.remainingPages).toBe(300)
  })

  it("falls back to the median duration without page history", () => {
    const books = [
      book("x", { reading_status: "read", started_date: "2026-06-01", read_date: "2026-06-10" }),
      book("y", { reading_status: "read", started_date: "2026-05-01", read_date: "2026-05-20" }),
    ]
    const w = book("w", { reading_status: "want" })
    const est = estimateFinish(w, books, TODAY)!
    expect(est.basis).toBe("median-duration")
    expect(est.days).toBe(15)
    expect(est.interval80).toBeUndefined()
    expect(estimateFinish(w, [], TODAY)).toBeNull()
  })
})

describe("DST-safe day math", () => {
  const savedTz = process.env.TZ
  beforeAll(() => {
    process.env.TZ = "America/New_York"
  })
  afterAll(() => {
    process.env.TZ = savedTz
  })

  it("counts days across the spring and autumn clock changes", () => {
    const books = [
      book("spring", { reading_status: "read", started_date: "2026-03-07", read_date: "2026-03-09", pages: 30 }),
      book("autumn", { reading_status: "read", started_date: "2026-10-31", read_date: "2026-11-02", pages: 30 }),
    ]
    expect(finishDurations(books)).toEqual([3, 3])
    for (const s of pageSpans(books, "2026-12-12")) expect(s.endDay - s.startDay).toBe(2)
  })

  it("keeps weekly buckets 7 days apart through DST", () => {
    const weeks = weeklyPages([], "2026-03-20", 4)
    expect(weeks.map((w) => w.start)).toEqual(["2026-02-21", "2026-02-28", "2026-03-07", "2026-03-14"])
    const nov = weeklyPages([], "2026-11-10", 2)
    expect(nov.map((w) => w.start)).toEqual(["2026-10-28", "2026-11-04"])
  })

  it("ignores impossible dates", () => {
    const b = book("x", { reading_status: "read", read_date: "2026-02-31", pages: 100 })
    expect(pageSpans([b], TODAY)).toEqual([])
  })
})

describe("yearRecap", () => {
  const read = (id: string, patch: Partial<BookRecord>) =>
    book(id, { reading_status: "read", read_date: "2025-05-01", ...patch })

  it("counts genres by fractional tag mix", () => {
    const mix = tagMix(["space-opera", "military", "space-opera"])
    expect(mix.get("space-opera")).toBeCloseTo(1 / 1.8, 6)
    expect(mix.get("military")).toBeCloseTo(0.8 / 1.8, 6)
    const r = yearRecap(
      [
        read("a", { tags: ["space-opera", "military"] }),
        read("b", { tags: ["space-opera", "military"] }),
        read("c", { tags: ["cyberpunk"] }),
        read("d", {}),
      ],
      2025
    )
    expect(r.genres).toEqual([
      { tag: "space-opera", count: 1.1 },
      { tag: "cyberpunk", count: 1 },
      { tag: "military", count: 0.9 },
    ])
  })

  it("reports a rating standard error and 95% t-interval", () => {
    const r = yearRecap(
      [3, 4, 5, 4].map((rating, i) => read(`b${i}`, { rating })),
      2025
    )
    expect(r.averageRating).toBe(4)
    expect(r.ratingSE).toBeCloseTo(0.408, 3)
    // t(3) = 3.182 → 4 ± 1.30, clamped at 5★.
    expect(r.ratingCI95!.lo).toBeCloseTo(2.7, 1)
    expect(r.ratingCI95!.hi).toBe(5)
  })

  it("H5: clamps the interval to the 0.5–5★ scale, not 1–5", () => {
    // 1.25 ± t(3)·0.144 = 1.25 ± 0.46 → lo 0.79, below the old 1★ clamp.
    const low = yearRecap([1, 1.5, 1, 1.5].map((rating, i) => read(`b${i}`, { rating })), 2025)
    expect(low.ratingCI95!.lo).toBeCloseTo(0.79, 2)
    // 0.75 ± 0.46 reaches below 0.5★ and is clamped there.
    const lower = yearRecap([0.5, 1, 0.5, 1].map((rating, i) => read(`b${i}`, { rating })), 2025)
    expect(lower.ratingCI95!.lo).toBe(0.5)
  })

  it("uses the same date parser as the pace (impossible dates excluded)", () => {
    const books = [
      read("ok", { read_date: "2025-03-10" }),
      read("bad", { read_date: "2025-02-31" }),
      read("junk", { read_date: "2025-xx-01" }),
    ]
    const r = yearRecap(books, 2025)
    expect(r.books.map((b) => b.id)).toEqual(["ok"])
    expect(r.perMonth[2]).toBe(1)
    expect(recapYears([read("bad", { read_date: "2024-02-31" })])).toEqual([])
  })

  it("has no interval below two ratings", () => {
    const one = yearRecap([read("a", { rating: 4 })], 2025)
    expect(one.averageRating).toBe(4)
    expect(one.ratingSE).toBeNull()
    expect(one.ratingCI95).toBeNull()
    const none = yearRecap([], 2025)
    expect(none.averageRating).toBeNull()
    expect(none.ratingCI95).toBeNull()
  })

  it("keeps its old fields", () => {
    const r = yearRecap(
      [
        read("a", { pages: 300, rating: 5, read_date: "2025-01-10", honors: [{ award: "Hugo", result: "won" } as never] }),
        read("b", { pages: 500, rating: 3, read_date: "2025-03-02" }),
        read("c", { read_date: "2024-12-31" }),
      ],
      2025
    )
    expect(r.books.map((b) => b.id)).toEqual(["a", "b"])
    expect(r.pages).toBe(800)
    expect(r.pagedBooks).toBe(2)
    expect(r.ratedCount).toBe(2)
    expect(r.topRated?.id).toBe("a")
    expect(r.longest?.id).toBe("b")
    expect(r.awardWinners.map((b) => b.id)).toEqual(["a"])
    expect(r.perMonth[0]).toBe(1)
    expect(r.perMonth[2]).toBe(1)
  })
})

describe("back-compat of the other exports", () => {
  it("weeklyPages returns `weeks` buckets ending today", () => {
    const w = weeklyPages(steadyHistory(3, 70, 7), TODAY, 12)
    expect(w).toHaveLength(12)
    expect(w[11].start).toBe(addDays(TODAY, -6))
    expect(w[11].pages).toBe(70)
  })

  it("queue order and ranking are unchanged", () => {
    const books = [
      book("a", { reading_status: "want" }),
      book("b", { reading_status: "want", queue_rank: 1 }),
      book("c", { reading_status: "want", queue_rank: 0 }),
      book("d", { reading_status: "read" }),
    ]
    expect(toReadQueue(books).map((b) => b.id)).toEqual(["c", "b", "a"])
    const ranked = rankQueue(books, ["a", "c"])
    expect(ranked.find((b) => b.id === "a")?.queue_rank).toBe(0)
    expect(ranked.find((b) => b.id === "c")?.queue_rank).toBe(1)
    expect(recapYears([book("x", { reading_status: "read", read_date: "2024-02-02" }), ...books])).toEqual([2024])
  })

  it("rankQueue leaves no stale or duplicate ranks", () => {
    const books = [
      book("a", { reading_status: "want", queue_rank: 0 }),
      book("b", { reading_status: "want", queue_rank: 1 }),
      book("c", { reading_status: "want" }),
      book("r", { reading_status: "reading", queue_rank: 2 }),
    ]
    const ranked = rankQueue(books, ["b", "a"])
    const rankOf = (id: string) => ranked.find((x) => x.id === id)!.queue_rank
    expect([rankOf("b"), rankOf("a"), rankOf("c")]).toEqual([0, 1, 2])
    expect("queue_rank" in ranked.find((x) => x.id === "r")!).toBe(false)
    expect(books[3].queue_rank).toBe(2) // input not mutated
  })

  it("median averages the two middle values", () => {
    expect(median([4, 1, 3, 2])).toBe(2.5)
    expect(median([5, 1, 3])).toBe(3)
    expect(median([])).toBeNull()
  })

  it("is deterministic", () => {
    const books = steadyHistory(6, 250, 9)
    expect(pacePosterior(books, TODAY)).toEqual(pacePosterior(books, TODAY))
  })
})
