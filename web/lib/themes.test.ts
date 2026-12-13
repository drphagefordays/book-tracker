import { describe, expect, it } from "vitest"
import type { Author, BookRecord, ScoredBook, TasteData, ThemesData } from "./types"
import { awardInfo } from "./honors"
import { buildModel } from "./model"
import { scoreBooks } from "./scoring"
import {
  buildDynamicThemes,
  CHILDREN_PER_PARENT,
  FRONTIER_MATCH_CUTOFF,
  HORIZON_MAX_CUTOFF,
  horizonCutoff,
  pickHorizonNudges,
  themeDistribution,
  themeSearchQuery,
} from "./themes"

const boostOf = (k: string) => awardInfo(k).boost
const tw = (label: string, weight: number) => ({ label, weight })
const taste: TasteData = {
  schema_version: 2,
  updated_at: "2026-12-01",
  email_threshold: 73,
  tier_base_scores: {},
  tag_weights: {
    "climate-sf": tw("Climate SF", 1.6),
    "space-opera": tw("Space Opera", 1.0),
    "hard-sf": tw("Hard SF", 0.6),
    "pirates": tw("Space pirates", 1.25),
  },
  award_boosts: {},
  imprint_boosts: {},
  launch_week_boost: 0,
  feedback_history: [],
}
const b = (id: string, tags: string[], extra: Partial<BookRecord> = {}): BookRecord => ({
  id,
  title: id,
  author: `A ${id}`,
  release_date: "2027-01-01",
  tags,
  ...extra,
})
const books: BookRecord[] = [
  b("c1", ["climate-sf"], { theme_probs: { solarpunk: 0.9 } }),
  b("c2", ["climate-sf"], { theme_probs: { solarpunk: 0.8, drowned: 0.7 } }),
  b("c3", ["climate-sf"], { theme_probs: { drowned: 0.2 } }),
  b("s1", ["space-opera", "pirates"]),
  b("s2", ["space-opera"]),
  b("s3", ["space-opera"]),
  b("s4", ["space-opera"]),
  b("h1", ["hard-sf"]),
]
const themes: ThemesData = {
  schema_version: 2,
  updated_at: "",
  themes: [
    { key: "solarpunk", label: "Solarpunk", parent: "climate-sf", status: "active", added: "2026-12-01" },
    { key: "drowned", label: "Drowned worlds", parent: "climate-sf", status: "active", added: "2026-12-01" },
    { key: "cand", label: "Cand", parent: "climate-sf", status: "candidate", added: "2026-12-01" },
  ],
}
const m = buildModel({ books, authors: [], taste, awardBoostOf: boostOf, themes, today: "2026-12-12" })

describe("themeDistribution (F6 data)", () => {
  const d = themeDistribution(m, m.themes!, 8, { taste })

  it("ranks parents by weight × support, children under their parent, candidates hidden", () => {
    // climate: w̄ = mean(1.6, 1.0, 0.6) = 1.067 → weight 1.6, support 3 → 4.8; space opera 1.0 × 4 = 4.0; hard 0.6 × 1.
    expect(d.map((a) => a.key)).toEqual(["climate-sf", "space-opera", "hard-sf"])
    const climate = d[0]
    expect(climate.children.map((c) => c.key)).toEqual(["solarpunk", "drowned"])
    expect(climate.children[0]).toMatchObject({ kind: "child", feature: "theme", weight: 1.6, support: 2, rated: 0, frontier: true })
    // Child sd = √(0.25² + 0.15²)/0.5 at the prior (independent).
    expect(climate.children[0].sd).toBeCloseTo(Math.sqrt(0.25 ** 2 + 0.15 ** 2) / 0.5, 2)
    // A migrated custom theme (tag-backed) is a child of its co-occurrence parent.
    expect(d[1].children[0]).toMatchObject({ key: "pirates", feature: "tag", label: "Space pirates", support: 1 })
    expect(d.flatMap((a) => a.children).some((c) => c.key === "cand")).toBe(false)
  })

  it("is deterministic, respects n and the children cap", () => {
    expect(themeDistribution(m, m.themes!, 8, { taste })).toEqual(d)
    expect(themeDistribution(m, m.themes!, 1, { taste })).toHaveLength(1)
    expect(themeDistribution(m, m.themes!, 8, { taste, childrenPerParent: 1 })[0].children).toHaveLength(1)
    expect(CHILDREN_PER_PARENT).toBe(3)
  })

  it("moves a child away from its parent once rated books carry it", () => {
    const rated = books.map((x) => (x.id === "c1" ? { ...x, reading_status: "read" as const, rating: 5 } : x))
    const r = buildModel({ books: rated, authors: [], taste, awardBoostOf: boostOf, themes, today: "2026-12-12" })
    const dd = themeDistribution(r, r.themes!, 8, { taste })
    const climate = dd.find((a) => a.key === "climate-sf")!
    const solar = climate.children.find((c) => c.key === "solarpunk")!
    expect(solar.rated).toBe(1)
    expect(solar.weight).toBeGreaterThan(climate.weight)
  })
})

describe("Theme Horizons & stretch nudges (plan J1/J2)", () => {
  const authors: Author[] = [
    { id: "core-a", name: "Core Author", tier: "core", affinity: 5, tags: ["hard-sf"] },
    { id: "core-b", name: "Other Core", tier: "core", affinity: 5, tags: ["space-opera"] },
  ]
  const testTaste: TasteData = {
    ...taste,
    tag_weights: {
      ...taste.tag_weights,
      "biopunk-ecology": tw("Biopunk & Bio-Architecture", 1.0),
      "weird-slipstream": tw("New Weird & Slipstream", 1.0),
    },
  }
  const mk = (id: string, author: string, tags: string[], extra: Partial<BookRecord> = {}): BookRecord => ({
    id,
    title: id,
    author,
    release_date: "2027-01-01",
    tags,
    ...extra,
  })
  const pool: BookRecord[] = [
    mk("read-1", "Core Author", ["hard-sf"], { author_id: "core-a", reading_status: "read", rating: 5 }),
    mk("read-2", "Core Author", ["hard-sf"], { author_id: "core-a", reading_status: "read", rating: 4.5 }),
    mk("high-core", "Core Author", ["hard-sf"], { author_id: "core-a" }),
    mk("core-2", "Other Core", ["space-opera"], { author_id: "core-b" }),
    mk("bio-1", "Jeff VanderMeer", ["biopunk-ecology"]),
    mk("bio-2", "Sue Burke", ["biopunk-ecology"]),
    mk("bio-3", "Sue Burke", ["biopunk-ecology", "climate-sf"]),
    mk("weird-1", "Vajra Chandrasekera", ["weird-slipstream"]),
    mk("liked-1", "Liked Person", ["weird-slipstream"], { user_signal: "liked" }),
  ]
  const model = buildModel({ books: pool, authors, taste: testTaste, awardBoostOf: boostOf, today: "2026-12-13" })
  const scored = scoreBooks(pool, authors, testTaste, "2026-12-13", model)
  const ctx = { model, week: "2026-W50" }

  it("classifies themes as frontier by evidence, not by a fixed list", () => {
    const dynamic = buildDynamicThemes(testTaste, scored, authors)
    const kind = (k: string) => dynamic.find((t) => t.key === k)!.horizonKind
    expect(kind("biopunk-ecology")).toBe("frontier") // only untracked authors, nothing read
    expect(kind("hard-sf")).toBe("core") // read, rated and tracked
    const bio = dynamic.find((t) => t.key === "biopunk-ecology")!
    expect(bio.newAuthorCount).toBe(3)
  })

  it("builds the nudges from the stretch lane's list: one per author, never elected, all in the lane", () => {
    const cut = horizonCutoff(scored)
    const nudges = pickHorizonNudges(scored, authors, testTaste, 4, cut, ctx)
    expect(nudges.length).toBeGreaterThan(0)
    expect(nudges.every((n) => n.book.match_score < cut)).toBe(true)
    expect(nudges.map((n) => n.book.id)).not.toContain("liked-1")
    const authorsSeen = nudges.map((n) => n.book.author)
    expect(new Set(authorsSeen).size).toBe(authorsSeen.length)
    expect(nudges.every((n) => n.reason.length > 0)).toBe(true)
    // Deterministic within a week (seeded draws).
    expect(pickHorizonNudges(scored, authors, testTaste, 4, cut, ctx)).toEqual(nudges)
    // No model, no nudges: there are no hand weights left to fall back on.
    expect(pickHorizonNudges(scored, authors, testTaste, 4, cut)).toEqual([])
    expect(themeSearchQuery("biopunk-ecology", "Biopunk")).toContain("biopunk")
  })
})

describe("horizonCutoff: the stretch lane never empties", () => {
  const b = (match_score: number, extra: Partial<ScoredBook> = {}) =>
    ({ match_score, ...extra }) as Pick<ScoredBook, "match_score" | "user_signal" | "reading_status">

  it("stays at 75 when at least a fifth of the unread books are under 75%", () => {
    const books = [54, 60, 70, 76, 80, 82, 84, 88, 90, 91].map((x) => b(x))
    expect(horizonCutoff(books)).toBe(FRONTIER_MATCH_CUTOFF)
  })

  it("rises to take the lowest fifth (min 3, ties included) when nothing is under 75%", () => {
    const books = [76, 77, 77, 79, 80, 81, 83, 85, 88, 92].map((x) => b(x))
    // k = max(3, ceil(0.2·10)) = 3 → third-lowest is 77 → cut 78 takes 76, 77, 77
    const cut = horizonCutoff(books)
    expect(cut).toBe(78)
    expect(books.filter((x) => x.match_score < cut)).toHaveLength(3)
  })

  it("ignores read, dnf, dismissed and elected books and caps the cut-off", () => {
    const books = [
      b(50, { reading_status: "read" }),
      b(51, { reading_status: "dnf" }),
      b(52, { user_signal: "dismissed" }),
      b(53, { user_signal: "liked" }),
      ...[88, 90, 92, 95].map((x) => b(x)),
    ]
    expect(horizonCutoff(books)).toBe(HORIZON_MAX_CUTOFF)
    expect(horizonCutoff([])).toBe(FRONTIER_MATCH_CUTOFF)
  })

  it("keeps the lane and the nudges non-empty for an onboarded all-core profile", () => {
    // Onboarding marks every chosen author core (+0.5★ prior), so an
    // otherwise-unknown book predicts ≈ 4.3★ ± 0.9 → P(≥4★) ≈ 73%, and any
    // liked tag pushes it over 75. This is the profile that showed 0 books.
    const tags = Object.keys(taste.tag_weights)
    const authors: Author[] = tags.map((t, i) => ({ id: `a${i}`, name: `Author ${i}`, tier: "core", affinity: 5, tags: [t] }))
    const books: BookRecord[] = tags.flatMap((t, i) =>
      [0, 1, 2].map((j) => ({
        id: `b${i}-${j}`,
        title: `Book ${i}-${j}`,
        author: `Author ${i}`,
        author_id: `a${i}`,
        release_date: "2027-03-01",
        tags: [t],
        // The reader has read and loved one earlier book by each favourite author.
        ...(j === 0 ? { reading_status: "read" as const, rating: 5, finished_date: "2026-11-01" } : {}),
      }))
    )
    const scored = scoreBooks(books, authors, taste, "2026-12-13")
    const unread = scored.filter((x) => x.reading_status !== "read")
    expect(unread.filter((x) => x.match_score < FRONTIER_MATCH_CUTOFF)).toHaveLength(0) // the old, empty lane
    const cut = horizonCutoff(scored)
    expect(cut).toBeGreaterThan(FRONTIER_MATCH_CUTOFF)
    expect(unread.filter((x) => x.match_score < cut).length).toBeGreaterThan(0)
    const model = buildModel({ books, authors, taste, awardBoostOf: boostOf, today: "2026-12-13" })
    expect(pickHorizonNudges(scored, authors, taste, 6, cut, { model, week: "2026-W50" }).length).toBeGreaterThan(0)
  })
})
