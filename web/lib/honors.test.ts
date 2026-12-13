import { describe, expect, it } from "vitest"
import fs from "node:fs"
import path from "node:path"
import {
  AWARD_CATALOG,
  AWARD_CATALOG_ENTRIES,
  awardInfo,
  awardSeason,
  collectHonorAlerts,
  groupHonorAlertsByBook,
  honorAlertAliases,
  honorAlertKey,
  honorKey,
  honorScore,
  seenAlertKeys,
  unseenHonorAlerts,
} from "./honors"
import { buildFeatureSpace, featureVector, wordMatch } from "./model/features"
import type { BookHonor, BookRecord, TasteData } from "./types"

const DATA = path.join(__dirname, "../../data/fixtures/snapshot")
const readJson = (f: string) => JSON.parse(fs.readFileSync(path.join(DATA, f), "utf-8"))

/* Same map in scripts/tests/test_award_catalog.py: guards both languages
 * against a boost rename that would silently orphan taste.award_boosts. */
const EXPECTED_BOOSTS: Record<string, string> = {
  hugo: "Hugo",
  nebula: "Nebula",
  clarke: "Arthur C. Clarke",
  bsfa: "BSFA",
  locus: "Locus",
  pkd: "Philip K. Dick",
  campbell: "Campbell Memorial",
  "world-fantasy": "World Fantasy",
  "british-fantasy": "British Fantasy",
  kitschies: "Kitschies",
  "le-guin": "Le Guin",
  otherwise: "Otherwise",
  "international-booker": "Booker",
  booker: "Booker",
  "womens-prize": "Women's Prize",
  "national-book": "National Book Award",
  pulitzer: "Pulitzer",
}

/* Same expectations in scripts/tests/test_award_catalog.py (award_season). */
const SEASON_GOLDEN: [string, number, [string, [string, string][]][]][] = [
  [
    "2026-12-12",
    8,
    [
      ["bsfa", [["longlist", "2027-01"]]],
      ["pkd", [["shortlist", "2027-01"]]],
      ["kitschies", [["shortlist", "2027-01"], ["winner", "2027-02"]]],
      ["international-booker", [["longlist", "2027-02"]]],
    ],
  ],
  [
    "2027-03-20",
    4,
    [
      ["nebula", [["shortlist", "2027-03"]]],
      ["bsfa", [["shortlist", "2027-03"], ["winner", "2027-04"]]],
      ["international-booker", [["longlist", "2027-03"], ["shortlist", "2027-04"]]],
      ["womens-prize", [["longlist", "2027-03"], ["shortlist", "2027-04"]]],
      ["hugo", [["shortlist", "2027-04"]]],
      ["locus", [["shortlist", "2027-04"]]],
      ["pkd", [["winner", "2027-04"]]],
    ],
  ],
]

const baseTaste = readJson("taste.json")

function book(id: string, honors: BookHonor[], extra: Partial<BookRecord> = {}): BookRecord {
  return { id, author: "A. Writer", title: id, release_date: "2027-01-01", honors, ...extra } as BookRecord
}

describe("award catalog (data/award_catalog.json)", () => {
  it("is loaded from the shared JSON with the expected keys and boosts", () => {
    const json = readJson("award_catalog.json").awards as { key: string; boost: string }[]
    expect(AWARD_CATALOG.map((a) => a.key)).toEqual(json.map((a) => a.key))
    expect(Object.fromEntries(AWARD_CATALOG.map((a) => [a.key, a.boost]))).toEqual(EXPECTED_BOOSTS)
  })

  it("every boost names an entry in taste.award_boosts", () => {
    const boosts = Object.keys(baseTaste.award_boosts ?? {})
    for (const a of AWARD_CATALOG) expect(boosts).toContain(a.boost)
  })

  it("every entry has a sane approximate calendar", () => {
    for (const a of AWARD_CATALOG_ENTRIES) {
      expect(a.calendar.approximate).toBe(true)
      const months = [...a.calendar.longlist_months, ...a.calendar.shortlist_months, a.calendar.winner_month ?? 1]
      for (const m of months) expect(m >= 1 && m <= 12).toBe(true)
      expect(a.patterns.length).toBeGreaterThan(0)
    }
  })

  it("awardInfo keeps its fallback for unknown keys", () => {
    expect(awardInfo("hugo").label).toBe("Hugo Award")
    expect(awardInfo("mystery")).toEqual({ key: "mystery", label: "mystery", short: "mystery", boost: "mystery" })
  })
})

describe("awardSeason", () => {
  it.each(SEASON_GOLDEN)("matches the shared golden for %s + %i weeks", (today, weeks, expected) => {
    const got = awardSeason(today, weeks).map((e) => [e.key, e.events.map((v) => [v.kind, v.month])])
    expect(got).toEqual(expected)
  })

  it("counts the current month and wraps across the year end", () => {
    const keys = awardSeason("2027-11-30", 0).map((e) => e.key)
    expect(keys).toEqual(["booker", "national-book"])
    const wrap = awardSeason("2027-12-31", 1)
    expect(wrap.map((e) => e.key)).toEqual(["bsfa", "pkd", "kitschies"])
    expect(wrap[0].events[0].month).toBe("2028-01")
  })

  it("is pure: same input, same output, no dependence on the clock", () => {
    expect(awardSeason("2026-12-12T23:59:00Z", 8)).toEqual(awardSeason("2026-12-12", 8))
    expect(awardSeason("2026-06-01", -3)).toEqual(awardSeason("2026-06-01", 0))
  })
})

describe("legacy honorScore and alerts keep their behaviour", () => {
  const taste = { award_boosts: { Hugo: 12, Booker: 6 } } as unknown as TasteData

  it("win 1.5×, finalist 1×, longlist 0.5×, unknown award 5", () => {
    expect(honorScore([{ award: "hugo", result: "won" }], taste)).toBe(18)
    expect(honorScore([{ award: "hugo", result: "nominated", stage: "finalist" }], taste)).toBe(12)
    expect(honorScore([{ award: "international-booker", result: "nominated", stage: "longlist" }], taste)).toBe(3)
    expect(honorScore([{ award: "mystery", result: "won" }], taste)).toBe(7.5)
    expect(honorScore(undefined, taste)).toBe(0)
  })

  it("honorKey changes with the result, so nominee → winner alerts again", () => {
    const nom: BookHonor = { award: "hugo", category: "Best Novel", year: 2027, result: "nominated", stage: "finalist" }
    expect(honorKey("b1", nom)).toBe("b1|hugo|Best Novel|2027|nominated")
    expect(honorKey("b1", { ...nom, result: "won" })).toBe("b1|hugo|Best Novel|2027|won")
  })

  it("collectHonorAlerts sorts newest first, wins first on ties", () => {
    const alerts = collectHonorAlerts([
      book("a", [{ award: "hugo", result: "nominated", detected: "2027-04-01" }]),
      book("b", [
        { award: "nebula", result: "won", detected: "2027-04-01" },
        { award: "clarke", result: "nominated", announced: "2027-05-02" },
      ]),
    ])
    expect(alerts.map((a) => a.key)).toEqual(["b|clarke|||nominated", "b|nebula|||won", "a|hugo|||nominated"])
  })
})

describe("honors as preference-model features", () => {
  it("honor:won / honor:nominated use the catalog boost / 12; pedigree is whole-word", () => {
    const taste = { tag_weights: {}, award_boosts: { Hugo: 12, Booker: 6, Locus: 8 } } as unknown as TasteData
    const b = book("x", [
      { award: "international-booker", result: "won" },
      { award: "hugo", result: "nominated", stage: "longlist" },
    ], { awards: ["Locusts Prize", "Locus Award 2019"] } as Partial<BookRecord>)
    const space = buildFeatureSpace(taste, [b])
    const x = featureVector(b, space, [], taste, (k) => awardInfo(k).boost, new Map())
    expect(x[space.index["honor:won"]]).toBeCloseTo(6 / 12)
    expect(x[space.index["honor:nominated"]]).toBeCloseTo(0.5)
    expect(x[space.index["pedigree"]]).toBeCloseTo(8 / 12)
    expect(wordMatch("Locusts Prize", "Locus")).toBe(false)
  })
})

/* Same table as ALERT_KEY_GOLDEN in scripts/tests/test_honor_alerts.py (TS/Python parity). */
const ALERT_KEY_GOLDEN: [BookHonor, string, string[]][] = [
  [
    { award: "hugo", category: "Best Novel", year: 2027, result: "nominated", stage: "finalist" },
    "b1|hugo|Best Novel|2027|nominated",
    ["b1|hugo|Best Novel|2027|nominated", "b1|hugo|Best Novel||nominated"],
  ],
  [
    { award: "booker", year: 2027, result: "nominated", stage: "longlist" },
    "b1|booker||2027|nominated|longlist",
    [
      "b1|booker||2027|nominated|longlist",
      "b1|booker||2027|nominated",
      "b1|booker|||nominated|longlist",
      "b1|booker|||nominated",
    ],
  ],
  [{ award: "hugo", result: "won" }, "b1|hugo|||won", ["b1|hugo|||won"]],
]

describe("honor alerts (H9)", () => {
  it("alert keys and aliases match the Python golden table", () => {
    for (const [h, key, aliases] of ALERT_KEY_GOLDEN) {
      expect(honorAlertKey("b1", h)).toBe(key)
      expect(honorAlertAliases("b1", h)).toEqual(aliases)
    }
  })

  it("longlist → shortlist is a new unread alert; seen longlist stays seen", () => {
    const longlist: BookHonor = { award: "booker", year: 2027, result: "nominated", stage: "longlist" }
    const seen = new Set(collectHonorAlerts([book("b1", [longlist])]).map((a) => a.key))
    const upgraded = collectHonorAlerts([book("b1", [{ ...longlist, stage: "shortlist" }])])
    expect(unseenHonorAlerts(upgraded, seen).map((a) => a.key)).toEqual(["b1|booker||2027|nominated"])
    expect(unseenHonorAlerts(collectHonorAlerts([book("b1", [longlist])]), seen)).toEqual([])
  })

  it("legacy and year-less seen keys still count as seen", () => {
    const longlist: BookHonor = { award: "booker", year: 2027, result: "nominated", stage: "longlist" }
    const legacy = new Set(["b1|booker||2027|nominated"]) // pre-H9 key of that longlist
    const alerts = collectHonorAlerts([book("b1", [longlist])])
    expect(unseenHonorAlerts(alerts, legacy)).toEqual([])
    expect(seenAlertKeys(alerts, legacy).has(alerts[0].key)).toBe(true)

    const dated: BookHonor = { award: "locus", year: 2027, result: "nominated", stage: "finalist" }
    const yearlessSeen = new Set(["b1|locus|||nominated"]) // seen before the year was filled in
    expect(unseenHonorAlerts(collectHonorAlerts([book("b1", [dated])]), yearlessSeen)).toEqual([])
  })

  it("skips muted and dismissed books, like the Python ledger", () => {
    const h: BookHonor = { award: "hugo", result: "won" }
    const alerts = collectHonorAlerts([
      book("muted", [h], { tier: "muted" } as Partial<BookRecord>),
      book("dismissed", [h], { user_signal: "dismissed" } as Partial<BookRecord>),
      book("kept", [h]),
    ])
    expect(alerts.map((a) => a.book.id)).toEqual(["kept"])
  })

  it("deduplicates identical honors, suppresses superseded nominations, and groups per book", () => {
    const b1 = book("wolves", [
      { award: "clarke", year: 2026, result: "nominated", stage: "shortlist", detected: "2026-06-01" },
      { award: "clarke", year: 2026, result: "won", detected: "2026-12-08" },
      { award: "clarke", year: 2026, result: "won", detected: "2026-12-08" },
      { award: "bsfa", category: "Best Novel", year: 2026, result: "won", detected: "2026-12-08" },
      { award: "booker", year: 2026, result: "nominated", stage: "longlist", detected: "2026-07-01" },
      { award: "booker", year: 2026, result: "nominated", stage: "shortlist", detected: "2026-09-01" },
    ])
    const alerts = collectHonorAlerts([b1, b1])
    expect(alerts.map((a) => `${a.honor.award}:${a.honor.result}:${a.honor.stage ?? ""}`).sort()).toEqual([
      "booker:nominated:shortlist",
      "bsfa:won:",
      "clarke:won:",
    ])

    const groups = groupHonorAlertsByBook(alerts)
    expect(groups).toHaveLength(1)
    expect(groups[0].book.id).toBe("wolves")
    expect(groups[0].hasWin).toBe(true)
    expect(groups[0].alerts).toHaveLength(3)
    expect(groups[0].keys).toHaveLength(3)
    expect(groups[0].alerts[0].honor.result).toBe("won")
  })
})
