import { describe, expect, it } from "vitest"
import fs from "node:fs"
import path from "node:path"
import type { AuthorsData, BookRecord, BooksData, TasteData } from "../types"
import { awardInfo } from "../honors"
import { buildModel, predict, tagWeightView, contributions, truncatedMoments, normCdf, greedyBatch } from "./index"

const data = (f: string) =>
  JSON.parse(fs.readFileSync(path.join(__dirname, "../../../data", f), "utf-8"))
const authors = (data("authors.json") as AuthorsData).authors
const taste = data("taste.json") as TasteData
const books = (data("books.json") as BooksData).books
const boostOf = (k: string) => awardInfo(k).boost

function model(bs: BookRecord[], t: TasteData = taste) {
  return buildModel({ books: bs, authors, taste: t, awardBoostOf: boostOf, today: "2026-12-12" })
}

describe("math", () => {
  it("normCdf is accurate", () => {
    expect(normCdf(0)).toBeCloseTo(0.5, 7)
    expect(normCdf(1.96)).toBeCloseTo(0.975, 4)
    expect(normCdf(-6)).toBeGreaterThan(0)
  })
  it("truncated moments match known values", () => {
    const t = truncatedMoments(0, 1, 0, Infinity)
    expect(t.mean).toBeCloseTo(Math.sqrt(2 / Math.PI), 6)
    expect(t.variance).toBeCloseTo(1 - 2 / Math.PI, 6)
  })
})

describe("preference model", () => {
  it("prior-only predictions follow the slider weights and tiers", () => {
    const m = model(books)
    const preds = books.map((b) => ({ b, p: predict(m.post, m.vectors.get(b.id)!) }))
    for (const { p } of preds) {
      expect(p.pLike).toBeGreaterThan(0)
      expect(p.pLike).toBeLessThan(1)
    }
    const view = tagWeightView(m.post, taste)
    expect(view["hard-sf"].weight).toBeCloseTo(taste.tag_weights["hard-sf"].weight, 2)
  })

  it("a 5★ rating raises similar books and a 1★ lowers them", () => {
    const target = books[0]
    const sibling = books.find((b) => b.id !== target.id && (b.tags ?? [])[0] === (target.tags ?? [])[0])!
    const base = predict(model(books).post, model(books).vectors.get(sibling.id)!).utility
    const up = model(books.map((b) => (b.id === target.id ? { ...b, rating: 5, reading_status: "read" as const } : b)))
    const down = model(books.map((b) => (b.id === target.id ? { ...b, rating: 1, reading_status: "read" as const } : b)))
    expect(predict(up.post, up.vectors.get(sibling.id)!).utility).toBeGreaterThan(base)
    expect(predict(down.post, down.vectors.get(sibling.id)!).utility).toBeLessThan(base)
  })

  it("repeating the same A/B answer has diminishing effect (B4)", () => {
    const pair = { a: { title: "A", tags: ["hard-sf"] }, b: { title: "B", tags: ["cozy-humanist-sf"] }, winner: "a" as const }
    const withN = (n: number) =>
      model(books, {
        ...taste,
        feedback_history: Array.from({ length: n }, (_, i) => ({
          date: `2026-12-${String(i + 1).padStart(2, "0")}`,
          action: "matchup",
          target: "A",
          pair,
        })),
      })
    const w = (n: number) => tagWeightView(withN(n).post, taste)["hard-sf"].weight
    const d1 = w(1) - w(0)
    const d5 = w(5) - w(4)
    expect(d1).toBeGreaterThan(0)
    expect(d5).toBeLessThan(d1)
  })

  it("uncertainty shrinks with evidence and grows with time", () => {
    const b = books[0]
    const rated = books.map((x) => (x.id === b.id ? { ...x, rating: 4, read_date: "2026-01-01", reading_status: "read" as const } : x))
    const now = buildModel({ books: rated, authors, taste, awardBoostOf: boostOf, today: "2026-01-01" })
    const later = buildModel({ books: rated, authors, taste, awardBoostOf: boostOf, today: "2027-12-31" })
    const x = now.vectors.get(b.id)!
    expect(predict(later.post, x).utilityVar).toBeGreaterThan(predict(now.post, x).utilityVar)
  })

  it("contributions sum to the utility", () => {
    const m = model(books)
    const x = m.vectors.get(books[1].id)!
    const c = contributions(m.post, x)
    const total = Object.values(c).reduce((s, v) => s + v, 0)
    expect(total).toBeCloseTo(predict(m.post, x).utility, 9)
  })

  it("greedy batch prefers uncertain questions and does not repeat", () => {
    const m = model(books)
    const qs = books.map((b) => ({ item: b.id, a: m.vectors.get(b.id)!, offset: 0, s: 0.9 }))
    const batch = greedyBatch(m.post, qs, 3)
    expect(new Set(batch.map((x) => x.item)).size).toBe(3)
    expect(batch[0].bits).toBeGreaterThanOrEqual(batch[2].bits)
  })
})
