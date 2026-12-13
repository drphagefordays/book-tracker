import { describe, expect, it } from "vitest"
import fs from "node:fs"
import path from "node:path"
import type { AuthorsData, BookRecord, BooksData, TasteData } from "./types"
import { awardInfo } from "./honors"
import { scoreBooks } from "./scoring"
import { type Model, type Posterior, buildModel, predict } from "./model"
import { catalogHonor, hasCatalogPedigree, pickWildcard, wildcardRegard } from "./wildcard"

const data = (f: string) => JSON.parse(fs.readFileSync(path.join(__dirname, "../../data/fixtures/snapshot", f), "utf-8"))
const authors = (data("authors.json") as AuthorsData).authors
const taste = data("taste.json") as TasteData
const rawBooks = (data("books.json") as BooksData).books
const boostOf = (k: string) => awardInfo(k).boost
// Fixed dates: nothing here depends on the clock.
const TODAY = "2026-12-12"
const WEEK = "2026-W50"

const scored = (bs: BookRecord[]) => scoreBooks(bs, authors, taste, TODAY)
const real = (bs: BookRecord[] = rawBooks) => buildModel({ books: bs, authors, taste, awardBoostOf: boostOf, today: TODAY })

/** A hand-built model over tags a, b, c with a diagonal posterior. */
function synthetic(mean: Record<string, number>, variance: Record<string, number>, books: BookRecord[]) {
  const names = ["bias", "tag:a", "tag:b", "tag:c", "imprint"]
  const index: Record<string, number> = {}
  names.forEach((n, i) => (index[n] = i))
  const vec = (b: BookRecord) => {
    const x = names.map(() => 0)
    for (const t of b.tags ?? []) x[index[`tag:${t}`]] = 1
    return x
  }
  const priorVariance = names.map(() => 0.0625)
  const post: Posterior = {
    space: { names, index, tags: ["a", "b", "c"], embeddingDims: 0 },
    mean: names.map((n) => mean[n] ?? 0),
    cov: names.map((n, i) => names.map((_, j) => (i === j ? variance[n] ?? 0 : 0))),
    priorVariance,
    ratingMean: 3.8,
    ratingSum: 0,
    ratingCount: 0,
    asOf: TODAY,
    events: 0,
  }
  const vectors = new Map(books.map((b) => [b.id, vec(b)]))
  const model: Model = { post, vectors, observations: [], featuresOf: vec, sideVector: () => vec({} as BookRecord) }
  return model
}

const book = (id: string, tags: string[], extra: Partial<BookRecord> = {}): BookRecord => ({
  id,
  title: id,
  author: `Author ${id}`,
  release_date: "2027-01-01",
  tags,
  ...extra,
})

describe("pickWildcard (real catalogue)", () => {
  const books = scored(rawBooks)
  const m = real()

  it("is deterministic for a given week and data", () => {
    const a = pickWildcard(m, books, WEEK)
    const b = pickWildcard(real(), scored(rawBooks), WEEK)
    expect(a).not.toBeNull()
    expect(b!.book.id).toBe(a!.book.id)
    expect(b!.quality).toBe(a!.quality)
  })

  it("picks below your median, never from the top quartile, and each skip moves on", () => {
    const seen: string[] = []
    // The pool is the eligible, well-regarded books below the median (H10 gate).
    const eligibleBelow = books.filter(
      (b) => predict(m.post, m.vectors.get(b.id)!).utility < pickWildcard(m, books, WEEK)!.median && wildcardRegard(b) !== null
    )
    for (let i = 0; i < eligibleBelow.length; i++) {
      const p = pickWildcard(m, books, WEEK, seen)!
      expect(seen).not.toContain(p.book.id)
      expect(p.utility).toBeLessThan(p.median)
      expect(p.utility).toBeLessThan(p.bar)
      expect(p.quality).toBeGreaterThanOrEqual(0)
      expect(p.quality).toBeLessThan(0.5) // below the bar ⇒ P(u > bar) < ½
      expect(p.alignment).toBeGreaterThanOrEqual(-1)
      expect(p.alignment).toBeLessThanOrEqual(1)
      seen.push(p.book.id)
    }
    // Every candidate skipped: cycles back to the least recently skipped.
    expect(pickWildcard(m, books, WEEK, seen)!.book.id).toBe(seen[0])
    expect(pickWildcard(m, books, WEEK, [...seen, seen[0]])!.book.id).toBe(seen[1])
  })

  it("skipping moves to the next best by quality", () => {
    const first = pickWildcard(m, books, WEEK)!
    const second = pickWildcard(m, books, WEEK, [first.book.id])!
    expect(second.book.id).not.toBe(first.book.id)
    expect(second.quality).toBeLessThanOrEqual(first.quality + 0.01)
  })

  const exclusions: [string, Partial<BookRecord>][] = [
    ["read", { reading_status: "read" }],
    ["reading", { reading_status: "reading" }],
    ["dnf", { reading_status: "dnf" }],
    ["dismissed", { user_signal: "dismissed" }],
    ["cataloged", { is_cataloged: true }],
    ["muted", { tier: "muted" }],
  ]
  for (const [name, patch] of exclusions) {
    it(`never picks a ${name} book`, () => {
      const base = pickWildcard(m, books, WEEK)!
      const changed = books.map((b) => (b.id === base.book.id ? { ...b, ...patch } : b))
      const m2 = real(changed)
      const p = pickWildcard(m2, changed, WEEK)
      expect(p?.book.id).not.toBe(base.book.id)
      // Nor when asked to re-describe it.
      expect(pickWildcard(m2, changed, WEEK, [], base.book.id)).toBeNull()
    })
  }

  it("onlyId re-describes a kept pick even if it is no longer the argmax", () => {
    const first = pickWildcard(m, books, WEEK)!
    const other = pickWildcard(m, books, WEEK, [first.book.id])!
    const kept = pickWildcard(m, books, WEEK, [], other.book.id)!
    expect(kept.book.id).toBe(other.book.id)
    expect(kept.quality).toBe(other.quality)
    // Even an above-median book holds for the week once picked.
    const top = [...books].sort(
      (a, b) => predict(m.post, m.vectors.get(b.id)!).utility - predict(m.post, m.vectors.get(a.id)!).utility
    )[0]
    expect(pickWildcard(m, books, WEEK, [], top.id)!.book.id).toBe(top.id)
    // A skipped kept pick is not returned.
    expect(pickWildcard(m, books, WEEK, [other.book.id], other.book.id)).toBeNull()
  })

  it("explains itself", () => {
    const p = pickWildcard(m, books, WEEK, [], undefined, (t) => taste.tag_weights[t]?.label ?? t)!
    for (const t of p.outside) expect(taste.tag_weights[t]).toBeDefined()
    // With no events yet every tag is at its prior: the radar is unsure.
    expect(p.unsureAbout).not.toBeNull()
    expect(p.reasons.at(-1)).toBe(`The radar is unsure about ${taste.tag_weights[p.unsureAbout!].label}`)
    expect(p).not.toHaveProperty("learningBits")
  })

  it("picks a well-regarded book on main, and every skip stays in the regarded pool", () => {
    const first = pickWildcard(m, books, WEEK)!
    const below = books.filter((b) => predict(m.post, m.vectors.get(b.id)!).utility < first.median)
    const regarded = below.filter((b) => wildcardRegard(b) !== null)
    expect(regarded.length).toBeGreaterThan(0)
    const seen: string[] = []
    for (let i = 0; i < regarded.length + 2; i++) {
      const p = pickWildcard(m, books, WEEK, seen)!
      expect(p.wellRegarded).toBe(true)
      expect(wildcardRegard(p.book)).not.toBeNull()
      seen.push(p.book.id)
    }
  })
})

describe("pickWildcard (rule)", () => {
  // Means: lo1, lo2 = −0.2 (below median), hi* = +0.5 (median and q75).
  const books = [
    book("lo-certain", ["b"]),
    book("lo-uncertain", ["a"]),
    book("hi1", ["c"]),
    book("hi2", ["c"]),
    book("hi3", ["c"]),
  ]
  const model = synthetic({ "tag:a": -0.2, "tag:b": -0.2, "tag:c": 0.5 }, { "tag:a": 0.25, "tag:b": 0.01, "tag:c": 0.01 }, books)

  it("prefers an uncertain below-median book over a certain one with the same mean", () => {
    for (const w of ["2026-W01", "2026-W20", WEEK]) {
      const p = pickWildcard(model, books, w)!
      expect(p.book.id).toBe("lo-uncertain")
      expect(p.outside).toEqual(["a"])
      expect(p.alignment).toBeLessThan(0)
    }
    expect(pickWildcard(model, books, WEEK, ["lo-uncertain"])!.book.id).toBe("lo-certain")
  })

  it("never picks a top-quartile-mean book, even a very uncertain one", () => {
    const wild = synthetic({ "tag:a": -0.2, "tag:c": 0.5 }, { "tag:a": 0.01, "tag:c": 4 }, books)
    for (const w of ["2026-W01", "2026-W02", "2026-W03"]) {
      expect(["lo-certain", "lo-uncertain"]).toContain(pickWildcard(wild, books, w)!.book.id)
    }
  })

  it("rotates exact ties by week, stably within a week", () => {
    const twins = Array.from({ length: 6 }, (_, i) => book(`twin${i}`, ["a"]))
    const all = [...twins, book("hi1", ["c"]), book("hi2", ["c"]), book("hi3", ["c"]), book("hi4", ["c"]), book("hi5", ["c"]), book("hi6", ["c"]), book("hi7", ["c"])]
    const tm = synthetic({ "tag:a": -0.2, "tag:c": 0.5 }, { "tag:a": 0.25 }, all)
    const picks = new Set<string>()
    for (let i = 1; i <= 12; i++) {
      const w = `2026-W${String(i).padStart(2, "0")}`
      const p = pickWildcard(tm, all, w)!.book.id
      expect(pickWildcard(tm, all, w)!.book.id).toBe(p)
      picks.add(p)
    }
    expect(picks.size).toBeGreaterThan(1)
  })

  it("returns null with fewer than 3 books", () => {
    expect(pickWildcard(model, books.slice(0, 2), WEEK)).toBeNull()
  })

  it("returns null when nothing eligible is below the median", () => {
    const flat = books.map((b) => ({ ...b, tags: ["c"] }))
    const same = synthetic({ "tag:c": 0.5 }, { "tag:c": 0.1 }, flat)
    expect(pickWildcard(same, flat, WEEK)).toBeNull()
    const readLows = books.map((b) => (b.id.startsWith("lo") ? { ...b, reading_status: "read" as const } : b))
    expect(pickWildcard(model, readLows, WEEK)).toBeNull()
  })
})

describe("well-regarded gate (H10)", () => {
  const hi = [book("hi1", ["c"]), book("hi2", ["c"]), book("hi3", ["c"])]
  const vars = { "tag:a": 0.25, "tag:b": 0.01 }
  const means = { "tag:a": -0.2, "tag:b": -0.2, "tag:c": 0.5 }

  it("prefers a regarded below-median book over a higher-quality unregarded one", () => {
    const books = [book("lo-uncertain", ["a"]), book("lo-pedigree", ["b"], { awards: ["Hugo"] }), ...hi]
    const model = synthetic(means, vars, books)
    for (const w of ["2026-W01", "2026-W20", WEEK]) {
      const p = pickWildcard(model, books, w)!
      expect(p.book.id).toBe("lo-pedigree")
      expect(p.wellRegarded).toBe(true)
      expect(p.regard).toBe("pedigree")
      expect(p.reasons).toContain("Award-winning author")
    }
    // Skipping the only regarded book cycles back to it instead of showing an unregarded one.
    expect(pickWildcard(model, books, WEEK, ["lo-pedigree"])!.book.id).toBe("lo-pedigree")
  })

  it("falls back to the whole below-median pool when nothing qualifies", () => {
    const books = [
      book("lo-uncertain", ["a"], { awards: ["Some Local Prize"] }),
      book("lo-certain", ["b"], { honors: [{ award: "hugo", result: "nominated", stage: "longlist" }] }),
      ...hi,
    ]
    const model = synthetic(means, vars, books)
    const p = pickWildcard(model, books, WEEK)!
    expect(p.book.id).toBe("lo-uncertain") // quality decides, as before the gate
    expect(p.wellRegarded).toBe(false)
    expect(p.regard).toBeNull()
    expect(p.reasons).not.toContain("Award-winning author")
    expect(pickWildcard(model, books, WEEK, ["lo-uncertain"])!.book.id).toBe("lo-certain")
  })

  it("onlyId still holds a kept pick that is not regarded, labelled honestly", () => {
    const books = [book("lo-uncertain", ["a"]), book("lo-pedigree", ["b"], { awards: ["Nebula"] }), ...hi]
    const model = synthetic(means, vars, books)
    const kept = pickWildcard(model, books, WEEK, [], "lo-uncertain")!
    expect(kept.book.id).toBe("lo-uncertain")
    expect(kept.wellRegarded).toBe(false)
  })
})

describe("award reasons use the catalogue (H10)", () => {
  const reasonsOf = (extra: Partial<BookRecord>) => {
    const books = [book("x", ["a"], extra), book("y", ["c"]), book("z", ["c"])]
    const model = synthetic({ "tag:a": -0.2, "tag:c": 0.5 }, { "tag:a": 0.25 }, books)
    return pickWildcard(model, books, WEEK, [], "x")!.reasons
  }

  it("'Award-winning author' only for a catalogued award", () => {
    expect(reasonsOf({ awards: ["Hugo"] })).toContain("Award-winning author")
    expect(reasonsOf({ awards: ["Arthur C. Clarke"] })).toContain("Award-winning author")
    expect(reasonsOf({ awards: ["Campbell Memorial"] })).toContain("Award-winning author")
    expect(reasonsOf({ awards: ["Tiptree"] })).not.toContain("Award-winning author")
    expect(reasonsOf({ awards: ["Hugoesque"] })).not.toContain("Award-winning author") // word match, not substring
    expect(hasCatalogPedigree(book("q", [], { awards: [] }))).toBe(false)
  })

  it("'Award winner' only for a catalogued win", () => {
    expect(reasonsOf({ honors: [{ award: "clarke", result: "won" }] })).toContain("Award winner")
    const unknown = reasonsOf({ honors: [{ award: "made-up-prize", result: "won" }] })
    expect(unknown).not.toContain("Award winner")
    expect(unknown).not.toContain("Award nominee")
  })

  it("'Award nominee' only for catalogued nominations at shortlist or later", () => {
    const nom = (stage?: "finalist" | "shortlist" | "longlist", award = "hugo") =>
      reasonsOf({ honors: [{ award, result: "nominated", ...(stage ? { stage } : {}) }] })
    expect(nom("finalist")).toContain("Award nominee")
    expect(nom("shortlist")).toContain("Award nominee")
    expect(nom("longlist")).not.toContain("Award nominee")
    expect(nom(undefined)).toContain("Award nominee") // Hugo's default_stage is finalist
    expect(nom("shortlist", "made-up-prize")).not.toContain("Award nominee")
    // A win beats a nomination; longlist + win still says winner.
    expect(
      catalogHonor(book("w", [], { honors: [{ award: "bsfa", result: "nominated", stage: "longlist" }, { award: "bsfa", result: "won" }] }))
    ).toBe("won")
    expect(catalogHonor(book("l", [], { honors: [{ award: "bsfa", result: "nominated", stage: "longlist" }] }))).toBeNull()
  })

  it("wildcardRegard ranks own honors above pedigree", () => {
    expect(wildcardRegard(book("a", [], { awards: ["Hugo"], honors: [{ award: "nebula", result: "nominated", stage: "finalist" }] }))).toBe("shortlist")
    expect(wildcardRegard(book("b", [], { awards: ["Hugo"] }))).toBe("pedigree")
    expect(wildcardRegard(book("c", []))).toBeNull()
  })
})
