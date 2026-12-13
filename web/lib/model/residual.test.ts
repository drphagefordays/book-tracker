/*
 * Book residuals in A/B answers, legacy-pair defaults, the fixed tag
 * reference and the posterior fingerprint (audit items 1, 4, 5, 7).
 */
import { describe, expect, it } from "vitest"
import fs from "node:fs"
import path from "node:path"
import type { AuthorsData, BookRecord, BooksData, PairRecord, TasteData } from "../types"
import { awardInfo } from "../honors"
import {
  BASE_TAGS,
  BOOK_RESIDUAL,
  LEGACY_PAIRS,
  NOISE,
  RATING_INCONSISTENCY,
  buildModel,
  deriveObservations,
  finishedSeries,
  fingerprint,
  fingerprintText,
  pairNoiseSd,
  priorFor,
  buildFeatureSpace,
  referenceTagWeight,
  savePosterior,
  sub,
  tagWeightView,
  updateLinear,
} from "./index"

const data = (f: string) => JSON.parse(fs.readFileSync(path.join(__dirname, "../../../data/fixtures/snapshot", f), "utf-8"))
const authors = (data("authors.json") as AuthorsData).authors
const taste = data("taste.json") as TasteData
const books = (data("books.json") as BooksData).books
const boostOf = (k: string) => awardInfo(k).boost
const build = (bs: BookRecord[], t: TasteData = taste, extra: object = {}) =>
  buildModel({ books: bs, authors, taste: t, awardBoostOf: boostOf, ...extra })

describe("book residual in pair noise", () => {
  it("splits the rating noise into reader inconsistency and book residual", () => {
    expect(RATING_INCONSISTENCY ** 2 + BOOK_RESIDUAL ** 2).toBeCloseTo(NOISE.rating ** 2, 12)
    expect(BOOK_RESIDUAL).toBeCloseTo(Math.sqrt(0.28), 12)
    expect(pairNoiseSd(0)).toBe(NOISE.pair)
    expect(pairNoiseSd(1)).toBeCloseTo(Math.sqrt(0.64 + 0.28), 12)
    expect(pairNoiseSd(2)).toBeCloseTo(Math.sqrt(0.64 + 0.56), 12)
    expect(pairNoiseSd(5)).toBe(pairNoiseSd(2))
  })

  it("applies pairNoiseSd(k) with k = sides that resolve to catalogue books", () => {
    const [a, b] = books
    const pairEntry = (pair: PairRecord): TasteData => ({ ...taste, feedback_history: [{ date: "2026-05-01", action: "matchup", target: "x", pair }] })
    const arch = { title: "Arch", tags: ["cozy-humanist-sf"] }
    const cases: [PairRecord, number][] = [
      [{ a: { title: "A0", tags: ["hard-sf"] }, b: arch, winner: "a" }, 0],
      [{ a: { title: a.title, book_id: a.id }, b: arch, winner: "a" }, 1],
      [{ a: { title: a.title, book_id: a.id }, b: { title: b.title, book_id: b.id }, winner: "a" }, 2],
      // An unknown book id falls back to the side's tags: no residual.
      [{ a: { title: "Gone", book_id: "no-such-book", tags: ["hard-sf"] }, b: arch, winner: "a" }, 0],
    ]
    for (const [pair, k] of cases) {
      const m = build(books, pairEntry(pair), { legacyPairs: [] })
      const base = build(books, taste, { legacyPairs: [] })
      const o = m.observations.find((x) => x.kind === "pair")!
      if (o.kind !== "pair") throw new Error("no pair")
      const d = sub(base.sideVector(o.a), base.sideVector(o.b))
      updateLinear(base.post, d, pairNoiseSd(k), 0, Infinity)
      for (let i = 0; i < d.length; i++) expect(m.post.mean[i]).toBeCloseTo(base.post.mean[i], 12)
    }
  })

  it("drops a duel the ratings already order, keeps ties and unrated sides", () => {
    const [a, b, c, d] = books
    const bs = books.map((x) =>
      x.id === a.id ? { ...x, rating: 5 } : x.id === b.id ? { ...x, rating: 3 } : x.id === c.id ? { ...x, rating: 5 } : x
    )
    const duel = (p: BookRecord, q: BookRecord) => ({
      date: "2026-05-01",
      action: "matchup",
      target: p.title,
      pair: { a: { title: p.title, book_id: p.id }, b: { title: q.title, book_id: q.id }, winner: "a" as const },
    })
    const obs = deriveObservations(bs, { ...taste, feedback_history: [duel(a, b), duel(a, c), duel(a, d)] }, [])
    const pairs = obs.filter((o) => o.kind === "pair").map((o) => (o.kind === "pair" ? o.b.book_id : ""))
    expect(pairs.sort()).toEqual([c.id, d.id].sort()) // 5 vs 3 dropped; 5 vs 5 and 5 vs unrated kept
  })
})

describe("legacy pairs default", () => {
  it("buildModel resolves winner-only entries against LEGACY_PAIRS unless told otherwise", () => {
    const t = { ...taste, feedback_history: [{ date: "2026-05-01", action: "matchup", target: LEGACY_PAIRS[1].b.title }] }
    expect(build(books, t).observations.filter((o) => o.kind === "pair")).toHaveLength(1)
    expect(build(books, t, { legacyPairs: [] }).observations.filter((o) => o.kind === "pair")).toHaveLength(0)
    expect(build(books, t).legacyPairs).toEqual(LEGACY_PAIRS)
  })
})

describe("tag prior reference", () => {
  const withTheme = (t: TasteData): TasteData => ({
    ...t,
    tag_weights: { ...t.tag_weights, "solarpunk-heists": { label: "Solarpunk heists", weight: 1.25 } },
  })

  it("adding a custom theme does not move any other tag's prior or learned weight", () => {
    const t2 = withTheme(taste)
    expect(referenceTagWeight(t2)).toBe(referenceTagWeight(taste))
    const s1 = buildFeatureSpace(taste, books)
    const s2 = buildFeatureSpace(t2, books)
    const p1 = priorFor(s1, taste)
    const p2 = priorFor(s2, t2)
    for (const n of s1.names) expect(p2.mean[s2.index[n]]).toBe(p1.mean[s1.index[n]])
    // The new tag is measured against the same reference: 1.25 vs the base mean.
    expect(p2.mean[s2.index["tag:solarpunk-heists"]]).toBeCloseTo(0.5 * (1.25 - referenceTagWeight(taste)), 12)
    const v1 = tagWeightView(build(books).post, taste)
    const v2 = tagWeightView(build(books, t2).post, t2)
    for (const k of Object.keys(v1)) expect(v2[k]).toEqual(v1[k])
  })

  it("is the base-vocabulary mean, or the neutral 1.0 with no base tag", () => {
    const ws = BASE_TAGS.filter((k) => k in taste.tag_weights).map((k) => taste.tag_weights[k].weight)
    expect(referenceTagWeight(taste)).toBeCloseTo(ws.reduce((s, w) => s + w, 0) / ws.length, 9)
    expect(referenceTagWeight({ ...taste, tag_weights: { custom: { label: "c", weight: 1.8 } } })).toBe(1)
  })
})

describe("fingerprint", () => {
  it("is saved, stable, and changes with observations, sliders and legacy pairs", () => {
    const m = build(books)
    const saved = savePosterior(m.post)
    expect(saved.fingerprint).toMatch(/^[0-9a-f]{8}$/)
    expect(saved.fingerprint).toBe(fingerprint(m))
    expect(build(books).post.fingerprint).toBe(saved.fingerprint)
    const rated = books.map((b, i) => (i === 0 ? { ...b, rating: 4, read_date: "2026-03-01" } : b))
    expect(build(rated).post.fingerprint).not.toBe(saved.fingerprint)
    const rerated = books.map((b, i) => (i === 0 ? { ...b, rating: 4.5, read_date: "2026-03-01" } : b))
    expect(build(rerated).post.fingerprint).not.toBe(build(rated).post.fingerprint)
    const k = Object.keys(taste.tag_weights)[0]
    const tuned = { ...taste, tag_weights: { ...taste.tag_weights, [k]: { ...taste.tag_weights[k], weight: 1.9 } } }
    expect(build(books, tuned).post.fingerprint).not.toBe(saved.fingerprint)
    expect(build(books, taste, { legacyPairs: [] }).post.fingerprint).not.toBe(saved.fingerprint)
  })
  it("canonical text uses integers (millionths) only, so JS and Python print it identically", () => {
    const text = fingerprintText(["bias"], { b: 1.1, a: -0.0000001 }, [], [])
    expect(text).toBe('["perihelion-model-v1",["bias"],[["a",0],["b",1100000]],[],[]]')
  })
})

describe("finishedSeries before a date", () => {
  it("counts only series books read strictly before the date", () => {
    const bs = [
      { id: "s1", title: "S1", author: "x", release_date: "", series: "Saga", reading_status: "read" as const, read_date: "2026-02-01" },
      { id: "s2", title: "S2", author: "x", release_date: "", series: "Saga", reading_status: "read" as const },
    ]
    expect([...(finishedSeries(bs).get("saga") ?? [])].sort()).toEqual(["s1", "s2"])
    expect([...(finishedSeries(bs, "2026-02-02").get("saga") ?? [])]).toEqual(["s1"])
    expect(finishedSeries(bs, "2026-02-01").get("saga")).toBeUndefined()
  })
})
