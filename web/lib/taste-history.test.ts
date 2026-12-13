import { describe, expect, it } from "vitest"
import fs from "node:fs"
import path from "node:path"
import type { AuthorsData, BookRecord, BooksData, FeedbackEntry, TasteData } from "./types"
import { awardInfo } from "./honors"
import { buildModel, tagWeightView, type ModelInputs } from "./model"
import { LEGACY_PAIRS } from "./model/archetypes"
import { sliderTasteAt } from "./model/asof"
import { themeDistribution } from "./themes"
import { type DriftFrame, biggestMovers, driftFrames, recordTune } from "./taste-history"

// Fixed dates: nothing here depends on the real clock.
const TODAY = "2026-12-12"
const data = (f: string) => JSON.parse(fs.readFileSync(path.join(__dirname, "../../data/fixtures/snapshot", f), "utf-8"))
const authors = (data("authors.json") as AuthorsData).authors
const baseTaste = data("taste.json") as TasteData
const books = (data("books.json") as BooksData).books
const boostOf = (k: string) => awardInfo(k).boost

const inputs = (bs: BookRecord[], taste: TasteData): ModelInputs => ({
  books: bs,
  authors,
  taste,
  awardBoostOf: boostOf,
})

const viewOf = (inp: ModelInputs, until?: string, today?: string) =>
  tagWeightView(buildModel({ ...inp, until, today }).post, inp.taste)

function expectFrameEquals(frame: DriftFrame, view: Record<string, { weight: number; sd: number }>) {
  for (const [tag, v] of Object.entries(view)) {
    expect(frame.weights[tag], tag).toBeCloseTo(v.weight, 2)
    expect(frame.sd[tag], tag).toBeCloseTo(v.sd, 3)
  }
}

const withTaste = (patch: Partial<TasteData>): TasteData => ({ ...baseTaste, ...patch })
const setWeight = (t: TasteData, tag: string, w: number): TasteData => ({
  ...t,
  tag_weights: { ...t.tag_weights, [tag]: { ...t.tag_weights[tag], weight: w } },
})

/** Ratings and boosts spread over two months, plus A/B picks. */
function history() {
  const rated = books.map((b, i) => {
    if (i === 0) return { ...b, rating: 5, reading_status: "read" as const, read_date: "2026-10-20" }
    if (i === 3) return { ...b, rating: 2, reading_status: "read" as const, read_date: "2026-11-15" }
    if (i === 5) return { ...b, user_signal: "liked" as const }
    return b
  })
  const feedback: FeedbackEntry[] = [
    { date: "2026-11-02", action: "boost", target: books[5].title, book_id: books[5].id },
    {
      date: "2026-11-05",
      action: "matchup",
      target: "A",
      pair: { a: { title: "A", tags: ["hard-sf"] }, b: { title: "B", tags: ["cozy-humanist-sf"] }, winner: "a" },
    },
  ]
  return { rated, feedback }
}

describe("driftFrames", () => {
  it("the frame at today equals the current model", () => {
    const { rated, feedback } = history()
    const taste = withTaste({ feedback_history: feedback })
    const inp = inputs(rated, taste)
    const frames = driftFrames(inp, TODAY)
    const last = frames[frames.length - 1]
    expect(last.date).toBe(TODAY)
    expect(last.label).toBe("Now")
    expectFrameEquals(last, viewOf(inp, undefined, TODAY))
  })

  it("the frame before the first event equals the prior", () => {
    const { rated, feedback } = history()
    const taste = withTaste({ feedback_history: feedback })
    const frames = driftFrames(inputs(rated, taste), TODAY)
    expect(frames[0].date < "2026-10-20").toBe(true) // weekly spacing (53 days of history)
    expect(frames[0].events).toBe(0)
    for (const [tag, w] of Object.entries(taste.tag_weights)) {
      expect(frames[0].weights[tag]).toBeCloseTo(w.weight, 2)
      expect(frames[0].sd[tag]).toBeCloseTo(0.25 / 0.5, 3) // prior sd 0.25 stars / TAG_SCALE
    }
  })

  it("intermediate frames equal a rebuild stopped at that date (no ratings: exact)", () => {
    const { rated, feedback } = history()
    const noRatings = rated.map((b) => ({ ...b, rating: undefined }))
    const taste = withTaste({ feedback_history: feedback })
    const inp = inputs(noRatings, taste)
    const frames = driftFrames(inp, TODAY)
    for (const f of frames) expectFrameEquals(f, viewOf(inp, f.date, f.date))
    // Evidence shrinks uncertainty, then time widens it again.
    const hard = frames.map((f) => f.sd["hard-sf"])
    const pick = frames.findIndex((f) => f.date === "2026-11-05")
    expect(hard[pick]).toBeLessThan(hard[0])
    expect(hard[hard.length - 1]).toBeGreaterThan(hard[pick])
  })

  it("tunes shift the prior at the right dates", () => {
    // Slider dragged +0.3 on Nov 20; today's weight already includes it.
    const before = baseTaste.tag_weights["hard-sf"].weight
    const tune: FeedbackEntry = { date: "2026-11-20", action: "tune", target: "hard-sf", deltas: { "hard-sf": 0.3 } }
    const { feedback } = history()
    const taste = setWeight(withTaste({ feedback_history: [tune, ...feedback] }), "hard-sf", before + 0.3)
    const inp = inputs(books, taste) // no book-state evidence: only the A/B pick
    const frames = driftFrames(inp, TODAY, 100) // daily, unsampled
    const old = setWeight(taste, "hard-sf", before)
    for (const f of frames) {
      const prior = f.date < "2026-11-20" ? old : taste
      expectFrameEquals(f, viewOf({ ...inp, taste: prior }, f.date, f.date))
    }
    const at = (d: string) => frames.find((f) => f.date === d)!
    expect(at("2026-11-19").weights["hard-sf"] - at("2026-11-05").weights["hard-sf"]).toBeCloseTo(0, 1)
    // The prior moved 0.3; the posterior moves a little less, because the A/B
    // evidence absorbs part of the shift (Σ_post·Σ₀⁻¹·δ, not δ).
    const jump = at("2026-11-20").weights["hard-sf"] - at("2026-11-19").weights["hard-sf"]
    expect(jump).toBeGreaterThan(0.25)
    expect(jump).toBeLessThanOrEqual(0.3)
    expect(at("2026-11-20").events).toBe(1)
  })

  it("tunes alone (no catalogue) still replay, and the old TasteData call works", () => {
    const tune: FeedbackEntry = { date: "2026-12-01", action: "tune", target: "cosmology", deltas: { cosmology: -0.2 } }
    const taste = setWeight(withTaste({ feedback_history: [tune] }), "cosmology", 0.8)
    const frames = driftFrames(taste, TODAY)
    expect(frames[0].weights.cosmology).toBeCloseTo(1.0, 2)
    expect(frames[frames.length - 1].weights.cosmology).toBeCloseTo(0.8, 2)
  })

  it("legacy deltas on non-tune entries are taken back out of the prior (no double counting)", () => {
    // Old feedback nudged the sliders and logged the nudge; the model replays
    // that feedback as observations, so sliderWeights() subtracts the nudge.
    const { rated, feedback } = history()
    const legacy = feedback.map((e) => ({ ...e, deltas: { "hard-sf": 0.1, cosmology: -0.1 } }))
    const base = withTaste({ feedback_history: feedback })
    const nudged = withTaste({ feedback_history: legacy })
    const bump = (k: string, d: number) => ({ ...nudged.tag_weights[k], weight: nudged.tag_weights[k].weight + d })
    const baked = {
      ...nudged,
      tag_weights: { ...nudged.tag_weights, "hard-sf": bump("hard-sf", 0.2), cosmology: bump("cosmology", -0.2) },
    }
    const a = driftFrames(inputs(rated, base), TODAY)
    const b = driftFrames(inputs(rated, baked), TODAY)
    for (let f = 0; f < a.length; f++) {
      for (const tag of Object.keys(a[f].weights)) expect(b[f].weights[tag]).toBeCloseTo(a[f].weights[tag], 6)
    }
  })

  it("keeps the frame spacing rules", () => {
    const at = (date: string): TasteData =>
      withTaste({ feedback_history: [{ date, action: "tune", target: "cosmology", deltas: { cosmology: 0.01 } }] })
    const daily = driftFrames(at("2026-11-20"), TODAY, 100)
    expect(daily[1].date).toBe("2026-11-20")
    expect(daily.length).toBe(24) // Nov 19 … Dec 12
    const weekly = driftFrames(at("2026-06-01"), TODAY, 100)
    expect(weekly[1].label.startsWith("Wk of")).toBe(true)
    const monthly = driftFrames(at("2024-03-15"), TODAY)
    expect(monthly.length).toBe(24)
    expect(monthly[0].label).toBe("Feb 2024")
    expect(monthly[23].label).toBe("Now")
    const none = driftFrames(withTaste({ feedback_history: [] }), TODAY)
    expect(none).toHaveLength(1)
    expect(none[0].label).toBe("Now")
  })

  it("replays 1,000 events into 24 frames quickly", () => {
    const fb: FeedbackEntry[] = []
    const tags = Object.keys(baseTaste.tag_weights)
    const start = Date.parse("2024-01-01T00:00:00Z")
    for (let i = 0; i < 1000; i++) {
      const d = new Date(start + i * 86_400_000).toISOString().slice(0, 10)
      if (i % 100 === 50) {
        fb.push({ date: d, action: "tune", target: tags[i % tags.length], deltas: { [tags[i % tags.length]]: 0.05 } })
        continue
      }
      fb.push({
        date: d,
        action: "matchup",
        target: "A",
        pair: {
          a: { title: "A", tags: [tags[i % tags.length]] },
          b: { title: "B", tags: [tags[(i * 7 + 3) % tags.length]] },
          winner: i % 3 === 0 ? "b" : "a",
        },
      })
    }
    const inp = inputs(books, withTaste({ feedback_history: fb }))
    const t0 = performance.now()
    const frames = driftFrames(inp, TODAY)
    const ms = performance.now() - t0
    expect(frames).toHaveLength(24)
    expect(frames.reduce((s, f) => s + f.events, 0)).toBe(1000)
    expectFrameEquals(frames[23], viewOf(inp, undefined, TODAY))
    expect(ms).toBeLessThan(2000)
  })
})

describe("driftFrames (H7)", () => {
  it("resolves winner-only A/B entries against LEGACY_PAIRS by default, like buildModel", () => {
    const p = LEGACY_PAIRS[0]
    const taste = withTaste({
      feedback_history: [{ date: "2026-12-01", action: "matchup", target: p.a.title }],
    })
    const inp = inputs(books, taste)
    expect(inp.legacyPairs).toBeUndefined()
    const frames = driftFrames(inp, TODAY)
    const last = frames[frames.length - 1]
    expectFrameEquals(last, viewOf(inp, undefined, TODAY))
    // The pick is evidence on the timeline: counted, and it moves the winner's first tag.
    expect(frames.reduce((s, f) => s + f.events, 0)).toBe(1)
    const tag = p.a.tags[0]
    expect(last.weights[tag]).not.toBe(frames[0].weights[tag])
    // Passing [] still resolves none, on both sides.
    const none = driftFrames({ ...inp, legacyPairs: [] }, TODAY)
    expect(none.reduce((s, f) => s + f.events, 0)).toBe(0)
  })

  it("rebuilds the past prior with the same rounding as asof.ts sliderTasteAt", () => {
    // 30 tiny tunes (0.0004 each): 3-dp rounding per step would cancel every one;
    // 6 dp (sliderTasteAt) keeps the 0.012 total.
    const start = 20_000 // 2024-10-04
    const feedback: FeedbackEntry[] = Array.from({ length: 30 }, (_, i) => ({
      date: new Date((start + i) * 86_400_000).toISOString().slice(0, 10),
      action: "tune",
      target: "hard-sf",
      deltas: { "hard-sf": 0.0004 },
    }))
    const t0 = setWeight(withTaste({ feedback_history: feedback }), "hard-sf", 1)
    const frames = driftFrames(t0, "2024-11-02")
    const d = frames[0].date
    const prior = sliderTasteAt(t0, d)
    expect(prior.tag_weights["hard-sf"].weight).toBeCloseTo(0.988, 6)
    const view = tagWeightView(
      buildModel({ books: [], authors: [], taste: prior, awardBoostOf: boostOf, until: d, today: d }).post,
      prior
    )
    expectFrameEquals(frames[0], view)
    expect(frames[0].weights["hard-sf"]).toBe(0.99)
    expect(frames[frames.length - 1].weights["hard-sf"]).toBe(1)
  })

  it("carries every themeDistribution axis, child themes included", () => {
    const parent = books[0]!.tags![0]!
    const themed = books.map((b, i) =>
      i === 0
        ? { ...b, theme_probs: { "test-child": 0.9 }, rating: 5, reading_status: "read" as const, read_date: "2026-11-20" }
        : i === 1
          ? { ...b, theme_probs: { "test-child": 0.8 } }
          : b
    )
    const themes = {
      schema_version: 2,
      updated_at: TODAY,
      themes: [{ key: "test-child", label: "Test child", parent, status: "active" as const, added: "2026-11-01" }],
    }
    const inp: ModelInputs = { ...inputs(themed, baseTaste), themes }
    const frames = driftFrames(inp, TODAY)
    const last = frames[frames.length - 1]
    const m = buildModel({ ...inp, today: TODAY })
    const dist = themeDistribution(m, m.themes ?? [], Infinity, { taste: baseTaste, childrenPerParent: Infinity })
    const flat = dist.flatMap((a) => [a, ...a.children])
    expect(flat.some((a) => a.key === "test-child")).toBe(true)
    for (const a of flat) {
      expect(last.axes[a.key], a.key).toEqual({ weight: a.weight, sd: a.sd })
    }
    // Tag axes agree with weights/sd; before any evidence a child sits at its parent.
    for (const f of frames) for (const [tag, w] of Object.entries(f.weights)) expect(f.axes[tag]?.weight ?? w).toBe(w)
    expect(frames[0].axes["test-child"].weight).toBe(frames[0].axes[parent].weight)
  })
})

describe("biggestMovers", () => {
  const frame = (weights: Record<string, number>, sd: Record<string, number>): DriftFrame => ({
    date: TODAY,
    label: "",
    weights,
    sd,
    axes: {},
    events: 0,
  })

  it("ignores changes inside their combined uncertainty and reports z", () => {
    const from = frame({ a: 1.0, b: 1.0, c: 1.0 }, { a: 0.3, b: 0.1, c: 0.4 })
    const to = frame({ a: 1.2, b: 1.25, c: 0.4 }, { a: 0.3, b: 0.1, c: 0.2 })
    const m = biggestMovers(from, to)
    // a: 0.2 vs √(0.09+0.09)=0.42 → noise. b: 0.25/0.141 = 1.77. c: 0.6/0.447 = 1.34.
    expect(m.map((x) => x.tag)).toEqual(["c", "b"])
    expect(m[0].z).toBeCloseTo(1.34, 2)
    expect(m[1].z).toBeCloseTo(1.77, 2)
    expect(biggestMovers(from, to, 3, 1.5).map((x) => x.tag)).toEqual(["b"])
  })

  it("finds no movers in pure noise from the model", () => {
    const { rated, feedback } = history()
    const frames = driftFrames(inputs(rated, withTaste({ feedback_history: feedback })), TODAY)
    // Consecutive days with no event between them: only drift, no movement.
    expect(biggestMovers(frames[frames.length - 2], frames[frames.length - 1])).toEqual([])
  })
})

describe("recordTune", () => {
  it("merges same-day drags into one tune entry", () => {
    let h: FeedbackEntry[] = []
    h = recordTune(h, "hard-sf", "Hard SF", 0.1, TODAY)
    h = recordTune(h, "hard-sf", "Hard SF", 0.05, TODAY)
    h = recordTune(h, "cosmology", "Cosmology", -0.1, TODAY)
    expect(h).toHaveLength(1)
    expect(h[0].deltas).toEqual({ "hard-sf": 0.15, cosmology: -0.1 })
  })
})
