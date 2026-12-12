import { describe, expect, it } from "vitest"
import type { BookRecord, TasteData, ThemesData } from "./types"
import { awardInfo } from "./honors"
import { buildModel } from "./model"
import { themeDistribution, CHILDREN_PER_PARENT } from "./themes"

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
