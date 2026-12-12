import { describe, expect, it } from "vitest"
import type { BookRecord } from "./types"
import {
  SERIES_MIN_CONFIDENCE,
  detectSeries,
  gaps,
  isReleased,
  nextUnread,
  parseSeriesNumber,
  seriesContinuation,
  seriesIndex,
  seriesOf,
  seriesStatus,
} from "./series"
import { finishedSeries, seriesKeyOf } from "./model/features"

let n = 0
function book(p: Partial<BookRecord>): BookRecord {
  n++
  return {
    id: p.id ?? `b${n}`,
    author: "Adrian Tchaikovsky",
    title: p.title ?? `Title ${n}`,
    release_date: "2020-01-01",
    ...p,
  }
}

describe("detectSeries: positives", () => {
  const cases: [string, string, number | undefined, string?][] = [
    // blurb, expected name, expected number, title
    ["Book 5 in the Tyrant Philosophers series.", "Tyrant Philosophers", 5],
    ["Book 5 and finale of the acclaimed Tyrant Philosophers quintet, updated from Feb 1.", "Tyrant Philosophers", 5],
    ["Book 5 in Ian McDonald's hard-science corporate-feudal Luna universe, blending politics.", "Luna", 5],
    [
      "Book 10 in Adrian Tchaikovsky's Terrible Worlds speculative novella line, published by Solaris.",
      "Terrible Worlds",
      10,
    ],
    ["Volume 4 of the Quantum Evolution series, tackling time travel.", "Quantum Evolution", 4],
    ["Book 2 of the Bomb Light series following Polostan.", "Bomb Light", 2],
    ["Opening volume of the Doomsong Saga, a Mediterranean-inspired epic.", "Doomsong Saga", 1],
    ["The third book in the Expanse series sees Holden pushed to the edge.", "Expanse", 3],
    ["In the twelfth novel of the Culture series, a Mind goes rogue.", "Culture", 12],
    ["Book Two of the Sun Eater picks up after the battle of Aptucca.", "Sun Eater", 2],
    ["Book III of the Imperial Radch trilogy.", "Imperial Radch", 3],
    ["Book 2.5 in the Murderbot Diaries series.", "Murderbot Diaries", 2.5],
    ["A gripping thriller.", "Children of Time", 3, "Children of Memory (Children of Time #3)"],
    ["A gripping thriller.", "The Expanse", 1, "Leviathan Wakes (The Expanse, Book 1)"],
    ["A Culture Novel. The Minds are at war again.", "Culture", undefined],
    ["Kicks off a new Wayfarers trilogy set among the stars.", "Wayfarers", 1],
    ["The final book in the Sunflower Cycle sees the Eriophora arrive.", "Sunflower Cycle", undefined],
  ]
  it.each(cases)("%s", (blurb, name, number, title) => {
    const s = seriesOf(book({ synopsis: blurb, title }))
    expect(s?.name).toBe(name)
    expect(s?.number).toBe(number)
    expect(s!.confidence).toBeGreaterThanOrEqual(SERIES_MIN_CONFIDENCE)
  })
})

describe("detectSeries: negatives", () => {
  const cases: string[] = [
    "The first contact with an alien species goes badly wrong.",
    "Hugo-winning author Robert Charles Wilson's first novel in a decade: a leap forward.",
    "His third novel in English, after two in Spanish.",
    "A Hugo Award-winning Novel of first contact.",
    "A New York Times bestselling Novel.",
    "A standalone science fiction novel from Becky Chambers released in October 2026.",
    "Part One of Three: the voyage begins.",
    "A #1 New York Times bestseller returns with a standalone thriller.",
    "Short fiction collection gathering eleven hard-SF works, anchored by the novelette Game Theory.",
    "Direct sequel to The Freeze-Frame Revolution, returning to the Eriophora.",
  ]
  it.each(cases)("%s", (blurb) => {
    expect(seriesOf(book({ synopsis: blurb }))).toBeNull()
  })

  it("an unresolved 'sequel to X' is reported but below the cut-off", () => {
    const s = detectSeries(
      book({
        synopsis: "Direct sequel to The Freeze-Frame Revolution, returning to the Eriophora.",
      }),
    )
    expect(s?.sequelTo).toBe("The Freeze-Frame Revolution")
    expect(s!.confidence).toBeLessThan(SERIES_MIN_CONFIDENCE)
  })
})

describe("detectSeries: explicit fields win", () => {
  it("never overrides an explicit name or number", () => {
    const s = detectSeries(
      book({
        series: "Luna",
        series_number: 4,
        synopsis: "Book 5 in the Moon series.",
      }),
    )
    expect(s).toMatchObject({
      name: "Luna",
      number: 4,
      source: "explicit",
      confidence: 1,
    })
  })
  it("fills a missing number only from a cue naming the same series", () => {
    expect(
      detectSeries(
        book({
          series: "The Expanse",
          synopsis: "Book 3 of the Expanse series.",
        }),
      )?.number,
    ).toBe(3)
    expect(detectSeries(book({ series: "Luna", synopsis: "Book 3 of the Expanse series." }))?.number).toBeUndefined()
  })
  it("keeps an explicit number when only the name is detected", () => {
    expect(detectSeries(book({ series_number: 7, synopsis: "Book 3 of the Expanse series." }))).toMatchObject({
      name: "Expanse",
      number: 7,
    })
  })
  it("marks a finale and a planned size", () => {
    const s = detectSeries(
      book({
        series: "Tyrant Philosophers",
        series_number: 5,
        synopsis: "Book 5 and finale of the acclaimed Tyrant Philosophers quintet.",
      }),
    )
    expect(s).toMatchObject({ final: true, size: 5 })
  })
  it("the second novella is not number 2 of the main line", () => {
    const s = detectSeries(
      book({
        synopsis: "The second novella in The Captive's War space opera saga following The Faith of Beasts.",
      }),
    )
    expect(s).toMatchObject({ name: "The Captive's War", number: undefined })
  })
})

describe("sequel resolution", () => {
  it("a sequel to a known book continues its series", () => {
    const first = book({
      title: "Polostan",
      series: "Bomb Light",
      series_number: 1,
    })
    const second = book({
      title: "Fission",
      synopsis: "The sequel to Polostan, set in 1950s Los Alamos.",
    })
    expect(seriesOf(second, [first, second])).toMatchObject({
      name: "Bomb Light",
      number: 2,
      cue: "sequel",
    })
    expect(seriesIndex([first, second])[0].books.map((b) => b.title)).toEqual(["Polostan", "Fission"])
  })
})

describe("numbers", () => {
  it.each([
    ["3", 3],
    ["2.5", 2.5],
    ["three", 3],
    ["Twelve", 12],
    ["IV", 4],
    ["XII", 12],
  ])("%s → %d", (t, v) => expect(parseSeriesNumber(t)).toBe(v))
  it("partial dates count as released only after their period", () => {
    expect(isReleased("2027", "2027-06-01")).toBe(false)
    expect(isReleased("2026-11", "2026-12-12")).toBe(true)
    expect(isReleased("2026-12-12", "2026-12-12")).toBe(true)
    expect(isReleased(undefined, "2026-12-12")).toBeUndefined()
  })
})

function radch(
  statuses: Record<number, BookRecord["reading_status"]>,
  extra: Partial<BookRecord>[] = [],
): BookRecord[] {
  const base = [1, 2, 3].map((i) =>
    book({
      id: `r${i}`,
      series: "Imperial Radch",
      series_number: i,
      release_date: `201${i + 2}-10-01`,
      reading_status: statuses[i],
    }),
  )
  return [...base, ...extra.map((e) => book({ series: "Imperial Radch", ...e }))]
}

describe("nextUnread", () => {
  it("is the first unread main entry in order, with its release state", () => {
    const books = radch({ 1: "read" })
    expect(nextUnread("Imperial Radch", books, "2026-12-12")).toMatchObject({
      book: { id: "r2" },
      number: 2,
      released: true,
    })
  })
  it("skips abandoned books and leaves x.5 novellas for last", () => {
    const books = radch({ 1: "read", 2: "dnf", 3: "read" }, [
      { id: "r35", series_number: 3.5, release_date: "2030-01-01" },
    ])
    expect(nextUnread("Imperial Radch", books, "2026-12-12")).toMatchObject({
      book: { id: "r35" },
      released: false,
    })
    const withNovella = radch({ 1: "read" }, [{ id: "r15", series_number: 1.5 }])
    expect(nextUnread("Imperial Radch", withNovella, "2026-12-12")?.book.id).toBe("r2")
  })
  it("is null when everything is done", () => {
    expect(nextUnread("Imperial Radch", radch({ 1: "read", 2: "read", 3: "read" }), "2026-12-12")).toBeNull()
  })
})

describe("gaps", () => {
  it("read 1 and 3 but not 2", () => {
    expect(gaps("Imperial Radch", radch({ 1: "read", 3: "read" }))).toEqual([
      {
        number: 2,
        status: "announced",
        book: expect.objectContaining({ id: "r2" }),
      },
    ])
  })
  it("a missing number with no book in the data is unknown", () => {
    const books = radch({ 1: "read", 3: "read" }, [{ id: "r5", series_number: 5, reading_status: "read" }])
    expect(gaps("Imperial Radch", books).map((g) => [g.number, g.status])).toEqual([
      [2, "announced"],
      [4, "unknown"],
    ])
  })
  it("abandoned books and novellas are not gaps", () => {
    const books = radch({ 1: "read", 2: "dnf", 3: "read" }, [{ series_number: 2.5 }])
    expect(gaps("Imperial Radch", books)).toEqual([])
  })
})

describe("seriesStatus", () => {
  const today = "2026-12-12"
  it("ongoing when everything known is out and nothing is announced", () => {
    expect(seriesStatus("Imperial Radch", radch({}), today)).toMatchObject({
      state: "ongoing",
      latestNumber: 3,
    })
  })
  it("next announced with its date", () => {
    const books = radch({}, [{ id: "r4", series_number: 4, release_date: "2027-03-02" }])
    expect(seriesStatus("Imperial Radch", books, today)).toMatchObject({
      state: "next-announced",
      next: { book: { id: "r4" }, number: 4, date: "2027-03-02", final: false },
    })
  })
  it("complete once a trilogy's third book is out", () => {
    const books = radch({}).map((b, i) => (i === 0 ? { ...b, synopsis: "Book 1 of the Imperial Radch trilogy." } : b))
    expect(seriesStatus("Imperial Radch", books, today)).toMatchObject({
      state: "complete",
      size: 3,
    })
  })
  it("an announced finale is next, not complete", () => {
    const books = [
      book({
        id: "t4",
        series: "Tyrant Philosophers",
        series_number: 4,
        release_date: "2025-03-01",
      }),
      book({
        id: "t5",
        series: "Tyrant Philosophers",
        series_number: 5,
        release_date: "2027-02-09",
        synopsis: "Book 5 and finale of the acclaimed Tyrant Philosophers quintet.",
      }),
    ]
    expect(seriesStatus("Tyrant Philosophers", books, today)).toMatchObject({
      state: "next-announced",
      size: 5,
      next: { book: { id: "t5" }, final: true },
    })
    expect(seriesStatus("Tyrant Philosophers", books, "2027-03-01").state).toBe("complete")
  })
})

describe("seriesContinuation matches the model feature", () => {
  const books = [
    book({
      id: "c1",
      series: "The Expanse",
      series_number: 1,
      reading_status: "read",
    }),
    book({ id: "c2", series: "The Expanse", series_number: 2 }),
    book({ id: "c3", series: "Luna", series_number: 1 }),
    book({ id: "c4", synopsis: "Book 4 of the Expanse series." }),
    book({
      id: "c5",
      series: "The Expanse",
      series_number: 5,
      reading_status: "read",
    }),
  ]
  it.each(books.map((b) => [b.id, b] as const))("%s", (_, b) => {
    const read = finishedSeries(books)
    const sk = seriesKeyOf(b)
    const model = sk && [...(read.get(sk) ?? [])].some((id) => id !== b.id) ? 1 : 0
    const c = seriesContinuation(b, books)
    expect(c.value).toBe(model)
    expect(c.key).toBe(sk)
  })
  it("reports detection-only series separately", () => {
    expect(seriesContinuation(books[3], books)).toMatchObject({
      key: null,
      value: 0,
      detectedKey: "expanse",
    })
    expect(seriesContinuation(books[1], books).finished).toEqual(["c1", "c5"])
  })
})
