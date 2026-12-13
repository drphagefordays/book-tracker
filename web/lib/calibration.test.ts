import { describe, expect, it } from "vitest"
import fs from "node:fs"
import path from "node:path"
import type { Author, AuthorsData, BookRecord, BooksData, FeedbackEntry, TasteData } from "./types"
import { awardInfo } from "./honors"
import {
  NOISE,
  TRIAGE_CUTS,
  baldBits,
  buildModel,
  dot,
  fnv1a,
  matVec,
  mulberry32,
  normCdf,
  pairNoiseSd,
  predict,
  sub,
  tagWeightView,
} from "./model"
import {
  ARCHETYPES,
  LEGACY_PAIRS,
  STOP_BITS,
  answeredPairKeys,
  certainty,
  describeProbe,
  expectedShrink,
  isTriageCandidate,
  matchupNoise,
  matchupProbe,
  matchupVector,
  ordinalInfoBits,
  pairKey,
  pairRecord,
  pickMatchups,
  pickTriageRound,
  questionBits,
  shouldStop,
} from "./calibration"

const data = (f: string) => JSON.parse(fs.readFileSync(path.join(__dirname, "../../data/fixtures/snapshot", f), "utf-8"))
const authors = (data("authors.json") as AuthorsData).authors
const taste = data("taste.json") as TasteData
const books = (data("books.json") as BooksData).books
const boostOf = (k: string) => awardInfo(k).boost
const TODAY = "2026-06-01" // fixed: tests never read the clock

function model(bs: BookRecord[], t: TasteData = taste, as: Author[] = authors) {
  return buildModel({ books: bs, authors: as, taste: t, awardBoostOf: boostOf, legacyPairs: LEGACY_PAIRS, today: TODAY })
}

/** Dense trapezoid reference for the ordinal MI integral. */
function referenceMI(m: number, v: number, s: number, cuts: number[]): number {
  const probs = (u: number, sd: number) => {
    const out: number[] = []
    let prev = 0
    for (const c of cuts) {
      const cdf = normCdf((c - u) / sd)
      out.push(cdf - prev)
      prev = cdf
    }
    out.push(1 - prev)
    return out
  }
  const H = (ps: number[]) => ps.reduce((h, p) => (p > 1e-300 ? h - p * Math.log2(p) : h), 0)
  const sd = Math.sqrt(v)
  let eh = 0
  let wsum = 0
  const N = 4000
  for (let i = 0; i <= N; i++) {
    const z = -8 + (16 * i) / N
    const w = Math.exp(-0.5 * z * z) * (i === 0 || i === N ? 0.5 : 1)
    eh += w * H(probs(m + sd * z, s))
    wsum += w
  }
  return H(probs(m, Math.sqrt(v + s * s))) - eh / wsum
}

describe("information", () => {
  it("ordinal MI by Gauss–Hermite matches a dense reference", () => {
    for (const [m, v] of [[0, 0.1], [0.4, 0.3], [-1, 0.05], [0.05, 1.2]]) {
      const cuts = [TRIAGE_CUTS.passBelow, TRIAGE_CUTS.mustAbove]
      expect(ordinalInfoBits(m, v, NOISE.triage, cuts)).toBeCloseTo(referenceMI(m, v, NOISE.triage, cuts), 5)
    }
  })

  it("with one cut it is BALD (Houlsby's closed form agrees to ~2%)", () => {
    for (const [m, v] of [[0, 0.2], [0.3, 0.5], [-0.5, 0.1]]) {
      const exact = ordinalInfoBits(m, v, NOISE.pair, [0])
      expect(Math.abs(exact - baldBits(m, v, NOISE.pair)) / exact).toBeLessThan(0.03)
    }
  })

  it("is zero without uncertainty and grows with it", () => {
    const cuts = [TRIAGE_CUTS.passBelow, TRIAGE_CUTS.mustAbove]
    expect(ordinalInfoBits(0, 0, 0.9, cuts)).toBe(0)
    expect(ordinalInfoBits(0, 0.4, 0.9, cuts)).toBeGreaterThan(ordinalInfoBits(0, 0.1, 0.9, cuts))
    // A card far outside the bands teaches little: its answer is a foregone conclusion.
    expect(ordinalInfoBits(3, 0.1, 0.9, cuts)).toBeLessThan(ordinalInfoBits(0, 0.1, 0.9, cuts))
  })

  it("expected shrink equals the average of the model's own ADF updates", () => {
    const m = 0.2
    const v = 0.3
    const s = NOISE.triage
    const k = expectedShrink(m, v, s, [TRIAGE_CUTS.passBelow, TRIAGE_CUTS.mustAbove])
    expect(k).toBeGreaterThan(0)
    // Never more than an exact Gaussian observation with the same noise.
    expect(k).toBeLessThanOrEqual(1 / (v + s * s) / v + 1e-12)
  })
})

describe("triage rounds", () => {
  it("deals 3 distinct, deterministic candidates with decreasing marginal bits", () => {
    const m = model(books)
    const r1 = pickTriageRound(m, books)
    const r2 = pickTriageRound(m, books)
    expect(r1.map((p) => p.item.id)).toEqual(r2.map((p) => p.item.id))
    expect(new Set(r1.map((p) => p.item.id)).size).toBe(3)
    for (let i = 1; i < r1.length; i++) expect(r1[i].bits).toBeLessThanOrEqual(r1[i - 1].bits + 1e-9)
    for (const p of r1) expect(p.probe.bits).toBe(p.bits)
    // The first pick is the single most informative card.
    const best = Math.max(...books.map((b) => questionBits(m.post, m.vectors.get(b.id)!, "triage")))
    expect(r1[0].bits).toBeCloseTo(best, 9)
  })

  it("only deals unread, unshelved books with no signal", () => {
    const bs = books.map((b, i) =>
      i === 0 ? { ...b, user_signal: "seen" as const }
        : i === 1 ? { ...b, reading_status: "want" as const }
          : i === 2 ? { ...b, rating: 4, reading_status: "read" as const }
            : i === 3 ? { ...b, is_cataloged: true } : b
    )
    // Ask for every book so the count does not depend on how large data/books.json grows.
    const ids = pickTriageRound(model(bs), bs, bs.length).map((p) => p.item.id)
    expect(ids).not.toContain(bs[0].id)
    expect(ids).not.toContain(bs[1].id)
    expect(ids).not.toContain(bs[2].id)
    expect(ids).not.toContain(bs[3].id)
    expect(ids.length).toBe(bs.filter(isTriageCandidate).length)
  })

  it("fantasised updates spread a round: a near-duplicate of the first pick loses value", () => {
    const m = model(books)
    const first = pickTriageRound(m, books, 1)[0]
    const twin = { ...first.item, id: "twin-of-first" }
    const bs = [...books, twin]
    const m2 = model(bs)
    const round = pickTriageRound(m2, bs, 3)
    const ids = round.map((p) => p.item.id)
    // The twin can still make the round: under the correlated tag prior (J14)
    // the first answer also drains its neighbours. What must hold is that the
    // twin's fantasised value falls well below what the first pick was worth.
    expect(ids[0] === first.item.id || ids[0] === twin.id).toBe(true)
    const second = round.find((p, i) => i > 0 && (p.item.id === first.item.id || p.item.id === twin.id))
    if (second) expect(second.bits).toBeLessThan(0.85 * round[0].bits)
  })

  it("ties break by tiebreak, then id", () => {
    const base = books[0]
    const clones = ["c", "a", "b"].map((id) => ({ ...base, id }))
    const m = model(clones)
    const byId = pickTriageRound(m, clones, 1)[0].item.id
    expect(byId).toBe("a")
    const byTie = pickTriageRound(m, clones, 1, { tiebreak: (b) => (b.id === "c" ? 1 : 0) })[0].item.id
    expect(byTie).toBe("c")
    expect(pickTriageRound(m, clones, 3, { exclude: ["a"] }).map((p) => p.item.id)).not.toContain("a")
  })
})

describe("describeProbe and certainty", () => {
  it("lists the card's tags, least certain first, in tagWeightView's slider units", () => {
    const m = model(books)
    const b = books.find((x) => (x.tags ?? []).length >= 2)!
    const p = describeProbe(m, m.vectors.get(b.id)!)
    const view = tagWeightView(m.post, taste)
    expect(p.tags.length).toBeGreaterThan(0)
    expect(p.tags.length).toBeLessThanOrEqual(4)
    for (const t of p.tags) expect(t.sd).toBeCloseTo(view[t.tag].sd, 3)
    for (let i = 1; i < p.tags.length; i++) expect(p.tags[i].sd).toBeLessThanOrEqual(p.tags[i - 1].sd)
    expect(p.tags.map((t) => t.tag)).toContain(b.tags![0])
    expect(p.bits).toBeGreaterThan(0)
  })

  it("certainty is 0 on the prior and rises with answers", () => {
    const m0 = model(books)
    expect(certainty(m0)).toBeCloseTo(0, 9)
    const rated = books.map((b, i) => (i < 6 ? { ...b, rating: 2 + (i % 4), reading_status: "read" as const, read_date: "2026-05-01" } : b))
    const c1 = certainty(model(rated))
    expect(c1).toBeGreaterThan(0)
    expect(c1).toBeLessThan(1)
  })
})

/** Book with a calibration answer logged on a fixed date. */
function answered(b: BookRecord, choice: "pass" | "radar" | "must"): { book: BookRecord; log: FeedbackEntry } {
  const signal = choice === "must" ? "liked" : choice === "pass" ? "dismissed" : "seen"
  return {
    book: { ...b, user_signal: signal },
    log: { date: "2026-05-01", action: `calibrate-${choice}`, target: b.title, book_id: b.id },
  }
}

describe("B8: Radar is a likelihood, not a count", () => {
  const target = books[0]
  const withAnswers = (answers: [BookRecord, "pass" | "radar" | "must"][], extra: BookRecord[] = []) => {
    const done = answers.map(([b, c]) => answered(b, c))
    const ids = new Set(done.map((d) => d.book.id))
    const bs = [...books.filter((b) => !ids.has(b.id)), ...done.map((d) => d.book), ...extra.filter((b) => !ids.has(b.id))]
    return model(bs, { ...taste, feedback_history: done.map((d) => d.log) })
  }
  const mid = (TRIAGE_CUTS.passBelow + TRIAGE_CUTS.mustAbove) / 2

  it("a Radar answer reduces variance and pulls the mean toward the middle band", () => {
    const before = model(books)
    const x = before.vectors.get(target.id)!
    const p0 = predict(before.post, x)
    expect(Math.abs(p0.utility - mid)).toBeGreaterThan(0.3) // a prior well outside the band
    const after = withAnswers([[target, "radar"]])
    const p1 = predict(after.post, x)
    expect(p1.utilityVar).toBeLessThan(p0.utilityVar)
    expect(Math.abs(p1.utility - mid)).toBeLessThan(Math.abs(p0.utility - mid))
  })

  it("contradictory answers pull against each other instead of adding up", () => {
    const twin = { ...target, id: "twin", title: "Twin" }
    const x = model([...books, twin]).vectors.get(target.id)!
    const agree = predict(withAnswers([[target, "must"], [twin, "must"]], [twin]).post, x)
    const clash = predict(withAnswers([[target, "must"], [twin, "pass"]], [twin]).post, x)
    const one = predict(withAnswers([[target, "must"]], [twin]).post, x)
    // Agreement moves further than one answer; a contradiction moves back.
    expect(agree.utility).toBeGreaterThan(one.utility)
    expect(clash.utility).toBeLessThan(one.utility)
    expect(clash.utility).toBeLessThan(agree.utility - 0.1)
  })
})

describe("matchups (B4)", () => {
  const ratedBooks = books.map((b, i) =>
    i < 8 ? { ...b, rating: [5, 4, 3, 4.5, 2, 3.5, 4, 5][i], reading_status: "read" as const, read_date: "2026-04-01" } : b
  )

  it("deals 3 distinct pairs with no shared side, deterministically", () => {
    const m = model(ratedBooks)
    const r = pickMatchups(m, ratedBooks)
    expect(r.length).toBe(3)
    expect(r.map((p) => p.item.id)).toEqual(pickMatchups(m, ratedBooks).map((p) => p.item.id))
    const sides = r.flatMap((p) => [p.item.a.title, p.item.b.title])
    expect(new Set(sides).size).toBe(sides.length)
    for (const p of r) {
      expect(p.bits).toBeGreaterThan(0)
      expect(p.item.prompt.length).toBeGreaterThan(0)
    }
  })

  it("offers read-book duels and catalogue pairs, not only archetypes", () => {
    const m = model(ratedBooks)
    const all = pickMatchups(m, ratedBooks, ARCHETYPES, new Set(), 1000, { topN: 8 })
    const kinds = new Set(all.map((p) => p.item.kind))
    expect(kinds).toEqual(new Set(["archetype", "catalogue", "duel"]))
    for (const p of all.filter((x) => x.item.kind === "duel")) {
      for (const s of [p.item.a, p.item.b]) {
        const b = ratedBooks.find((x) => x.id === s.book_id)!
        expect((b.rating ?? 0) > 0 || b.reading_status === "read").toBe(true)
      }
      expect(p.item.prompt).toMatch(/enjoy/)
    }
  })

  it("never repeats an answered pair (pair records and legacy entries) and answers give diminishing returns", () => {
    let t: TasteData = { ...taste, feedback_history: [{ date: "2026-03-01", action: "matchup", target: ARCHETYPES[0].a.title }] }
    let answeredKeys = answeredPairKeys(t.feedback_history)
    expect(answeredKeys.has(pairKey(ARCHETYPES[0].a, ARCHETYPES[0].b))).toBe(true)
    const seen = new Set<string>(answeredKeys)
    const firstBits: number[] = []
    for (let round = 0; round < 6; round++) {
      const m = model(ratedBooks, t)
      const picks = pickMatchups(m, ratedBooks, ARCHETYPES, answeredKeys)
      expect(picks.length).toBe(3)
      firstBits.push(picks[0].bits)
      const entries: FeedbackEntry[] = picks.map((p, i) => {
        const key = pairKey(p.item.a, p.item.b)
        expect(seen.has(key)).toBe(false)
        seen.add(key)
        return { date: `2026-05-${String(round * 3 + i + 1).padStart(2, "0")}`, action: "matchup", target: p.item.a.title, pair: pairRecord(p.item, "a") }
      })
      t = { ...t, feedback_history: [...t.feedback_history, ...entries] }
      answeredKeys = answeredPairKeys(t.feedback_history)
    }
    expect(firstBits[firstBits.length - 1]).toBeLessThan(firstBits[0])
  })

  it("matchupVector + matchupNoise reproduce the scored question", () => {
    const m = model(ratedBooks)
    const all = pickMatchups(m, ratedBooks, ARCHETYPES, new Set(), 1000, { topN: 8 })
    for (const kind of ["archetype", "catalogue", "duel"]) {
      const p = all.find((x) => x.item.kind === kind)!
      // Independent re-scoring of the first card of each kind is only equal for the very first pick
      // (later ones are marginal under the fantasy); check the noise level and the frozen-card probe instead.
      expect(matchupNoise(m, p.item)).toBeCloseTo(pairNoiseSd(kind === "archetype" ? 0 : 2), 12)
    }
    const [first] = all
    expect(questionBits(m.post, matchupVector(m, first.item), "pair", matchupNoise(m, first.item))).toBeCloseTo(first.bits, 9)
    expect(matchupProbe(m, first.item).bits).toBeCloseTo(first.bits, 9)
    expect(describeProbe(m, matchupVector(m, first.item), "pair", matchupNoise(m, first.item)).bits).toBeCloseTo(first.bits, 9)
  })

  it("book sides add their residual to the pair noise (catalogue and duel cards ask less than archetypes)", () => {
    const m = model(ratedBooks)
    const d = sub(m.vectors.get(ratedBooks[10].id)!, m.vectors.get(ratedBooks[11].id)!)
    const v = dot(d, matVec(m.post.cov, d))
    const mu = dot(d, m.post.mean)
    expect(questionBits(m.post, d, "pair", pairNoiseSd(2))).toBeCloseTo(ordinalInfoBits(mu, v, pairNoiseSd(2), [0]), 12)
    expect(questionBits(m.post, d, "pair", pairNoiseSd(2))).toBeLessThan(questionBits(m.post, d, "pair"))
  })

  it("duels are only dealt where the ratings leave the order open (equal ratings or an unrated read book)", () => {
    const shelf = books.slice(0, 6).map((b, i) => ({
      ...b,
      reading_status: "read" as const,
      read_date: "2026-04-01",
      rating: [4, 4, 3, 5, undefined, 2][i],
    }))
    const bs = [...shelf, ...books.slice(6)]
    const m = model(bs)
    const duels = pickMatchups(m, bs, ARCHETYPES, new Set(), 1000).filter((p) => p.item.kind === "duel")
    expect(duels.length).toBeGreaterThan(0)
    const rating = (id?: string) => bs.find((b) => b.id === id)!.rating ?? 0
    for (const p of duels) {
      const ra = rating(p.item.a.book_id)
      const rb = rating(p.item.b.book_id)
      expect(ra > 0 && rb > 0 && ra !== rb).toBe(false)
    }
    // The 4★–4★ tie is offered, and so is the unrated read book.
    const keys = new Set(duels.map((p) => pairKey(p.item.a, p.item.b)))
    expect(keys.has(pairKey(bookSideOf(shelf[0]), bookSideOf(shelf[1])))).toBe(true)
    expect(duels.some((p) => [p.item.a.book_id, p.item.b.book_id].includes(shelf[4].id))).toBe(true)
  })
})

describe("stopping", () => {
  it("stops below the threshold, with a reason", () => {
    expect(shouldStop([]).stop).toBe(true)
    const low = shouldStop([{ bits: 0.01 }, { bits: 0.02 }])
    expect(low.stop).toBe(true)
    expect(low.reason).toMatch(/0\.020 bits/)
    expect(shouldStop([{ bits: STOP_BITS + 0.01 }]).stop).toBe(false)
  })

  it("a prior-only deck is worth asking; a well-answered one stops", () => {
    const m0 = model(books)
    const first = pickTriageRound(m0, books)
    expect(shouldStop(first).stop).toBe(false)
    expect(first[0].bits).toBeGreaterThan(0.05)
    // Every book answered thrice over (rating, triage, plus duplicates) leaves little to learn.
    const many: BookRecord[] = []
    const log: FeedbackEntry[] = []
    for (let r = 0; r < 12; r++) {
      for (const b of books) {
        const copy = { ...b, id: `${b.id}-${r}`, title: `${b.title} ${r}` }
        const a = answered(copy, (["pass", "radar", "must"] as const)[(fnv1a(copy.id) >>> 0) % 3])
        many.push(a.book)
        log.push(a.log)
      }
    }
    const fresh = books.map((b) => ({ ...b, id: `fresh-${b.id}` }))
    const all = [...many, ...fresh]
    const m = model(all, { ...taste, feedback_history: log })
    // J7: author features now share the credit for each answer, so the tag
    // block shrinks less than before (0.29 here, was > 0.35).
    expect(certainty(m)).toBeGreaterThan(0.25)
    const round = pickTriageRound(m, all)
    expect(round[0].bits).toBeLessThan(first[0].bits)
  })
})

describe("performance (1,000 books)", () => {
  it("a triage round and a matchup round each take under ~200 ms", () => {
    const rand = mulberry32(fnv1a("calibration-perf"))
    const tags = Object.keys(taste.tag_weights)
    const big: BookRecord[] = Array.from({ length: 1000 }, (_, i) => {
      const own = [...tags].sort(() => rand() - 0.5).slice(0, 1 + Math.floor(rand() * 3))
      const read = i % 10 === 0
      return {
        id: `syn-${String(i).padStart(4, "0")}`,
        author: authors[i % authors.length].name,
        title: `Synthetic ${i}`,
        release_date: "2026-01-01",
        tags: own,
        embedding: Array.from({ length: 8 }, () => rand() - 0.5),
        ...(read ? { rating: 1 + Math.floor(rand() * 9) / 2, reading_status: "read" as const, read_date: "2026-02-01" } : {}),
      }
    })
    const m = model(big)
    pickTriageRound(m, big) // warm up the JIT
    pickMatchups(m, big)
    let t0 = performance.now()
    const tri = pickTriageRound(m, big)
    const tTri = performance.now() - t0
    t0 = performance.now()
    const mat = pickMatchups(m, big)
    const tMat = performance.now() - t0
    expect(tri.length).toBe(3)
    expect(mat.length).toBe(3)
    expect(tTri).toBeLessThan(200)
    expect(tMat).toBeLessThan(200)
  })
})

function bookSideOf(b: BookRecord) {
  return { title: b.title, book_id: b.id }
}

describe("sanity", () => {
  it("pairKey is order-independent and uses book ids when present", () => {
    expect(pairKey({ title: "X" }, { title: "Y" })).toBe(pairKey({ title: "Y" }, { title: "X" }))
    expect(pairKey({ title: "X", book_id: "1" }, { title: "Y" })).not.toBe(pairKey({ title: "X" }, { title: "Y" }))
  })
  it("pair questions use the pairwise noise", () => {
    const m = model(books)
    const d = sub(m.vectors.get(books[0].id)!, m.vectors.get(books[1].id)!)
    const v = dot(d, matVec(m.post.cov, d))
    expect(questionBits(m.post, d, "pair")).toBeCloseTo(ordinalInfoBits(dot(d, m.post.mean), v, NOISE.pair, [0]), 12)
  })
})
