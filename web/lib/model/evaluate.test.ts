import { describe, expect, it } from "vitest"
import type { BookRecord, TasteData } from "../types"
import { fnv1a, gaussian, mulberry32 } from "./math"
import { buildModel, predict, replayModel } from "./posterior"
import { bootstrap, constantBaseline, formatReport, ndcgAt, prequential, reliabilityTable, wilsonInterval } from "./evaluate"

const TAGS = ["hard-sf", "space-opera", "first-contact", "cozy-humanist-sf", "climate-sf", "post-human-ai"]
/** The planted taste, in stars per unit tag value. */
const TRUE_W: Record<string, number> = {
  "hard-sf": 1.0,
  "space-opera": 0.5,
  "first-contact": 0.2,
  "cozy-humanist-sf": -1.0,
  "climate-sf": -0.5,
  "post-human-ai": 0,
}

/** Neutral sliders (all 1.0): the prior knows nothing about the planted taste. */
const TASTE: TasteData = {
  schema_version: 1,
  updated_at: "2025-01-01",
  email_threshold: 85,
  tier_base_scores: {},
  tag_weights: Object.fromEntries(TAGS.map((t) => [t, { label: t, weight: 1 }])),
  award_boosts: {},
  imprint_boosts: {},
  launch_week_boost: 0,
  feedback_history: [],
}

function isoDay(base: string, plus: number): string {
  return new Date(Date.parse(`${base}T00:00:00Z`) + plus * 86_400_000).toISOString().slice(0, 10)
}

/** n rated books, one every 3 days from 2025-01-01, ratings = 3.6 + planted utility + N(0, 0.5²), half stars. */
function syntheticBooks(n: number, seed = "planted"): BookRecord[] {
  const rand = mulberry32(fnv1a(seed))
  return Array.from({ length: n }, (_, i) => {
    const pool = [...TAGS]
    const tags: string[] = []
    const count = 1 + Math.floor(rand() * 3)
    for (let j = 0; j < count; j++) tags.push(pool.splice(Math.floor(rand() * pool.length), 1)[0])
    const u = tags.reduce((s, t, j) => s + TRUE_W[t] * Math.pow(0.8, j), 0)
    const raw = 3.6 + u + 0.5 * gaussian(rand)
    const rating = Math.max(0.5, Math.min(5, Math.round(raw * 2) / 2))
    return {
      id: `b${i}`,
      title: `Book ${i}`,
      author: `Author ${i}`,
      release_date: "2024-01-01",
      tags,
      reading_status: "read" as const,
      rating,
      read_date: isoDay("2025-01-01", 3 * i),
    }
  })
}

const inputs = (books: BookRecord[]) => ({ books, authors: [], taste: TASTE, awardBoostOf: (k: string) => k })

describe("prequential evaluation", () => {
  it("recovers a planted taste and beats the constant predictor", () => {
    const books = syntheticBooks(150)
    const r = prequential(inputs(books), { baseline: constantBaseline(), resamples: 400 })
    expect(r.n).toBe(150)
    expect(r.model.rmse!.value).toBeLessThan(r.baseline!.rmse!.value)
    expect(r.model.logLoss!.value).toBeLessThan(r.baseline!.logLoss!.value)
    expect(r.model.brier!.value).toBeLessThan(r.baseline!.brier!.value)
    expect(r.model.ndcg10!.value).toBeGreaterThan(r.baseline!.ndcg10!.value)
    // Paired intervals exclude zero: not resampling noise.
    expect(r.diff!.rmse!.hi).toBeLessThan(0)
    expect(r.diff!.logLoss!.hi).toBeLessThan(0)
    // Intervals bracket the point estimate.
    for (const m of Object.values(r.model)) {
      expect(m!.lo).toBeLessThanOrEqual(m!.value + 1e-12)
      expect(m!.hi).toBeGreaterThanOrEqual(m!.value - 1e-12)
    }
    // The learned weights point the planted way.
    const post = buildModel(inputs(books)).post
    const w = (t: string) => post.mean[post.space.index[`tag:${t}`]]
    expect(w("hard-sf")).toBeGreaterThan(w("post-human-ai"))
    expect(w("cozy-humanist-sf")).toBeLessThan(w("post-human-ai"))
  })

  it("predicts each rating from the past only (equals a replay up to the day before)", () => {
    const books = syntheticBooks(20, "prefix")
    const r = prequential(inputs(books))
    for (const k of [0, 7, 19]) {
      const s = r.steps[k]
      const prior = buildModel({ ...inputs(books), until: isoDay(s.date, -1), today: s.date })
      const p = predict(prior.post, prior.vectors.get(s.bookId)!)
      expect(s.modelStars).toBeCloseTo(prior.post.ratingMean + p.utility, 10)
      expect(s.model.sd).toBeCloseTo(p.sd, 10)
    }
  })

  it("is deterministic for a seed and handles no ratings", () => {
    const books = syntheticBooks(30, "det")
    const a = prequential(inputs(books), { baseline: constantBaseline(), seed: "x", resamples: 200 })
    const b = prequential(inputs(books), { baseline: constantBaseline(), seed: "x", resamples: 200 })
    expect(a.model).toEqual(b.model)
    expect(a.diff).toEqual(b.diff)
    const empty = prequential(inputs([]))
    expect(empty.n).toBe(0)
  })

  it("baseline without probabilities still gets nDCG", () => {
    const books = syntheticBooks(25, "rank")
    const r = prequential(inputs(books), { baseline: (b) => ({ score: b.title.length }), resamples: 50 })
    expect(r.baseline!.ndcg10).toBeDefined()
    expect(r.baseline!.rmse).toBeUndefined()
    expect(r.diff!.ndcg10).toBeDefined()
  })
})

describe("metric helpers", () => {
  it("nDCG is 1 for the ideal order and lower when reversed", () => {
    const ratings = [5, 4, 3, 2, 1]
    expect(ndcgAt([5, 4, 3, 2, 1], ratings, 10)).toBeCloseTo(1, 12)
    expect(ndcgAt([1, 2, 3, 4, 5], ratings, 10)).toBeLessThan(0.7)
  })
  it("bootstrap interval of a constant is degenerate", () => {
    const [iv] = bootstrap(10, () => [2], 100, "c")
    expect(iv).toEqual({ value: 2, lo: 2, hi: 2 })
  })
  it("replay visitor sees every event in order", () => {
    const seen: number[] = []
    replayModel(inputs(syntheticBooks(5, "v")), (_o, _p, k) => seen.push(k))
    expect(seen).toEqual([0, 1, 2, 3, 4])
  })
})

describe("reliability (A8e)", () => {
  it("Wilson interval matches the closed form and stays in [0, 1]", () => {
    // 8/10, z = 1.96: textbook value [0.490, 0.943] (Brown, Cai & DasGupta 2001).
    const [lo, hi] = wilsonInterval(8, 10)
    expect(lo).toBeCloseTo(0.4902, 3)
    expect(hi).toBeCloseTo(0.9433, 3)
    expect(wilsonInterval(0, 5)[0]).toBe(0)
    expect(wilsonInterval(5, 5)[1]).toBe(1)
    expect(wilsonInterval(0, 0)).toEqual([0, 1])
  })
  it("bins forecasts, counts outcomes and closes the last bin", () => {
    const p = [0.05, 0.1, 0.5, 0.55, 0.95, 1]
    const y = [false, false, true, false, true, true]
    const t = reliabilityTable(p, y, 5)
    expect(t.map((b) => b.n)).toEqual([2, 0, 2, 0, 2])
    expect(t[0].observed).toBe(0)
    expect(t[0].predicted).toBeCloseTo(0.075, 12)
    expect(t[2].observed).toBe(0.5)
    expect(t[4].observed).toBe(1)
    expect(Number.isNaN(t[1].predicted)).toBe(true)
    expect(t.reduce((a, b) => a + b.n, 0)).toBe(p.length)
  })
  it("on the planted taste the model's bins resolve (observed rate rises with the forecast)", () => {
    const r = prequential(inputs(syntheticBooks(150)), { baseline: constantBaseline(), resamples: 50 })
    expect(r.reliability.reduce((a, b) => a + b.n, 0)).toBe(r.n)
    expect(r.baselineReliability!.reduce((a, b) => a + b.n, 0)).toBe(r.n)
    const populated = r.reliability.filter((b) => b.n >= 5)
    expect(populated.length).toBeGreaterThanOrEqual(3)
    for (let i = 1; i < populated.length; i++) expect(populated[i].observed).toBeGreaterThan(populated[i - 1].observed)
    // Recorded 2026-12-13 (BACKEND_PLAN A8e): from neutral sliders the prequential forecasts are
    // under-confident (0.2–0.4 bin observes 0.12, 0.6–0.8 observes 0.82); early ratings are predicted
    // before the posterior has learned the planted taste. Not asserted: it is a property of this
    // synthetic set, not a contract.
    expect(formatReport(r, "constant")).toContain("reliability of P(≥4★), model")
  })
})
