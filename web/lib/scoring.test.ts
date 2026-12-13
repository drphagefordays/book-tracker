import { describe, expect, it } from "vitest"
import fs from "node:fs"
import path from "node:path"
import type { AuthorsData, BookRecord, BooksData, TasteData } from "./types"
import { awardInfo } from "./honors"
import { LIKE_THRESHOLD, buildModel, normCdf, predict } from "./model"
import {
  DEFAULT_EMAIL_THRESHOLD,
  breakdownFromContributions,
  computeDiscoveryFocus,
  describePrediction,
  formatPrediction,
  hasFreshHonor,
  legacyScoreBook,
  scoreBooks,
  thresholdStars,
} from "./scoring"
import { recordDismiss, recordRating } from "./signals"

const TODAY = "2026-12-12"
const read = <T,>(f: string): T =>
  JSON.parse(fs.readFileSync(path.join(__dirname, "../../data/fixtures/snapshot", f), "utf-8")) as T
const books = read<BooksData>("books.json").books
const authors = read<AuthorsData>("authors.json").authors
const taste = read<TasteData>("taste.json")
const byId = <T extends { id: string }>(rows: T[], id: string): T => rows.find((r) => r.id === id)!

describe("scoreBooks (model)", () => {
  const rows = scoreBooks(books, authors, taste, TODAY)

  it("match_score is round(100·pLike) and the breakdown sums to it", () => {
    const m = buildModel({ books, authors, taste, awardBoostOf: (k) => awardInfo(k).boost, today: TODAY })
    for (const r of rows) {
      const p = predict(m.post, m.vectors.get(r.id)!)
      expect(r.match_score).toBe(Math.round(100 * p.pLike))
      const sum = Object.values(r.breakdown).reduce((s, v) => s + v, 0)
      expect(sum).toBe(r.match_score)
      expect(r.breakdown.feedbackBonus).toBe(0)
      expect(r.breakdown.launchBonus).toBe(0)
      expect(r.prediction.sd).toBeGreaterThan(0.7)
    }
  })

  it("reuses a supplied model", () => {
    const m = buildModel({ books, authors, taste, awardBoostOf: (k) => awardInfo(k).boost, today: TODAY })
    expect(scoreBooks(books, authors, taste, TODAY, m)).toEqual(rows)
  })

  it("does not depend on input order", () => {
    const rev = scoreBooks([...books].reverse(), authors, taste, TODAY)
    for (const r of rows) expect(byId(rev, r.id).match_score).toBe(r.match_score)
  })

  it("B1: matched_tags are in defining order (own tags first), not alphabetical", () => {
    const b = byId(rows, "adrian-tchaikovsky-the-grave-of-perfection")
    expect(b.matched_tags.slice(0, 2)).toEqual(["political-imperial-sf", "speculative-history"])
    const legacy = legacyScoreBook(byId(books, b.id), authors, taste, TODAY)
    expect(legacy.matched_tags).toEqual([...legacy.matched_tags].sort())
    expect(legacy.matched_tags[0]).not.toBe("political-imperial-sf")
  })

  it("B9: a dismissed book loses no flat 30 points", () => {
    const id = "derek-kunsken-the-quantum-dawn"
    const s = recordDismiss(
      { booksData: { schema_version: 1, updated_at: "", books }, authorsData: { schema_version: 1, updated_at: "", authors }, tasteData: taste },
      { bookId: id },
      TODAY
    ).state
    const after = scoreBooks(s.booksData.books, authors, s.tasteData, TODAY)
    const before = byId(rows, id).match_score
    const now = byId(after, id)
    // Only the likelihood moves it, never a flat −30 on top. One dismissal is one
    // observation on this very book, so it typically moves 6–19 points.
    expect(now.match_score).toBeLessThan(before)
    expect(before - now.match_score).toBeLessThan(30)
    expect(now.breakdown.feedbackBonus).toBe(0)
    expect(now.triggers_email).toBe(false)
    // The legacy score did subtract 30 on top.
    const dismissed = byId(s.booksData.books, id)
    const legacyDrop =
      legacyScoreBook(byId(books, id), authors, taste, TODAY).match_score -
      legacyScoreBook(dismissed, authors, taste, TODAY).match_score
    expect(legacyDrop).toBe(30)
  })

  it("a 5★ rating raises a sibling's match_score", () => {
    const s = recordRating(
      { booksData: { schema_version: 1, updated_at: "", books }, authorsData: { schema_version: 1, updated_at: "", authors }, tasteData: taste },
      { bookId: "alastair-reynolds-merlins-way", rating: 5 },
      TODAY
    ).state
    const after = scoreBooks(s.booksData.books, authors, s.tasteData, TODAY)
    const sib = "stephen-baxter-galaxy-engines"
    expect(byId(after, sib).prediction.pLike).toBeGreaterThan(byId(rows, sib).prediction.pLike)
  })

  it("triggers_email: core, threshold, or an honor detected within 7 days", () => {
    for (const r of rows.filter((x) => x.tier === "core")) expect(r.triggers_email).toBe(true)
    // EJ Swift: discovered, below threshold, Clarke win detected 2026-12-08.
    const swift = byId(rows, "ej-swift-when-there-are-wolves-again")
    expect(swift.tier).toBe("discovered")
    expect(swift.match_score).toBeLessThan(taste.email_threshold)
    expect(swift.triggers_email).toBe(true)
    const stale = scoreBooks(books, authors, taste, "2026-12-30")
    expect(byId(stale, swift.id).triggers_email).toBe(false)
    // Muted authors never email.
    const muted = authors.map((a) => (a.id === "alastair-reynolds" ? { ...a, tier: "muted" as const } : a))
    expect(byId(scoreBooks(books, muted, taste, TODAY), "alastair-reynolds-merlins-way").triggers_email).toBe(false)
  })

  it("hasFreshHonor uses detected, falling back to announced, within 0–7 days", () => {
    const b = (d: string): BookRecord => ({
      id: "x", author: "x", title: "x", release_date: "",
      honors: [{ award: "hugo", result: "nominated", detected: d }],
    })
    expect(hasFreshHonor(b("2026-12-12"), TODAY)).toBe(true)
    expect(hasFreshHonor(b("2026-12-05"), TODAY)).toBe(true)
    expect(hasFreshHonor(b("2026-12-04"), TODAY)).toBe(false)
    expect(hasFreshHonor(b("2026-12-13"), TODAY)).toBe(false)
  })

  it("email threshold recommendation holds on the shipped prior", () => {
    // Pins the numbers quoted at DEFAULT_EMAIL_THRESHOLD.
    const nonCore = rows.filter((r) => r.tier !== "core").map((r) => r.match_score)
    expect(Math.max(...nonCore)).toBeLessThan(85)
    const fire = rows.filter((r) => r.tier !== "core" && r.match_score >= DEFAULT_EMAIL_THRESHOLD).map((r) => r.id)
    // J14: correlated tag prior widens sd for multi-tag books, so Gremlin
    // (4 positively correlated tags) moved from 73 to 72.
    expect(fire.sort()).toEqual(["derek-kunsken-the-quantum-dawn", "peter-watts-fold-catastrophes"])
    for (const r of rows) expect(r.match_score).toBeGreaterThanOrEqual(53)
  })
})

describe("breakdownFromContributions", () => {
  it("credits groups in order and sums exactly to match_score", () => {
    const bd = breakdownFromContributions({ bias: 0, tier: 0.5, tag: -0.3, honor: 0.2, imprint: 0.05, series: 0.3 }, 3.8, 0.9, 70)
    expect(bd.tierBase).toBeGreaterThan(50)
    expect(bd.tagScore).toBeLessThan(0)
    expect(bd.awardScore).toBeGreaterThan(0)
    expect(Object.values(bd).reduce((s, v) => s + v, 0)).toBe(70)
  })
})

describe("computeDiscoveryFocus", () => {
  it("without a model follows the slider prior", () => {
    expect(computeDiscoveryFocus(taste)).toEqual(["hard-sf", "space-opera", "first-contact"])
  })
  it("with a model follows posterior tag means", () => {
    // Pan two cozy books and love a hard-sf one: cozy can't be in the focus, hard-sf leads.
    const bs = books.map((b) =>
      b.id === "becky-chambers-as-you-wake-break-the-shell" || b.id === "john-scalzi-monsters-of-ohio"
        ? { ...b, rating: 1 }
        : b.id === "alastair-reynolds-merlins-way"
          ? { ...b, rating: 5 }
          : b
    )
    const m = buildModel({ books: bs, authors, taste, awardBoostOf: (k) => awardInfo(k).boost, today: TODAY })
    const focus = computeDiscoveryFocus(taste, m)
    expect(focus[0]).toBe("hard-sf")
    expect(focus).not.toContain("cozy-humanist-sf")
    expect(focus).toHaveLength(3)
  })
})

describe("formatPrediction (G1: stars ± sd instead of the 0–100 score)", () => {
  const fixture = read<{ cases: { prediction: { rating: number; sd: number } | null; text: string }[] }>(
    "../format_prediction.json"
  )
  it.each(fixture.cases)("$prediction → $text (shared with feeds.format_prediction)", ({ prediction, text }) => {
    expect(formatPrediction(prediction)).toBe(text)
  })
  it("formats every scored book, clamped to the rating scale", () => {
    for (const b of scoreBooks(books, authors, taste, TODAY)) {
      const text = formatPrediction(b.prediction)
      expect(text).toMatch(/^\d\.\d★ ± \d+\.\d$/)
      const stars = Number(text.split("★")[0])
      expect(stars).toBeGreaterThanOrEqual(0.5)
      expect(stars).toBeLessThanOrEqual(5)
    }
  })
  it("has a spoken form for aria labels", () => {
    expect(describePrediction({ rating: 4.2, sd: 0.6 })).toBe("predicted 4.2 stars, give or take 0.6")
    expect(describePrediction(undefined)).toBe("no prediction yet")
  })
})

describe("thresholdStars", () => {
  it("is the rating where P(≥4★) reaches the threshold", () => {
    for (const [t, sd] of [[73, 0.8], [50, 1], [90, 0.4]] as const) {
      const r = thresholdStars(t, sd)
      expect(100 * normCdf((r - LIKE_THRESHOLD) / sd)).toBeCloseTo(t, 6)
    }
    expect(thresholdStars(50, 0.7)).toBeCloseTo(LIKE_THRESHOLD, 6)
  })
})
