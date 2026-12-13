import { describe, expect, it } from "vitest"
import type { BookRecord, TasteData } from "../types"
import { fnv1a, gaussian, mulberry32 } from "./math"
import { buildModel, predict, replayModel } from "./posterior"
import {
  bootstrap,
  constantBaseline,
  expectedCalibrationError,
  frontierOutcome,
  formatReliability,
  ndcgAt,
  prequential,
  reliabilityTable,
  wilsonInterval,
} from "./evaluate"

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

describe("reliability table (A8e)", () => {
  it("Wilson interval matches the closed form and stays in [0, 1]", () => {
    // 7/10 at z = 1.96: centre 0.6619, half-width 0.2615 (Brown, Cai & DasGupta 2001, Table)
    const iv = wilsonInterval(7, 10)
    expect(iv.lo).toBeCloseTo(0.3968, 3)
    expect(iv.hi).toBeCloseTo(0.8922, 3)
    const zero = wilsonInterval(0, 5)
    expect(zero.lo).toBe(0)
    expect(zero.hi).toBeGreaterThan(0.4)
    expect(wilsonInterval(5, 5).hi).toBe(1)
    expect(wilsonInterval(0, 0)).toEqual({ lo: 0, hi: 1 })
  })

  it("bins predictions, counts likes and reports empty bins as NaN", () => {
    const ps = [0.05, 0.1, 0.5, 0.55, 0.9, 1]
    const ys = [false, false, true, false, true, true]
    const t = reliabilityTable(ps, ys, 5)
    expect(t.map((b) => b.n)).toEqual([2, 0, 2, 0, 2])
    expect(t[0].observed).toBe(0)
    expect(t[0].predicted).toBeCloseTo(0.075, 10)
    expect(t[2].observed).toBe(0.5)
    expect(t[4].observed).toBe(1)
    expect(Number.isNaN(t[1].predicted)).toBe(true)
    expect(expectedCalibrationError(t)).toBeCloseTo((2 * 0.075 + 2 * 0.025 + 2 * 0.05) / 6, 10)
    expect(formatReliability(t)).toContain("0.0–0.2")
  })

  it("a calibrated forecaster lands inside its Wilson intervals; an overconfident one does not", () => {
    const rand = mulberry32(fnv1a("reliability"))
    const ps = Array.from({ length: 2000 }, () => rand())
    const ys = ps.map((p) => rand() < p)
    const good = reliabilityTable(ps, ys)
    expect(good.filter((b) => b.predicted >= b.lo && b.predicted <= b.hi).length).toBeGreaterThanOrEqual(4)
    expect(expectedCalibrationError(good)).toBeLessThan(0.03)
    // Push every forecast towards 0 or 1: the extreme bins fall outside.
    const sharp = ps.map((p) => (p > 0.5 ? Math.min(1, p + 0.3) : Math.max(0, p - 0.3)))
    const bad = reliabilityTable(sharp, ys)
    expect(bad[0].predicted).toBeLessThan(bad[0].lo)
    expect(bad[4].predicted).toBeGreaterThan(bad[4].hi)
  })

  it("prequential reports carry the model's table over every scored rating", () => {
    const books = syntheticBooks(30)
    const r = prequential(inputs(books), { resamples: 50, baseline: constantBaseline() })
    expect(r.reliability.reduce((s, b) => s + b.n, 0)).toBe(r.n)
    expect(r.baselineReliability?.reduce((s, b) => s + b.n, 0)).toBe(r.n)
  })
})

describe("frontier outcome (J12)", () => {
  const step = (tags: string[], rating: number) =>
    ({ bookId: tags.join("+") + rating, date: "2026-01-01", rating, model: {} as never, modelStars: 0, tags }) as never
  it("counts ratings whose genre had < 3 earlier ratings, Beta(1,1) hit rate, serendipity share", () => {
    const steps = [
      step(["tag:a"], 5),
      step(["tag:a"], 4),
      step(["tag:a"], 2),
      step(["tag:a"], 5), // a now has 3 earlier ratings: familiar
      step(["tag:a", "tag:b"], 4), // b is new: frontier
    ]
    const f = frontierOutcome(steps)
    expect(f.n).toBe(4)
    expect(f.hits).toBe(3)
    expect(f.hitRate).toBeCloseTo(4 / 6, 10)
    expect(f.likes).toBe(4)
    expect(f.serendipity).toBeCloseTo(3 / 4, 10)
    expect(f.hitInterval.lo).toBeLessThan(0.75)
    expect(f.hitInterval.hi).toBeGreaterThan(0.75)
  })
  it("empty replay is the uniform prior", () => {
    const f = frontierOutcome([])
    expect(f.hitRate).toBe(0.5)
    expect(f.serendipity).toBe(0)
  })
})
