import { describe, expect, it } from "vitest"
import type { Author, BookRecord } from "./types"
import {
  EMPTY_FOLLOWS,
  SLIP_PRIOR_STRENGTH_DEFAULT,
  SLIP_PRIOR_STRENGTH_MAX,
  collectFollowAlerts,
  dataAsOf,
  dateReliability,
  dateTrials,
  fitSlipPrior,
  isFollowed,
  makeAuthorResolver,
  markAlertsSeen,
  nameTokens,
  sameAuthor,
  seriesIndex,
  seriesOf,
  toggleAuthor,
  toggleSeries,
  type FollowState,
} from "./follows"

const book = (p: Partial<BookRecord> & { id: string }): BookRecord => ({
  author: "Adrian Tchaikovsky",
  title: p.id,
  release_date: "2027-03-01",
  ...p,
})

describe("sameAuthor", () => {
  it.each([
    ["A. Tchaikovsky", "Adrian Tchaikovsky", true],
    ["Tchaikovsky, Adrian", "Adrian Tchaikovsky", true],
    ["E.J. Swift", "E. J. Swift", true],
    ["Derek Künsken", "Derek Kunsken", true],
    ["James S. A. Corey", "James S.A. Corey", true],
    ["J. S. A. Corey", "James S. A. Corey", true],
    ["Peter F. Hamilton", "Peter Hamilton", false], // dropped middle initial: not merged
    ["Adrian Tchaikovsky", "Anton Tchaikovsky", false],
    ["A. Tchaikovsky", "B. Tchaikovsky", false],
    ["A. Reynolds", "Alastair Reynolds Jr.", true],
    ["Tchaikovsky", "Adrian Tchaikovsky", false], // surname alone is too weak
    ["A. T.", "Adrian Tchaikovsky", false],
  ])("%s ~ %s → %s", (a, b, want) => {
    expect(sameAuthor(a, b)).toBe(want)
    expect(sameAuthor(b, a)).toBe(want)
  })

  it("matches through aliases and ids", () => {
    const ksr = {
      id: "kim-stanley-robinson",
      name: "Kim Stanley Robinson",
      aliases: ["KSR"],
    }
    expect(sameAuthor("KSR", ksr)).toBe(true)
    expect(sameAuthor({ id: "x", name: "Foo" }, { id: "x", name: "Bar" })).toBe(true)
    const liu = { id: "cixin-liu", name: "Cixin Liu", aliases: ["Liu Cixin"] }
    expect(sameAuthor("Liu Cixin", liu)).toBe(true)
    expect(sameAuthor("Liu Cixin", "Cixin Liu")).toBe(false) // name order only via aliases
  })

  it("refuses an initials merge the roster makes ambiguous", () => {
    const roster = ["Adrian Tchaikovsky", "Anton Tchaikovsky"]
    expect(sameAuthor("A. Tchaikovsky", "Adrian Tchaikovsky", roster)).toBe(false)
    expect(sameAuthor("A. Tchaikovsky", "Adrian Tchaikovsky", ["Adrian Tchaikovsky", "Ian McDonald"])).toBe(true)
    // An exact match is never ambiguous.
    expect(sameAuthor("Adrian Tchaikovsky", "adrian tchaikovsky", roster)).toBe(true)
  })

  it("normalises names", () => {
    expect(nameTokens("Tchaikovsky, Adrian")).toEqual(["adrian", "tchaikovsky"])
    expect(nameTokens("E.J. Swift")).toEqual(["e", "j", "swift"])
  })
})

describe("makeAuthorResolver", () => {
  const authors: Author[] = [
    {
      id: "adrian-tchaikovsky",
      name: "Adrian Tchaikovsky",
      tier: "core",
      affinity: 1,
      tags: [],
    },
    {
      id: "derek-kunsken",
      name: "Derek Künsken",
      tier: "watchlist",
      affinity: 0.5,
      tags: [],
    },
    {
      id: "kim-stanley-robinson",
      name: "Kim Stanley Robinson",
      tier: "core",
      affinity: 1,
      tags: [],
      aliases: ["KSR"],
    },
  ]
  it("keeps explicit ids and resolves aliases, initials and accents", () => {
    const r = makeAuthorResolver([], authors)
    expect(r(book({ id: "x", author: "Someone", author_id: "someone-else" }))).toBe("someone-else")
    expect(r(book({ id: "a", author: "A. Tchaikovsky" }))).toBe("adrian-tchaikovsky")
    expect(r(book({ id: "k", author: "KSR" }))).toBe("kim-stanley-robinson")
    expect(r(book({ id: "d", author: "Derek Kunsken" }))).toBe("derek-kunsken")
    expect(r(book({ id: "n", author: "Nobody Known" }))).toBe("nobody-known")
  })
  it("learns ids from other books when no author list is given", () => {
    const books = [
      book({
        id: "b1",
        author: "Adrian Tchaikovsky",
        author_id: "adrian-tchaikovsky",
      }),
    ]
    expect(makeAuthorResolver(books)(book({ id: "b2", author: "A. Tchaikovsky" }))).toBe("adrian-tchaikovsky")
  })
})

describe("collectFollowAlerts", () => {
  const today = "2026-12-01"
  const base = [
    book({
      id: "grave",
      author_id: "adrian-tchaikovsky",
      release_date: "2027-02-09",
      release_history: [{ date: "2026-11-01", changed_on: "2026-12-08" }],
    }),
    book({
      id: "luna5",
      author: "Ian McDonald",
      series: "Luna",
      series_number: 5,
    }),
  ]

  function followed(): FollowState {
    return toggleAuthor(EMPTY_FOLLOWS, "adrian-tchaikovsky", base, today)
  }

  it("alert keys are stable", () => {
    const f = followed()
    const fresh = book({
      id: "eighth",
      author_id: "adrian-tchaikovsky",
      last_reported: "2026-12-10",
    })
    const alerts = collectFollowAlerts([...base, fresh], f)
    expect(alerts.map((a) => [a.key, a.kind])).toEqual([
      ["announced:eighth", "announced"],
      ["date:grave:2026-11-01>2027-02-09", "slipped"],
    ])
    expect(alerts[1].shiftDays).toBe(100)
  })

  it("marking seen clears, and re-following doesn't re-announce known books", () => {
    let f = followed()
    const fresh = book({ id: "eighth", author_id: "adrian-tchaikovsky" })
    const books = [...base, fresh]
    f = markAlertsSeen(f, collectFollowAlerts(books, f))
    const seen = new Set(f.seen)
    expect(collectFollowAlerts(books, f).every((a) => seen.has(a.key))).toBe(true)
    f = toggleAuthor(toggleAuthor(f, "adrian-tchaikovsky", books, today), "adrian-tchaikovsky", books, today)
    expect(collectFollowAlerts(books, f).some((a) => a.kind === "announced")).toBe(false)
  })

  it("follows a series by name", () => {
    const f = toggleSeries(EMPTY_FOLLOWS, "Luna", base, today)
    const six = book({
      id: "luna6",
      author: "Ian McDonald",
      series: "Luna",
      series_number: 6,
    })
    expect(collectFollowAlerts([...base, six], f).map((a) => [a.key, a.via])).toEqual([["announced:luna6", "Luna"]])
  })

  describe("aliases", () => {
    const authors: Author[] = [
      {
        id: "adrian-tchaikovsky",
        name: "Adrian Tchaikovsky",
        tier: "core",
        affinity: 1,
        tags: [],
        aliases: ["Adrian Czajkowski"],
      },
    ]
    const initials = book({ id: "initials", author: "A. Tchaikovsky" })
    const pen = book({ id: "pen", author: "Adrian Czajkowski" })

    it("a followed author's books under initials or a pen name are announced", () => {
      const f = followed()
      const alerts = collectFollowAlerts([...base, initials, pen], f, authors)
      expect(
        alerts
          .filter((a) => a.kind === "announced")
          .map((a) => [a.key, a.via])
          .sort(),
      ).toEqual([
        ["announced:initials", "A. Tchaikovsky"],
        ["announced:pen", "Adrian Czajkowski"],
      ])
      // Without the author list the pen name is unknown; initials still resolve through the other books.
      expect(collectFollowAlerts([...base, initials, pen], f).map((a) => a.key)).toContain("announced:initials")
      expect(collectFollowAlerts([...base, initials, pen], f).map((a) => a.key)).not.toContain("announced:pen")
    })

    it("following snapshots alias books as known", () => {
      const books = [...base, initials, pen]
      const f = toggleAuthor(EMPTY_FOLLOWS, "adrian-tchaikovsky", books, today, authors)
      expect(f.known.sort()).toEqual(["grave", "initials", "pen"])
      expect(collectFollowAlerts(books, f, authors).filter((a) => a.kind === "announced")).toEqual([])
      expect(isFollowed(pen, f, makeAuthorResolver(books, authors))).toBe(true)
      expect(isFollowed(pen, f)).toBe(false)
    })

    it("an ambiguous initial is not merged", () => {
      const anton = book({ id: "anton", author: "Anton Tchaikovsky" })
      const f = followed()
      const alerts = collectFollowAlerts([...base, anton, initials], f, authors)
      expect(alerts.map((a) => a.key)).not.toContain("announced:initials")
    })
  })

  it("series helpers are re-exported", () => {
    expect(seriesOf(base[1])?.name).toBe("Luna")
    expect(seriesIndex(base).map((s) => s.name)).toEqual(["Luna"])
  })
})

describe("date reliability", () => {
  it("counts held, failed and refined dates", () => {
    // Placeholder (1st of month) fixed within the month: not a failure.
    expect(
      dateTrials(
        book({
          id: "p",
          release_date: "2027-02-09",
          release_history: [{ date: "2027-02-01", changed_on: "2026-12-08" }],
        }),
      ),
    ).toEqual({ n: 0, failed: 0, slips: [] })
    // Year narrowed to a day: refinement.
    expect(
      dateTrials(
        book({
          id: "y",
          release_date: "2027-06-15",
          release_history: [{ date: "2027", changed_on: "2026-12-08" }],
        }),
      ).n,
    ).toBe(0)
    // A real slip, then the new date passed: one failure plus one held date.
    expect(
      dateTrials(
        book({
          id: "s",
          release_date: "2026-05-10",
          release_history: [{ date: "2026-03-10", changed_on: "2026-01-01" }],
        }),
        "2026-12-12",
      ),
    ).toEqual({ n: 2, failed: 1, slips: [61] })
    // Moved up: a failure with no slip days.
    expect(
      dateTrials(
        book({
          id: "u",
          release_date: "2026-02-01",
          release_history: [{ date: "2026-03-10", changed_on: "2026-01-01" }],
        }),
      ),
    ).toEqual({ n: 1, failed: 1, slips: [] })
  })

  it("asOf comes from the data, not the clock", () => {
    expect(
      dataAsOf([
        book({ id: "a", last_reported: "2026-12-10" }),
        book({
          id: "b",
          release_history: [{ date: "2027", changed_on: "2026-12-11" }],
        }),
      ]),
    ).toBe("2026-12-11")
  })

  it("prior: default strength with too few authors, moments fit otherwise", () => {
    expect(fitSlipPrior([{ n: 4, failed: 1, slips: [] }])).toMatchObject({
      strength: SLIP_PRIOR_STRENGTH_DEFAULT,
      fit: "default",
      mean: 2 / 6,
    })
    // Identical rates → no overdispersion → maximal pooling.
    const same = fitSlipPrior([0, 1, 2].map(() => ({ n: 10, failed: 3, slips: [] })))
    expect(same).toMatchObject({
      fit: "moments",
      strength: SLIP_PRIOR_STRENGTH_MAX,
    })
    // Very different authors → weak pooling.
    const spread = fitSlipPrior([
      { n: 20, failed: 0, slips: [] },
      { n: 20, failed: 20, slips: [] },
      { n: 20, failed: 0, slips: [] },
      { n: 20, failed: 20, slips: [] },
    ])
    expect(spread.strength).toBeLessThan(2)
  })

  // A history of releases for three authors, all resolved by asOf.
  function released(author: string, i: number, slipDays?: number): BookRecord {
    const date = `2025-0${(i % 9) + 1}-10`
    if (slipDays === undefined) return book({ id: `${author}-${i}`, author, release_date: date })
    const d = new Date(Date.parse(`${date}T00:00:00Z`) + slipDays * 86_400_000).toISOString().slice(0, 10)
    return book({
      id: `${author}-${i}`,
      author,
      release_date: d,
      release_history: [{ date, changed_on: "2025-01-01" }],
    })
  }
  const history = [
    ...[0, 1, 2, 3, 4, 5].map((i) => released("Slippy Author", i, i < 4 ? 90 : undefined)),
    ...[0, 1, 2, 3, 4, 5].map((i) => released("Steady Author", i)),
    ...[0, 1, 2, 3].map((i) => released("Middling Author", i, i < 1 ? 30 : undefined)),
  ]

  it("slip-prone authors get a lower P(hold) and a longer mean slip", () => {
    const asOf = "2026-12-12"
    const slippy = dateReliability(
      book({
        id: "s-new",
        author: "Slippy Author",
        release_date: "2027-05-01",
      }),
      history,
      { asOf },
    )
    const steady = dateReliability(
      book({
        id: "t-new",
        author: "Steady Author",
        release_date: "2027-05-01",
      }),
      history,
      { asOf },
    )
    const newbie = dateReliability(book({ id: "n-new", author: "New Author", release_date: "2027-05-01" }), history, {
      asOf,
    })
    expect(slippy.pHold).toBeLessThan(newbie.pHold)
    expect(newbie.pHold).toBeLessThan(steady.pHold)
    // A new author sits at the pooled rate.
    expect(newbie.pHold).toBeCloseTo(1 - newbie.prior.mean, 10)
    expect(slippy.meanSlipDays!).toBeGreaterThan(newbie.meanSlipDays!)
    expect(newbie.meanSlipDays).toBeCloseTo(newbie.prior.meanSlipDays!, 10)
    expect(slippy).toMatchObject({
      n: 10,
      failed: 4,
      resolved: false,
      precision: "day",
    })
    // Posterior is Beta(κμ + k, κ(1−μ) + n − k).
    const { strength: k, mean: m } = slippy.prior
    expect(slippy.alpha).toBeCloseTo(k * m + 4, 10)
    expect(slippy.beta).toBeCloseTo(k * (1 - m) + 6, 10)
  })

  it("is deterministic and independent of the clock; past dates are resolved", () => {
    const b = history[0]
    const data = [...history, book({ id: "scan", author: "Other", last_reported: "2026-12-10" })]
    const r = dateReliability(b, data)
    expect(r).toEqual(dateReliability(b, data))
    expect(r.resolved).toBe(true)
    expect(r.pHold).toBe(1)
  })
})
