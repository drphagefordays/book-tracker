import { describe, expect, it } from "vitest"
import fs from "node:fs"
import path from "node:path"
import type { Author, AuthorsData, BookRecord, BooksData, TasteData, ThemesData } from "./types"
import { awardInfo } from "./honors"
import { buildModel, predict, type Model, type Posterior } from "./model"
import {
  buildList,
  calibratedOrder,
  explorePositions,
  exploreSlots,
  frontierElements,
  frontierSlots,
  idsSlots,
  isCandidate,
  isConfidentDislike,
  screenScouted,
  listCalibration,
  listMetrics,
  retiredGenres,
  rankForYou,
  stretchList,
  stretchTarget,
  type DiscoveryModel,
} from "./discovery"
import { bookSimilarity, nearestNeighbours } from "./similarity"

const data = (f: string) => JSON.parse(fs.readFileSync(path.join(__dirname, "../../data/fixtures/snapshot", f), "utf-8"))
const authors = (data("authors.json") as AuthorsData).authors
const taste = data("taste.json") as TasteData
const books = (data("books.json") as BooksData).books
const boostOf = (k: string) => awardInfo(k).boost
// Fixed "today" so nothing depends on the clock.
const TODAY = "2026-12-12"

const realModel = (bs: BookRecord[] = books, t: TasteData = taste) =>
  buildModel({ books: bs, authors, taste: t, awardBoostOf: boostOf, today: TODAY })

const book = (id: string, extra: Partial<BookRecord> = {}): BookRecord => ({
  id,
  author: `Author ${id}`,
  title: `Title ${id}`,
  release_date: "2027-01-01",
  ...extra,
})

/** A hand-built model over named features, for controlled mean/variance. */
function syntheticModel(names: string[], mean: number[], variance: number[], vectors: Record<string, number[]>): DiscoveryModel {
  const index: Record<string, number> = {}
  names.forEach((n, i) => (index[n] = i))
  const post: Posterior = {
    space: { names, index, tags: [], embeddingDims: 0 },
    mean,
    cov: variance.map((v, i) => variance.map((_, j) => (i === j ? v : 0))),
    priorVariance: variance,
    ratingMean: 3.8,
    ratingSum: 0,
    ratingCount: 0,
    asOf: TODAY,
    events: 0,
  }
  const vecs = new Map(Object.entries(vectors))
  return { post, vectors: vecs, featuresOf: (b) => vecs.get(b.id)! } satisfies Pick<Model, "post" | "vectors" | "featuresOf">
}

describe("isCandidate", () => {
  const muted: Author = { id: "mute", name: "Mute", tier: "muted", affinity: 0, tags: [] }
  it("excludes read, reading, dnf, rated, dismissed, cataloged and muted", () => {
    expect(isCandidate(book("a"), [])).toBe(true)
    expect(isCandidate(book("a", { reading_status: "want" }), [])).toBe(true)
    for (const s of ["read", "reading", "dnf"] as const) expect(isCandidate(book("a", { reading_status: s }), [])).toBe(false)
    expect(isCandidate(book("a", { rating: 4 }), [])).toBe(false)
    expect(isCandidate(book("a", { user_signal: "dismissed" }), [])).toBe(false)
    expect(isCandidate(book("a", { is_cataloged: true }), [])).toBe(false)
    expect(isCandidate(book("a", { author: "Mute", author_id: "mute" }), [muted])).toBe(false)
    expect(isCandidate(book("a", { tier: "muted" }), [])).toBe(false)
  })
})

describe("similarity", () => {
  // The pre-embedding implementation, kept here as the reference.
  const oldVector = (b: BookRecord) => {
    const v: Record<string, number> = {}
    ;(b.tags ?? []).forEach((t, i) => (v[t] = Math.max(v[t] ?? 0, 0.8 ** i)))
    const a = authors.find((x) => x.id === (b.author_id ?? "") || x.name.toLowerCase() === b.author.toLowerCase())
    for (const t of a?.tags ?? []) v[t] = (v[t] ?? 0) + 0.35
    return v
  }
  const oldCos = (a: Record<string, number>, b: Record<string, number>) => {
    let d = 0
    for (const k in a) if (k in b) d += a[k] * b[k]
    const n = (v: Record<string, number>) => Math.sqrt(Object.values(v).reduce((s, x) => s + x * x, 0))
    return n(a) * n(b) === 0 ? 0 : d / (n(a) * n(b))
  }

  it("without embeddings or tag_probs matches the old tag cosine", () => {
    for (const a of books.slice(0, 8)) for (const b of books) {
      expect(bookSimilarity(a, b, authors)).toBeCloseTo(oldCos(oldVector(a), oldVector(b)), 12)
    }
    const nn = nearestNeighbours(books[0], books, authors)
    expect(nn.length).toBeGreaterThan(0)
    for (const n of nn) expect(n.similarity).toBeCloseTo(oldCos(oldVector(books[0]), oldVector(n.book)), 12)
  })

  it("embeddings separate books whose tags tie", () => {
    const tags = ["hard-sf", "space-opera"]
    const target = book("t", { tags, embedding: [1, 0, 0, 0] })
    const twin = book("z-twin", { tags, embedding: [0.95, 0.3, 0, 0] })
    const opposite = book("a-opposite", { tags, embedding: [-1, 0, 0, 0] })
    const plain = book("m-plain", { tags })
    const nn = nearestNeighbours(target, [opposite, twin, plain], [], 7, -1)
    // Tag-only, all three tie at 1 and sort by id (opposite first); with embeddings:
    expect(nn.map((n) => n.book.id)).toEqual(["m-plain", "z-twin", "a-opposite"])
    expect(nn[2].similarity).toBeCloseTo(0, 9) // ½·1 + ½·(−1)
    expect(nn[1].similarity).toBeGreaterThan(0.9)
    // Default threshold drops the opposite synopsis.
    expect(nearestNeighbours(target, [opposite, twin], []).map((n) => n.book.id)).toEqual(["z-twin"])
    // Same output shape as before.
    expect(Object.keys(nn[0]).sort()).toEqual(["book", "shared", "similarity"])
    expect(nn[0].shared).toEqual(tags)
  })

  it("mismatched embedding lengths fall back to tags", () => {
    const a = book("a", { tags: ["hard-sf"], embedding: [1, 0] })
    const b = book("b", { tags: ["hard-sf"], embedding: [-1, 0, 0] })
    expect(bookSimilarity(a, b, [])).toBeCloseTo(1, 12)
  })
})

describe("rankForYou", () => {
  it("orders candidates by expected rating and explains in words", () => {
    const withWin = books.map((b, i) =>
      i === 0 ? { ...b, honors: [{ award: "clarke", result: "won" as const, year: 2026 }] } : b
    )
    const m = realModel(withWin)
    const r = rankForYou(m, withWin, { authors, taste })
    expect(r.length).toBe(withWin.filter((b) => isCandidate(b, authors)).length)
    for (let i = 1; i < r.length; i++) expect(r[i - 1].prediction.utility).toBeGreaterThanOrEqual(r[i].prediction.utility)
    const top = r[0]
    expect(top.prediction.rating).toBeGreaterThan(0)
    expect(top.explanation.length).toBeGreaterThan(0)
    const clarke = r.find((x) => x.book.id === withWin[0].id)!
    expect(clarke.explanation).toContain("Clarke winner")
    const hard = r.find((x) => (x.book.tags ?? [])[0] === "hard-sf")!
    expect(hard.explanation).toContain("Hard Science Fiction you rate highly")
  })

  it("candidatesOnly: false sorts everything", () => {
    const bs = books.map((b, i) => (i < 3 ? { ...b, reading_status: "read" as const } : b))
    const m = realModel(bs)
    expect(rankForYou(m, bs, { authors, candidatesOnly: false }).length).toBe(bs.length)
    expect(rankForYou(m, bs, { authors }).length).toBe(bs.length - 3)
  })
})

describe("exploreSlots (Thompson sampling)", () => {
  it("is deterministic per week, independent of input order, and excludes the exploit list", () => {
    const m = realModel()
    const a = exploreSlots(m, books, "2026-W50", 3, { authors })
    const b = exploreSlots(m, [...books].reverse(), "2026-W50", 3, { authors })
    expect(a.map((x) => x.book.id)).toEqual(b.map((x) => x.book.id))
    expect(new Set(a.map((x) => x.book.id)).size).toBe(3)
    const excl = exploreSlots(m, books, "2026-W50", 3, { authors, exclude: a.map((x) => x.book.id) })
    for (const x of excl) expect(a.map((y) => y.book.id)).not.toContain(x.book.id)
    const weeks = Array.from({ length: 12 }, (_, i) => `2027-W${String(i + 1).padStart(2, "0")}`)
    const lists = new Set(weeks.map((w) => exploreSlots(m, books, w, 3, { authors }).map((x) => x.book.id).join()))
    expect(lists.size).toBeGreaterThan(1)
    expect(a[0].uncertainty).toMatch(/unsure/)
  })

  it("surfaces a high-variance book more than a low-variance one of equal mean", () => {
    // H and L both have mean utility 0; four competitors sit at 0.3 with
    // little uncertainty. Only a book that could plausibly beat them should
    // get an explore slot: TS shows H whenever its draw exceeds ~0.3
    // (P ≈ 1 − Φ(0.3) ≈ 0.38 per slot) and L essentially never.
    const names = ["bias", "hi", "lo", "c1", "c2", "c3", "c4"]
    const mean = [0, 0, 0, 0.3, 0.3, 0.3, 0.3]
    const variance = [1e-6, 1, 0.0025, 0.0025, 0.0025, 0.0025, 0.0025]
    const unit = (i: number) => names.map((_, j) => (j === i ? 1 : 0))
    const vectors: Record<string, number[]> = { H: unit(1), L: unit(2), C1: unit(3), C2: unit(4), C3: unit(5), C4: unit(6) }
    const m = syntheticModel(names, mean, variance, vectors)
    const pool = Object.keys(vectors).map((id) => book(id))
    let nH = 0
    let nL = 0
    const weeks = 400
    for (let w = 0; w < weeks; w++) {
      const ids = exploreSlots(m, pool, `w${w}`, 2).map((x) => x.book.id)
      if (ids.includes("H")) nH++
      if (ids.includes("L")) nL++
    }
    // Sign test on weeks where exactly one of them appeared: z > 4 rejects
    // "equally likely" at p < 1e-4.
    const z = (nH - nL) / Math.sqrt(Math.max(1, nH + nL))
    expect(z).toBeGreaterThan(4)
    // H's weekly rate is near 1 − Φ(0.3)² ≈ 0.62 for two slots.
    expect(nH / weeks).toBeGreaterThan(0.5)
    expect(nH / weeks).toBeLessThan(0.75)
  })
})

describe("buildList (MMR + explore slots)", () => {
  // Synthetic catalogue: six near-identical hard-SF books the model likes
  // most, and books from four other corners it likes slightly less.
  const t: TasteData = {
    ...taste,
    feedback_history: [],
    tag_weights: {
      "hard-sf": { label: "Hard SF", weight: 2 },
      "space-opera": { label: "Space Opera", weight: 1.6 },
      "first-contact": { label: "First Contact", weight: 1.6 },
      "climate-fiction": { label: "Climate Fiction", weight: 1.6 },
      "cozy-humanist-sf": { label: "Cozy", weight: 1.6 },
      cyberpunk: { label: "Cyberpunk", weight: 0.2 },
    },
  }
  const cat: BookRecord[] = [
    ...Array.from({ length: 6 }, (_, i) => book(`hard-${i}`, { tags: ["hard-sf"] })),
    ...["space-opera", "first-contact", "climate-fiction", "cozy-humanist-sf"].flatMap((g) =>
      [0, 1].map((i) => book(`${g}-${i}`, { tags: [g] }))
    ),
    book("history-1", { tags: ["hard-sf"], reading_status: "read" }),
    book("history-2", { tags: ["space-opera"], reading_status: "read" }),
    book("history-3", { tags: ["first-contact"], reading_status: "read" }),
    book("history-4", { tags: ["climate-fiction"], reading_status: "read" }),
  ]
  const m = buildModel({ books: cat, authors: [], taste: t, awardBoostOf: boostOf, today: TODAY })
  const meanPairSim = (ids: BookRecord[]) => {
    let s = 0
    let n = 0
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
      s += bookSimilarity(ids[i], ids[j], [])
      n++
    }
    return s / n
  }

  it("is more diverse and better calibrated than pure ranking", () => {
    const pure = rankForYou(m, cat, { authors: [], taste: t, limit: 5 })
    expect(pure.every((r) => r.book.tags![0] === "hard-sf")).toBe(true)
    const list = buildList(m, cat, { authors: [], taste: t, k: 5, exploreK: 0, frontierK: 0, week: "2026-W50" })
    expect(list.length).toBe(5)
    expect(list[0].book.id).toBe(pure[0].book.id) // the best book still leads
    const subgenres = new Set(list.map((x) => x.book.tags![0]))
    expect(subgenres.size).toBeGreaterThanOrEqual(4)
    expect(meanPairSim(list.map((x) => x.book))).toBeLessThan(meanPairSim(pure.map((x) => x.book)))
    const calPure = listCalibration(pure, m, cat)!
    const calMmr = listCalibration(list, m, cat)!
    expect(calMmr.kl).toBeLessThan(calPure.kl)
    // λ = 1 is pure ranking.
    const greedy = buildList(m, cat, { authors: [], taste: t, k: 5, exploreK: 0, frontierK: 0, lambda: 1, week: "2026-W50" })
    expect(greedy.map((x) => x.book.id)).toEqual(pure.map((x) => x.book.id))
  })

  it("places explore slots at fixed positions, without duplicates, stable per week", () => {
    const a = buildList(m, cat, { authors: [], taste: t, k: 10, week: "2026-W50" })
    const b = buildList(m, [...cat].reverse(), { authors: [], taste: t, k: 10, week: "2026-W50" })
    expect(a.map((x) => x.book.id)).toEqual(b.map((x) => x.book.id))
    expect(a.length).toBe(10)
    expect(new Set(a.map((x) => x.book.id)).size).toBe(10)
    const pos = a.flatMap((x, i) => (x.slot === "explore" ? [i] : []))
    expect(pos).toEqual(explorePositions(10, 2))
    expect(pos).toEqual([3, 7])
    expect(a.every((x) => !x.book.id.startsWith("history"))).toBe(true)
  })

  it("fills with MMR when there are too few candidates to explore", () => {
    const small = cat.slice(0, 3)
    const l = buildList(m, small, { authors: [], k: 10, week: "2026-W50" })
    expect(l.length).toBe(3)
  })

  it("listCalibration is null without history and zero for a matching list", () => {
    expect(listCalibration(cat.slice(0, 3), m, cat.slice(0, 6))).toBeNull()
    const hist = cat.filter((b) => b.reading_status === "read")
    const twin = hist.map((b) => ({ ...b, id: `${b.id}-twin`, reading_status: undefined }))
    expect(listCalibration(twin, m, cat)!.kl).toBeCloseTo(0, 9)
  })
})

describe("explorePositions", () => {
  it("spreads slots evenly and never first", () => {
    expect(explorePositions(10, 2)).toEqual([3, 7])
    expect(explorePositions(5, 1)).toEqual([3])
    expect(explorePositions(2, 1)).toEqual([1])
    expect(explorePositions(3, 2)).toEqual([1, 2])
  })

  it("returns min(e, n−1) distinct positions in [1, n−1] for any n, e (H1)", () => {
    for (let n = 0; n <= 30; n++) {
      for (let e = 0; e <= n + 2; e++) {
        const p = explorePositions(n, e)
        expect(p.length).toBe(Math.max(0, Math.min(e, n - 1)))
        expect(new Set(p).size).toBe(p.length)
        expect(p.every((x) => Number.isInteger(x) && x >= 1 && x <= n - 1)).toBe(true)
        expect([...p].sort((a, b) => a - b)).toEqual(p)
      }
    }
    // The old code gave (2, 2) → [1, 1].
    expect(explorePositions(2, 2)).toEqual([1])
    expect(explorePositions(4, 3)).toEqual([1, 2, 3])
  })
})

describe("buildList slot clamping (H1)", () => {
  // Ten one-feature books with distinct utilities and variance, so exploit,
  // explore and frontier all have something to pick.
  const ids = Array.from({ length: 12 }, (_, i) => `b${String(i).padStart(2, "0")}`)
  const vectors: Record<string, number[]> = Object.fromEntries(ids.map((id, i) => [id, [1, (i % 4) / 3, i % 3 === 0 ? 1 : 0]]))
  const sm = syntheticModel(["bias", "a", "b"], [0, 0.5, -0.2], [0.09, 0.25, 0.25], vectors)
  const cat = ids.map((id) => book(id))
  const wellFormed = (l: ReturnType<typeof buildList>, k: number) => {
    expect(l.length).toBe(Math.min(k, cat.length))
    expect(l.every((x) => x.book && typeof x.book.id === "string")).toBe(true)
    expect(new Set(l.map((x) => x.book.id)).size).toBe(l.length)
    if (l.length > 0) expect(l[0].slot).toBe("exploit")
  }

  for (const k of [2, 3, 4, 10]) {
    it(`k = ${k}, exploreK = k: k − 1 explore slots after one exploit pick`, () => {
      const l = buildList(sm, cat, { authors: [], k, exploreK: k, frontierK: 0, week: "2026-W50" })
      wellFormed(l, k)
      expect(l.filter((x) => x.slot === "explore").length).toBe(k - 1)
      // The leader is the model's best book.
      expect(l[0].book.id).toBe(rankForYou(sm, cat, { authors: [] })[0].book.id)
    })

    it(`k = ${k}, exploreK = k with frontier slots: explore + frontier ≤ k − 1`, () => {
      for (const frontierK of [1, k, 2 * k]) {
        const l = buildList(sm, cat, { authors: [], k, exploreK: k, frontierK, week: "2026-W50" })
        wellFormed(l, k)
        const special = l.filter((x) => x.slot !== "exploit").length
        expect(special).toBeLessThanOrEqual(k - 1)
      }
      // Frontier alone at k: also leaves position 0 to the model.
      const f = buildList(sm, cat, { authors: [], k, exploreK: 0, frontierK: k, week: "2026-W50" })
      wellFormed(f, k)
      expect(f.filter((x) => x.slot === "frontier").length).toBe(k - 1)
      expect(f.slice(1).every((x) => x.slot === "frontier")).toBe(true)
    })
  }

  it("k = 1 is a single exploit pick", () => {
    const l = buildList(sm, cat, { authors: [], k: 1, exploreK: 1, frontierK: 1, week: "2026-W50" })
    wellFormed(l, 1)
  })

  it("passes hints through: model ties follow the candidate rank", () => {
    const tie = syntheticModel(["bias"], [0.2], [0.04], { t1: [1], t2: [1], t3: [1] })
    const tcat = [book("t1"), book("t2"), book("t3")]
    const base = buildList(tie, tcat, { authors: [], k: 3, exploreK: 0, frontierK: 0, lambda: 1, week: "2026-W50" })
    expect(base.map((x) => x.book.id)).toEqual(["t1", "t2", "t3"])
    const hints = { candidateRank: { t3: 1, t1: 2, t2: 3 }, tasteQuery: null }
    const hinted = buildList(tie, tcat, { authors: [], k: 3, exploreK: 0, frontierK: 0, lambda: 1, week: "2026-W50", hints })
    expect(hinted.map((x) => x.book.id)).toEqual(["t3", "t1", "t2"])
  })

  it("MMR does not reward a book for an embedding opposed to the list", () => {
    // A leads; B is opposed to A (cos −1), C orthogonal (cos 0) and slightly
    // better than B. Unfloored, B's −(1−λ)·s bonus (+1/6) beat C's 0.1★ edge.
    const mm = syntheticModel(["bias"], [1], [0.01], { A: [1], B: [0.5], C: [0.6] })
    const ecat = [book("A", { embedding: [1, 0] }), book("B", { embedding: [-1, 0] }), book("C", { embedding: [0, 1] })]
    const l = buildList(mm, ecat, { authors: [], k: 2, exploreK: 0, frontierK: 0, week: "2026-W50" })
    expect(l.map((x) => x.book.id)).toEqual(["A", "C"])
  })
})

describe("frontier slot (F5)", () => {
  const t: TasteData = {
    ...taste,
    feedback_history: [],
    tag_weights: {
      "climate-sf": { label: "Climate SF", weight: 1.8 },
      "space-opera": { label: "Space Opera", weight: 1.0 },
    },
  }
  const known: Author = { id: "known", name: "Known Author", tier: "core", affinity: 5, tags: ["space-opera"] }
  const cat: BookRecord[] = [
    // Three rated books by "known": not frontier.
    ...[1, 2, 3].map((i) => book(`k-read-${i}`, { author: "Known Author", author_id: "known", tags: ["space-opera"], reading_status: "read", rating: 4 })),
    ...[1, 2, 3].map((i) => book(`k-new-${i}`, { author: "Known Author", author_id: "known", tags: ["space-opera"] })),
    book("solar-1", { author: "Known Author", author_id: "known", tags: ["climate-sf"], theme_probs: { solarpunk: 0.9 } }),
    book("other", { author: "Known Author", author_id: "known", tags: ["climate-sf"] }),
  ]
  const themes: ThemesData = {
    schema_version: 2,
    updated_at: "",
    themes: [{ key: "solarpunk", label: "Solarpunk", parent: "climate-sf", status: "active", added: "2026-12-01" }],
  }
  const m = buildModel({ books: cat, authors: [known], taste: t, awardBoostOf: boostOf, themes, today: TODAY })

  it("only books with an under-evidenced author or theme qualify, named theme first", () => {
    expect(frontierElements(m, cat, cat.find((b) => b.id === "k-new-1")!, { authors: [known], themes: m.themes })).toEqual([])
    const el = frontierElements(m, cat, cat.find((b) => b.id === "solar-1")!, { authors: [known], themes: m.themes, taste: t })
    expect(el).toEqual([{ kind: "theme", key: "solarpunk", label: "Solarpunk", rated: 0, parent: "climate-sf", parentLabel: "Climate SF" }])
  })

  it("picks the frontier book and explains it through the parent", () => {
    const f = frontierSlots(m, cat, "2026-W50", 1, { authors: [known], themes: m.themes, taste: t })
    expect(f).toHaveLength(1)
    expect(f[0].book.id).toBe("solar-1")
    expect(f[0].explanation.startsWith("new theme for you: Solarpunk, because you like Climate SF")).toBe(true)
    expect(f).toEqual(frontierSlots(m, [...cat].reverse(), "2026-W50", 1, { authors: [known], themes: m.themes, taste: t }))
  })

  it("buildList closes with the frontier slot, never duplicating", () => {
    const cat2 = [...cat, book("solar-2", { author: "Known Author", author_id: "known", tags: ["space-opera"], theme_probs: { solarpunk: 0.8 } })]
    const m2 = buildModel({ books: cat2, authors: [known], taste: t, awardBoostOf: boostOf, themes, today: TODAY })
    const l = buildList(m2, cat2, { authors: [known], taste: t, themes: m2.themes, week: "2026-W50", k: 5, exploreK: 1 })
    expect(l[l.length - 1]).toMatchObject({ slot: "frontier", frontier: { kind: "theme", key: "solarpunk" } })
    expect(new Set(l.map((x) => x.book.id)).size).toBe(l.length)
    expect(buildList(m, cat, { authors: [known], taste: t, week: "2026-W50", k: 5, frontierK: 0 }).some((x) => x.slot === "frontier")).toBe(false)
  })

  it("ranked explanations name the child theme through its parent", () => {
    const r = rankForYou(m, cat, { authors: [known], taste: t, themes: m.themes }).find((x) => x.book.id === "solar-1")!
    expect(r.explanation).toContain("Solarpunk, because you like Climate SF")
  })
})

describe("stretchList (plan J1/J2)", () => {
  const model = realModel()
  const score = (b: BookRecord) =>
    Math.round(100 * predict(model.post, model.vectors.get(b.id) ?? model.featuresOf(b)).pLike)

  it("lists only lane books, one per author, never elected, deterministic per week", () => {
    const cutoff = 75
    const list = stretchList(model, books, { authors, taste, week: "2026-W50", k: 6, cutoff })
    expect(list.length).toBeGreaterThan(0)
    expect(list.every((i) => score(i.book) < cutoff && i.book.user_signal !== "liked")).toBe(true)
    const keys = list.map((i) => i.book.author_id ?? i.book.author)
    expect(new Set(keys).size).toBe(keys.length)
    expect(stretchList(model, books, { authors, taste, week: "2026-W50", k: 6, cutoff })).toEqual(list)
  })

  it("an empty lane gives an empty list", () => {
    expect(stretchList(model, books, { authors, taste, week: "2026-W50", k: 6, cutoff: 0 })).toEqual([])
  })

  it("frontier genres: a base subgenre with < 3 rated books is a frontier element only when asked", () => {
    const b = books.find((x) => (x.tags ?? []).length > 0)!
    const withGenres = frontierElements(model, books, b, { authors, taste, genres: true })
    const without = frontierElements(model, books, b, { authors, taste })
    expect(withGenres.some((e) => e.kind === "genre")).toBe(true)
    expect(without.some((e) => e.kind === "genre")).toBe(false)
  })
})

describe("J15: the stretch lane keeps 'unexplored', drops 'confident dislike'", () => {
  const T = Object.keys(taste.tag_weights)
  const [liked, disliked, unknown] = [T[0], T[1], T[2]]
  const mk = (id: string, tags: string[], extra: Partial<BookRecord> = {}): BookRecord => ({
    id,
    title: id,
    author: `Author ${id}`,
    release_date: "2027-01-01",
    tags,
    ...extra,
  })
  const read = (id: string, tag: string, rating: number) => mk(id, [tag], { reading_status: "read", rating })
  const bs: BookRecord[] = [
    ...[1, 2, 3, 4, 5, 6].map((i) => read(`l${i}`, liked, i % 2 ? 5 : 4.5)),
    ...[1, 2, 3, 4].map((i) => read(`d${i}`, disliked, 1.5)),
    mk("cand-disliked", [disliked]),
    mk("cand-unknown", [unknown]),
  ]
  const m = buildModel({ books: bs, authors: [], taste, awardBoostOf: boostOf, today: TODAY })

  it("flags the repeatedly-rated-down genre, not the unrated one", () => {
    const p = (id: string) => predict(m.post, m.vectors.get(id)!)
    expect(isConfidentDislike(p("cand-disliked"))).toBe(true)
    expect(isConfidentDislike(p("cand-unknown"))).toBe(false)
    const ids = stretchList(m, bs, { authors: [], taste, week: "2026-W50", k: 5, cutoff: 101 }).map((i) => i.book.id)
    expect(ids).toContain("cand-unknown")
    expect(ids).not.toContain("cand-disliked")
  })

  it("J11: live scouting drops query-only matches and confident dislikes, orders by upside", () => {
    const theme = T[3]
    const scouted = [
      mk("s-query-only", [theme]),
      mk("s-disliked", [theme, disliked]),
      mk("s-unknown", [theme, unknown]),
      mk("s-liked", [theme, liked]),
    ]
    const ids = screenScouted(m, scouted, { fallbackTags: [theme] }).map((b) => b.id)
    expect(ids).toEqual(["s-liked", "s-unknown"])
    expect(screenScouted(m, scouted, { fallbackTags: [theme], limit: 1 }).map((b) => b.id)).toEqual(["s-liked"])
  })
})

describe("J6: information-directed exploration", () => {
  // Features: bias, a, b. Book "safe" is well known (low variance) and decent;
  // "probe" is a bit worse in expectation but carries the uncertain direction b;
  // "poor" is uncertain only along b too but much worse.
  const names = ["bias", "tag:a", "tag:b"]
  const m = syntheticModel(names, [0, 0.4, 0], [0.01, 0.01, 0.25], {
    safe: [1, 1, 0],
    probe: [1, 0.6, 1],
    poor: [1, -2, 1],
  })
  const bs = ["safe", "probe", "poor"].map((id) => book(id))

  it("prefers the book whose rating teaches most per star of expected regret, deterministically", () => {
    const one = idsSlots(m, bs, "2026-W50", 1)
    expect(one[0].book.id).toBe("probe")
    expect(idsSlots(m, bs, "2026-W50", 2)).toEqual(idsSlots(m, bs, "2026-W50", 2))
    expect(idsSlots(m, bs, "2026-W50", 3).map((x) => x.book.id)).not.toContain(undefined)
  })
})

describe("J8: calibrated stretch toward adjacent genres", () => {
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
  const bs: BookRecord[] = [
    mk("h1", [a], { reading_status: "read", rating: 4.5 }),
    mk("h2", [a], { reading_status: "read", rating: 4.5 }),
    mk("ab1", [a, b]),
    mk("ab2", [b, a]),
    mk("only-b", [b]),
    mk("only-c", [c]),
    mk("only-a", [a]),
  ]
  const m = buildModel({ books: bs, authors: [], taste, awardBoostOf: boostOf, today: TODAY })

  it("moves β of the target mix to genres adjacent to your history, none to unrelated ones", () => {
    const t = stretchTarget(m, bs)!
    expect(t[a]).toBeCloseTo(0.8, 6)
    expect(t[b]).toBeCloseTo(0.2, 6)
    expect(t[c] ?? 0).toBe(0)
  })

  it("puts the adjacent-genre book ahead of the unrelated one when ratings tie", () => {
    const items = rankForYou(m, bs, { authors: [], taste }).filter((r) => ["only-a", "only-b", "only-c"].includes(r.book.id))
    const ordered = calibratedOrder(m, items, stretchTarget(m, bs)!).map((r) => r.book.id)
    expect(ordered.indexOf("only-b")).toBeLessThan(ordered.indexOf("only-c"))
  })
})

describe("J13 stop rule and J12 list metrics", () => {
  const T = Object.keys(taste.tag_weights)
  const [good, bad] = [T[0], T[1]]
  const mk = (id: string, tags: string[], extra: Partial<BookRecord> = {}): BookRecord => ({
    id,
    title: id,
    author: `Author ${id}`,
    release_date: "2027-01-01",
    tags,
    ...extra,
  })
  const read = (id: string, tag: string, r: number) => mk(id, [tag], { reading_status: "read", rating: r })
  const bs = [
    ...[1, 2, 3, 4].map((i) => read(`g${i}`, good, 5)),
    ...[1, 2, 3].map((i) => read(`b${i}`, bad, 1)),
    mk("cand-bad", [bad]),
    mk("cand-good", [good]),
  ]
  const m = buildModel({ books: bs, authors: [], taste, awardBoostOf: boostOf, today: TODAY })

  it("retires a genre rated down three times, keeps the liked one", () => {
    const r = retiredGenres(m, bs)
    expect(r.has(bad)).toBe(true)
    expect(r.has(good)).toBe(false)
    const ids = stretchList(m, bs, { authors: [], taste, week: "2026-W50", k: 5, cutoff: 101 }).map((i) => i.book.id)
    expect(ids).not.toContain("cand-bad")
  })

  it("reports coverage and intra-list diversity", () => {
    const same = listMetrics(m, [mk("x1", [good]), mk("x2", [good])], [])
    const mixed = listMetrics(m, [mk("y1", [good]), mk("y2", [bad])], [])
    expect(mixed.coverage).toBe(2)
    expect(same.coverage).toBe(1)
    expect(mixed.diversity).toBeGreaterThan(same.diversity)
    expect(same.kl).toBeNull()
  })
})
