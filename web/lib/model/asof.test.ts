/*
 * Causal (point-in-time) prequential evaluation: features and prior as of
 * each rating's date (audit item 2).
 */
import { describe, expect, it } from "vitest"
import type { Author, BookRecord, TasteData } from "../types"
import { authorsAsOf, candidateAsOf, honorsAsOf, sliderTasteAt, tasteAsOf, unreplayableTierMoves } from "./asof"
import { calibratedScoreBaseline, constantBaseline, formatReport, prequential } from "./evaluate"
import { buildModel, predict } from "./posterior"

const TAGS = ["hard-sf", "space-opera", "cozy-humanist-sf"]
const TASTE: TasteData = {
  schema_version: 1,
  updated_at: "2025-01-01",
  email_threshold: 85,
  tier_base_scores: {},
  tag_weights: Object.fromEntries(TAGS.map((t) => [t, { label: t, weight: 1 }])),
  award_boosts: { Hugo: 12 },
  imprint_boosts: {},
  launch_week_boost: 0,
  feedback_history: [],
}
const boost = (k: string) => (k === "hugo" ? "Hugo" : k)
const book = (b: Partial<BookRecord> & { id: string }): BookRecord => ({
  title: b.id,
  author: "Ann Writer",
  release_date: "2024-01-01",
  tags: ["hard-sf"],
  ...b,
})
const ANN: Author = { id: "ann-writer", name: "Ann Writer", tier: "core", affinity: 5, tags: [] }

/** First prequential step's expected stars for book `id`. */
function stars(books: BookRecord[], authors: Author[], taste: TasteData, id: string, causal = true): number {
  const r = prequential({ books, authors, taste, awardBoostOf: boost }, { causal, resamples: 10 })
  return r.steps.find((s) => s.bookId === id)!.modelStars
}

describe("point-in-time features", () => {
  it("series:continuation only counts series books read before the rating", () => {
    const later = [
      book({ id: "two", series: "Saga", reading_status: "read", rating: 4, read_date: "2025-02-01" }),
      book({ id: "one", series: "Saga", reading_status: "read", read_date: "2025-03-01" }),
    ]
    const never = [later[0], book({ id: "one", series: "Saga" })]
    const earlier = [later[0], { ...later[1], read_date: "2025-01-15" }]
    expect(stars(later, [], TASTE, "two")).toBeCloseTo(stars(never, [], TASTE, "two"), 12)
    expect(stars(later, [], TASTE, "two", false)).not.toBeCloseTo(stars(never, [], TASTE, "two", false), 6)
    expect(stars(earlier, [], TASTE, "two")).toBeGreaterThan(stars(never, [], TASTE, "two") + 0.05)
  })

  it("author tiers are as of the rating (later author-move / author-add undone)", () => {
    const books = [book({ id: "b", reading_status: "read", rating: 5, read_date: "2025-02-01" })]
    const moved: TasteData = {
      ...TASTE,
      feedback_history: [{ date: "2025-03-01", action: "author-move", target: "Ann Writer", note: "Moved Ann Writer from watchlist to core" }],
    }
    const watch = [{ ...ANN, tier: "watchlist" as const }]
    expect(stars(books, [ANN], moved, "b")).toBeCloseTo(stars(books, watch, TASTE, "b"), 12)
    expect(stars(books, [ANN], moved, "b", false)).toBeCloseTo(stars(books, [ANN], TASTE, "b"), 12)
    const added: TasteData = {
      ...TASTE,
      feedback_history: [{ date: "2025-03-01", action: "author-add", target: "Ann Writer", note: "Added Ann Writer to core" }],
    }
    expect(stars(books, [ANN], added, "b")).toBeCloseTo(stars(books, [], TASTE, "b"), 12)
    // Structured from/to fields win over the note.
    const structured = [{ date: "2025-03-01", action: "author-move", target: "Ann Writer", from: "muted", to: "core" }]
    expect(authorsAsOf([ANN], structured as TasteData["feedback_history"], "2025-02-01")[0].tier).toBe("muted")
    // Moves on or before the date stay.
    expect(authorsAsOf([ANN], moved.feedback_history, "2025-03-01")[0].tier).toBe("core")
  })

  it("lists tier moves it cannot undo", () => {
    const log = [
      { date: "2025-03-01", action: "core", target: "Ann Writer" },
      { date: "2025-03-01", action: "author-move", target: "Ann Writer", note: "Moved" },
      { date: "2025-03-01", action: "author-move", target: "Ann Writer", note: "Moved Ann Writer from watchlist to core" },
    ]
    expect(unreplayableTierMoves(log)).toHaveLength(2)
  })

  it("honors announced after the rating are not features yet", () => {
    const won = book({
      id: "b",
      reading_status: "read",
      rating: 4,
      read_date: "2025-02-01",
      honors: [{ award: "hugo", result: "won", announced: "2025-08-01" }],
    })
    const plain = { ...won, honors: [] }
    expect(stars([won], [], TASTE, "b")).toBeCloseTo(stars([plain], [], TASTE, "b"), 12)
    expect(honorsAsOf(won, "2025-08-01").honors).toHaveLength(1)
  })

  it("the slider prior is as of the rating (later tunes undone)", () => {
    const books = [book({ id: "b", reading_status: "read", rating: 4, read_date: "2025-02-01" })]
    const tuned: TasteData = {
      ...TASTE,
      tag_weights: { ...TASTE.tag_weights, "hard-sf": { label: "hard-sf", weight: 1.8 } },
      feedback_history: [{ date: "2025-06-01", action: "tune", target: "hard-sf", deltas: { "hard-sf": 0.8 } }],
    }
    expect(sliderTasteAt(tuned, "2025-02-01").tag_weights["hard-sf"].weight).toBeCloseTo(1, 12)
    expect(stars(books, [], tuned, "b")).toBeCloseTo(stars(books, [], TASTE, "b"), 12)
    expect(stars(books, [], tuned, "b", false)).toBeGreaterThan(stars(books, [], TASTE, "b") + 0.1)
  })

  it("each epoch between tunes uses its own prior; steps come out in date order", () => {
    const books = [
      book({ id: "a", reading_status: "read", rating: 4, read_date: "2025-02-01" }),
      book({ id: "c", reading_status: "read", rating: 3, read_date: "2025-04-01", tags: ["cozy-humanist-sf"] }),
    ]
    const tuned: TasteData = {
      ...TASTE,
      tag_weights: { ...TASTE.tag_weights, "hard-sf": { label: "hard-sf", weight: 1.5 } },
      feedback_history: [{ date: "2025-03-01", action: "tune", target: "hard-sf", deltas: { "hard-sf": 0.5 } }],
    }
    const r = prequential({ books, authors: [], taste: tuned, awardBoostOf: boost }, { resamples: 10 })
    expect(r.steps.map((s) => s.bookId)).toEqual(["a", "c"])
    // Step c (after the tune) equals a direct replay with today's prior up to the day before.
    const direct = buildModel({ books, authors: [], taste: tuned, awardBoostOf: boost, until: "2025-03-31", today: "2025-04-01" })
    const p = predict(direct.post, direct.vectors.get("c")!)
    expect(r.steps[1].modelStars).toBeCloseTo(direct.post.ratingMean + p.utility, 10)
  })
})

describe("baselines", () => {
  it("baselines see the book as a fresh candidate and the data as of the date", () => {
    const books = [book({ id: "b", reading_status: "read", rating: 4, read_date: "2025-02-01", user_signal: "liked" })]
    const t: TasteData = {
      ...TASTE,
      feedback_history: [
        { date: "2025-06-01", action: "rate", target: "Some other book", deltas: { "hard-sf": 0.1 } },
        { date: "2025-01-01", action: "init", target: "x" },
      ],
    }
    let seen: { book: BookRecord; taste: TasteData } | undefined
    prequential(
      { books, authors: [], taste: t, awardBoostOf: boost },
      { resamples: 5, baseline: (b, _h, ctx) => ((seen = { book: b, taste: ctx.taste }), { score: 0 }) }
    )
    expect(seen!.book.rating).toBeUndefined()
    expect(seen!.book.user_signal).toBeUndefined()
    expect(seen!.taste.feedback_history).toHaveLength(1)
    expect(seen!.taste.tag_weights["hard-sf"].weight).toBeCloseTo(0.9, 12)
    expect(candidateAsOf(books[0], "2025-01-01").reading_status).toBeUndefined()
    expect(tasteAsOf(t, "2025-07-01").feedback_history).toHaveLength(2)
  })

  it("a calibrated score baseline learns the score's scale from the past only", () => {
    // Score = the true rating: the calibrated baseline should become nearly exact.
    const books = Array.from({ length: 40 }, (_, i) =>
      book({ id: `b${i}`, reading_status: "read", rating: 1 + (i % 9) / 2, read_date: `2025-${String(1 + Math.floor(i / 28)).padStart(2, "0")}-${String(1 + (i % 28)).padStart(2, "0")}` })
    )
    const oracle = calibratedScoreBaseline((b) => 10 * (b.id ? books.find((x) => x.id === b.id)!.rating! : 0))
    const r = prequential({ books, authors: [], taste: TASTE, awardBoostOf: boost }, { baseline: oracle, resamples: 50 })
    // First call has no past: it predicts r̄ = 3.8 with the prior spread.
    expect(r.steps[0].baseline!.rating).toBeCloseTo(3.8, 12)
    expect(r.baseline!.rmse!.value).toBeLessThan(r.model.rmse!.value)
    expect(r.diff!.rmse!.lo).toBeGreaterThan(0)
    const text = formatReport(r, "oracle")
    expect(text).toMatch(/nDCG@10/)
    expect(text).toMatch(/oracle better/)
    const c = prequential({ books, authors: [], taste: TASTE, awardBoostOf: boost }, { baseline: constantBaseline(), resamples: 20 })
    expect(c.n).toBe(40)
  })
})
