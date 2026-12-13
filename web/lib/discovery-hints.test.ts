import { describe, expect, it } from "vitest"
import type { BookRecord } from "./types"
import type { Posterior } from "./model"
import { NO_HINTS, compareByHints, forStretch, parseDiscoveryHints, queryCosine } from "./discovery-hints"
import { rankForYou, type DiscoveryModel } from "./discovery"

const book = (id: string, embedding?: number[]): BookRecord => ({
  id,
  author: "A",
  title: id,
  release_date: "2027-01-01",
  ...(embedding ? { embedding } : {}),
})

const candidates = {
  books: [
    { id: "c", score: 0.3, rank: 1 },
    { id: "a", score: 0.2, rank: 2 },
    { id: 7 },
    "junk",
  ],
}
const query = { basis_id: "abc123", embedding: [1, 0] }

describe("parseDiscoveryHints", () => {
  it("reads candidate ranks and drops malformed rows", () => {
    const h = parseDiscoveryHints(candidates, undefined, undefined)
    expect(h.candidateRank).toEqual({ c: 1, a: 2 })
    expect(h.tasteQuery).toBeNull()
  })

  it("uses the taste query only when its basis matches the books' basis", () => {
    expect(parseDiscoveryHints(undefined, query, "abc123").tasteQuery).toEqual([1, 0])
    expect(parseDiscoveryHints(undefined, query, "zzz999").tasteQuery).toBeNull()
    expect(parseDiscoveryHints(undefined, query, undefined).tasteQuery).toBeNull()
    expect(parseDiscoveryHints(undefined, { basis_id: "abc123", embedding: [1, "x"] }, "abc123").tasteQuery).toBeNull()
  })

  it("is empty for missing files", () => {
    expect(parseDiscoveryHints(undefined, undefined, undefined)).toEqual(NO_HINTS)
    expect(parseDiscoveryHints(null, 3, "x")).toEqual(NO_HINTS)
  })
})

describe("queryCosine", () => {
  it("is the cosine, or null when missing or of another length", () => {
    expect(queryCosine(book("x", [2, 0]), [1, 0])).toBeCloseTo(1)
    expect(queryCosine(book("x", [0, 3]), [1, 0])).toBeCloseTo(0)
    expect(queryCosine(book("x", [1, 0, 0]), [1, 0])).toBeNull()
    expect(queryCosine(book("x"), [1, 0])).toBeNull()
    expect(queryCosine(book("x", [1, 0]), null)).toBeNull()
  })
})

describe("compareByHints", () => {
  const hints = parseDiscoveryHints(candidates, query, "abc123")
  const cmp = compareByHints(hints)

  it("orders by candidate rank, unranked last", () => {
    const sorted = [book("z"), book("a"), book("c")].sort(cmp).map((b) => b.id)
    expect(sorted).toEqual(["c", "a", "z"])
  })

  it("then by taste-query cosine, missing embedding last", () => {
    const sorted = [book("p"), book("q", [0, 1]), book("r", [1, 0.1])].sort(cmp).map((b) => b.id)
    expect(sorted).toEqual(["r", "q", "p"])
  })

  it("returns 0 when the hints say nothing", () => {
    expect(compareByHints(NO_HINTS)(book("a"), book("b"))).toBe(0)
  })
})

describe("rankForYou with hints", () => {
  // Two features; "tie1"/"tie2" are identical to the model, "best" is better.
  const names = ["bias", "tag:x"]
  const post: Posterior = {
    space: { names, index: { bias: 0, "tag:x": 1 }, tags: ["x"], embeddingDims: 0 },
    mean: [0, 0.5],
    cov: [
      [0.04, 0],
      [0, 0.04],
    ],
    priorVariance: [0.04, 0.04],
    ratingMean: 3.8,
    ratingSum: 0,
    ratingCount: 0,
    asOf: "2026-12-12",
    events: 0,
  }
  const vecs: Record<string, number[]> = { best: [1, 1], tie1: [1, 0], tie2: [1, 0] }
  const model: DiscoveryModel = {
    post,
    vectors: new Map(Object.entries(vecs)),
    featuresOf: (b) => vecs[b.id],
  }
  const books = [book("tie1"), book("tie2"), book("best")]

  it("breaks model ties only, never overriding the model", () => {
    const plain = rankForYou(model, books, { authors: [] }).map((r) => r.book.id)
    expect(plain).toEqual(["best", "tie1", "tie2"])
    const hints = parseDiscoveryHints({ books: [{ id: "tie2", rank: 1 }, { id: "best", rank: 9 }] }, undefined, undefined)
    const hinted = rankForYou(model, books, { authors: [], hints }).map((r) => r.book.id)
    expect(hinted).toEqual(["best", "tie2", "tie1"])
  })
})

describe("stretch neighbours (J10)", () => {
  it("parses candidates.json stretch ranks and puts them ahead of PPR ranks in the stretch lane", () => {
    const h = parseDiscoveryHints(
      { books: [{ id: "p1", rank: 1 }, { id: "s2", rank: 2 }], stretch: { books: [{ id: "s1", rank: 1 }, { id: "s2", rank: 2 }, 7] } },
      null,
      undefined
    )
    expect(h.stretchRank).toEqual({ s1: 1, s2: 2 })
    const st = forStretch(h)
    expect(st.candidateRank.s1).toBe(1)
    expect(st.candidateRank.s2).toBe(2)
    expect(st.candidateRank.p1).toBeGreaterThan(2)
    const cmp = compareByHints(st)
    const b = (id: string) => ({ id }) as BookRecord
    expect(cmp(b("s1"), b("p1"))).toBe(-1)
    expect(forStretch(NO_HINTS).candidateRank).toEqual({})
  })
})
