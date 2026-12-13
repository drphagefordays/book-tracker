import { describe, expect, it } from "vitest"
import fs from "node:fs"
import path from "node:path"
import type { AuthorsData, BookRecord, BooksData, TasteData } from "../types"
import { awardInfo } from "../honors"
import {
  buildModel,
  cholesky,
  contributions,
  deriveObservations,
  greedyBatch,
  normCdf,
  predict,
  sliderWeights,
  tagWeightView,
  truncatedMoments,
  updateLinear,
} from "./index"

const data = (f: string) =>
  JSON.parse(fs.readFileSync(path.join(__dirname, "../../../data/fixtures/snapshot", f), "utf-8"))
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
    // Compare expected stars r̄ + μᵀx (utility alone is relative to r̄, which moves too).
    const stars = (m: ReturnType<typeof model>) => m.post.ratingMean + predict(m.post, m.vectors.get(sibling.id)!).utility
    const base = stars(model(books))
    const up = model(books.map((b) => (b.id === target.id ? { ...b, rating: 5, reading_status: "read" as const } : b)))
    const down = model(books.map((b) => (b.id === target.id ? { ...b, rating: 1, reading_status: "read" as const } : b)))
    expect(stars(up)).toBeGreaterThan(base)
    expect(stars(down)).toBeLessThan(base)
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

describe("numerical stability", () => {
  it("one-sided truncation stays accurate deep in the tail", () => {
    for (const a of [5, 9.99, 10, 40, 1e3, 1e6]) {
      const t = truncatedMoments(0, 1, a, Infinity)
      // Mills-ratio asymptotics: mean ≈ a + 1/a, variance ≈ 1/a².
      expect(t.mean).toBeGreaterThan(a)
      expect(Math.abs(t.mean - (a + 1 / a - 2 / a ** 3)) / a).toBeLessThan(1e-3)
      // Variance is floored at MIN_VAR_FRACTION (1e-9) past a ≈ 3·10⁴ sds.
      if (a <= 1e3) expect(Math.abs(t.variance * a * a - 1)).toBeLessThan(a >= 10 ? 0.07 : 0.3)
      else expect(t.variance).toBe(1e-9)
      const mirror = truncatedMoments(0, 1, -Infinity, -a)
      expect(mirror.mean).toBeCloseTo(-t.mean, 9)
      expect(mirror.variance).toBeCloseTo(t.variance, 12)
    }
  })
  it("two-sided truncation in a far tail has no cancellation", () => {
    const t = truncatedMoments(0, 1, 30, 30.5)
    expect(t.mean).toBeGreaterThan(30)
    expect(t.mean).toBeLessThan(30.1)
    const far = truncatedMoments(-50, 1, -0.25, 0.35) // interval 50 sds above the mean
    expect(Number.isFinite(far.mean) && Number.isFinite(far.variance)).toBe(true)
    expect(far.mean).toBeGreaterThan(-0.25)
    expect(far.mean).toBeLessThan(-0.2)
  })
  it("a wildly surprising observation moves the posterior without NaN and keeps Σ symmetric PD", () => {
    const m = model(books)
    const x = m.vectors.get(books[0].id)!
    const post = m.post
    for (let i = 0; i < 300; i++) {
      updateLinear(post, x, 0.05, -Infinity, -40) // "dislike" at -40★, far outside the prior
      updateLinear(post, x, 0.05, 40, Infinity)
    }
    const n = post.cov.length
    for (let i = 0; i < n; i++) {
      expect(Number.isFinite(post.mean[i])).toBe(true)
      for (let j = 0; j < n; j++) expect(post.cov[i][j]).toBe(post.cov[j][i])
    }
    const L = cholesky(post.cov)
    for (let i = 0; i < n; i++) expect(L[i][i]).toBeGreaterThan(1e-7)
    expect(predict(post, x).utilityVar).toBeGreaterThan(0)
  })
})

describe("observation rules", () => {
  const b0 = books[0]
  const withLog = (patch: Partial<BookRecord>, log: TasteData["feedback_history"]) =>
    deriveObservations(
      books.map((b) => (b.id === b0.id ? { ...b, user_signal: undefined, rating: undefined, reading_status: undefined, ...patch } : b)),
      { ...taste, feedback_history: log }
    ).filter((o) => "bookId" in o && o.bookId === b0.id)

  it("an outcome supersedes pre-read reactions", () => {
    const log = [{ date: "2026-05-01", action: "calibrate-must", target: b0.title, book_id: b0.id }]
    expect(withLog({ user_signal: "liked", rating: 4.5, read_date: "2026-06-01" }, log).map((o) => o.kind)).toEqual(["rating"])
    expect(withLog({ user_signal: "dismissed", reading_status: "dnf" }, log).map((o) => o.kind)).toEqual(["dnf"])
  })
  it("the newer of a calibration answer and a boost decides the kind", () => {
    const must = { date: "2026-05-01", action: "calibrate-must", target: b0.title, book_id: b0.id }
    const boost = { date: "2026-05-01", action: "boost", target: b0.title, book_id: b0.id }
    // Same day: the entry nearer the front of the log is newer.
    expect(withLog({ user_signal: "liked" }, [boost, must])[0].kind).toBe("boost")
    expect(withLog({ user_signal: "liked" }, [must, boost])[0]).toMatchObject({ kind: "triage", choice: "must" })
  })
  it("a legacy A/B entry is pinned by its soften entry", () => {
    const pairs = [
      { a: { title: "X", tags: ["hard-sf"] }, b: { title: "Y", tags: ["cozy-humanist-sf"] } },
      { a: { title: "X", tags: ["hard-sf"] }, b: { title: "Z", tags: ["space-opera"] } },
    ]
    const log = [
      { date: "2026-05-01", action: "matchup-soften", target: "Z" },
      { date: "2026-05-01", action: "matchup", target: "X" },
    ]
    const obs = deriveObservations([], { ...taste, feedback_history: log }, pairs)
    expect(obs).toHaveLength(1)
    expect(obs[0]).toMatchObject({ kind: "pair", winner: "a", b: { title: "Z" } })
  })
  it("legacy event nudges are removed from the prior; slider tunes are kept", () => {
    const t: TasteData = {
      ...taste,
      tag_weights: { ...taste.tag_weights, "hard-sf": { ...taste.tag_weights["hard-sf"], weight: 1.62 } },
      feedback_history: [
        { date: "2026-05-02", action: "tune", target: "hard-sf", deltas: { "hard-sf": 0.1 } },
        { date: "2026-05-01", action: "rate", target: "x", deltas: { "hard-sf": 0.12 } },
      ],
    }
    expect(sliderWeights(t)["hard-sf"]).toBeCloseTo(1.5, 9)
  })
})

describe("J14: correlated tag prior (co-occurrence kernel)", () => {
  const T = Object.keys(taste.tag_weights)
  const [a, b, c] = [T[0], T[1], T[2]]
  const mk = (id: string, tags: string[], extra: Partial<BookRecord> = {}): BookRecord => ({
    id,
    title: id,
    author: `Author ${id}`,
    release_date: "2027-01-01",
    tags,
    ...extra,
  })
  // a and b often together; c always alone.
  const base: BookRecord[] = [
    mk("ab1", [a, b]),
    mk("ab2", [b, a]),
    mk("ab3", [a, b]),
    mk("c1", [c]),
    mk("c2", [c]),
    mk("b-only", [b]),
    mk("c-only", [c]),
    mk("a-only", [a]),
  ]
  const build = (bs: BookRecord[]) => buildModel({ books: bs, authors: [], taste, awardBoostOf: boostOf, today: "2026-12-13" })

  it("keeps each tag's prior variance, links co-occurring tags, leaves others independent, and is PSD", () => {
    const m = build(base)
    const i = (t: string) => m.post.space.index[`tag:${t}`]
    expect(m.post.cov[i(a)][i(a)]).toBeCloseTo(m.post.priorVariance[i(a)], 12)
    expect(m.post.cov[i(a)][i(b)]).toBeGreaterThan(0)
    expect(m.post.cov[i(a)][i(c)]).toBe(0)
    expect(() => cholesky(m.post.cov)).not.toThrow()
    expect(Number.isFinite(m.post.priorTagLogDet!)).toBe(true)
  })

  it("a rating on a book tagged only a lifts the unrated b-only book (borrowed strength), not c-only", () => {
    const before = build(base)
    const after = build(base.map((x) => (x.id === "a-only" ? { ...x, reading_status: "read" as const, rating: 5 } : x)))
    // Expected stars, so the shared bias/r̄ shift cancels in the comparison.
    const stars = (m: typeof before, id: string) => predict(m.post, m.vectors.get(id)!).rating
    const dB = stars(after, "b-only") - stars(before, "b-only")
    const dC = stars(after, "c-only") - stars(before, "c-only")
    expect(dB - dC).toBeGreaterThan(0.01)
  })
})

describe("J7: per-author feature", () => {
  const T = Object.keys(taste.tag_weights)
  const mk = (id: string, author: string, extra: Partial<BookRecord> = {}): BookRecord => ({
    id,
    title: id,
    author,
    release_date: "2027-01-01",
    tags: [T[0]],
    ...extra,
  })
  const bs = [
    mk("a1", "Ann Able", { reading_status: "read", rating: 5 }),
    mk("a2", "Ann Able", { reading_status: "read", rating: 5 }),
    mk("a3", "Ann Able"),
    mk("b1", "Bo Bland", { reading_status: "read", rating: 2.5 }),
    mk("b2", "Bo Bland", { reading_status: "read", rating: 2.5 }),
    mk("b3", "Bo Bland"),
    mk("solo", "Cy Solo"),
  ]
  const m = buildModel({ books: bs, authors: [], taste, awardBoostOf: boostOf, today: "2026-12-13" })

  it("gives authors with ≥ 2 books a feature, not single-book authors", () => {
    expect(m.post.space.index["author:ann-able"]).toBeDefined()
    expect(m.post.space.index["author:cy-solo"]).toBeUndefined()
  })

  it("separates two authors in the same genre by their own ratings", () => {
    const r = (id: string) => predict(m.post, m.vectors.get(id)!).rating
    expect(r("a3") - r("b3")).toBeGreaterThan(0.5)
  })
})
