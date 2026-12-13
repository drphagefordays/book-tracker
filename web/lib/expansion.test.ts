import { describe, expect, it } from "vitest"
import fs from "node:fs"
import path from "node:path"
import type { Author, TasteData } from "./types"
import { buildModel } from "./model"
import {
  AUTHOR_GOAL_MIN,
  pickExpansionTargetTags,
  seedTasteFromRoster,
  suggestExpansionAuthors,
} from "./expansion"

const readTaste = (): TasteData =>
  JSON.parse(fs.readFileSync(path.join(__dirname, "../../data/taste.json"), "utf-8")) as TasteData

describe("expansion engine & roster prior seeding", () => {
  it("exports a soft minimum goal of 20 authors", () => {
    expect(AUTHOR_GOAL_MIN).toBe(20)
  })

  it("seedTasteFromRoster gently shifts tag weights toward chosen roster without mutating input", () => {
    const baseTaste = readTaste()
    const tagKeys = Object.keys(baseTaste.tag_weights)
    const favTag = tagKeys[0]
    const otherTag = tagKeys[1]

    // Reset weights to neutral 1.0 to test direction cleanly
    const neutralTaste: TasteData = {
      ...baseTaste,
      tag_weights: Object.fromEntries(
        tagKeys.map((k) => [k, { ...baseTaste.tag_weights[k], weight: 1.0 }])
      ),
      feedback_history: [],
    }
    const picked: Author[] = Array.from({ length: 6 }, (_, i) => ({
      id: `picked-${i}`,
      name: `Picked Author ${i}`,
      tier: "core",
      affinity: 5,
      tags: [favTag],
    }))

    const seeded = seedTasteFromRoster(neutralTaste, picked)
    expect(neutralTaste.tag_weights[favTag].weight).toBe(1.0)
    expect(seeded.tag_weights[favTag].weight).toBeGreaterThan(1.0)
    expect(seeded.tag_weights[favTag].weight).toBeLessThanOrEqual(1.85)
    expect(seeded.tag_weights[otherTag].weight).toBeLessThan(seeded.tag_weights[favTag].weight)
  })

  it("suggestExpansionAuthors returns opt-in bridge + frontier suggestions and excludes tracked, muted, and dismissed authors", () => {
    const baseTaste = readTaste()
    const tagKeys = Object.keys(baseTaste.tag_weights)
    const [t0, t1, t2, t3] = tagKeys

    const roster: Author[] = [
      { id: "anchor-a", name: "Anchor Alpha", tier: "core", affinity: 5, tags: [t0, t1], similar_to: ["bridge-one"] },
      { id: "anchor-b", name: "Anchor Beta", tier: "core", affinity: 5, tags: [t0] },
      { id: "muted-one", name: "Muted Voice", tier: "muted", affinity: 1, tags: [t0, t2] },
    ]

    const model = buildModel({
      books: [],
      authors: roster,
      taste: baseTaste,
      awardBoostOf: () => "",
      today: "2026-12-13",
    })

    const targetTags = pickExpansionTargetTags({ model, authors: roster, taste: baseTaste })
    expect(targetTags.length).toBeGreaterThan(0)

    const suggestions = suggestExpansionAuthors({
      model,
      authors: roster,
      books: [],
      taste: baseTaste,
      candidatePool: [
        { id: "anchor-a", name: "Anchor Alpha", tags: [t0, t1] },
        { id: "muted-one", name: "Muted Voice", tags: [t0, t2] },
        { id: "dismissed-one", name: "Dismissed Voice", tags: [t0, t1] },
        { id: "bridge-one", name: "Bridge Author", tags: [t0, t1], notableWork: "Bridge Novel" },
        { id: "frontier-one", name: "Frontier Author", tags: [t2, t3], notableWork: "Frontier Novel" },
        { id: "frontier-two", name: "Second Frontier", tags: [t1, t3], notableWork: "Another Novel" },
      ],
      dismissedIds: new Set(["dismissed-one"]),
      limit: 4,
    })

    const ids = suggestions.map((s) => s.id)
    expect(ids).not.toContain("anchor-a")
    expect(ids).not.toContain("muted-one")
    expect(ids).not.toContain("dismissed-one")
    expect(ids).toContain("bridge-one")
    expect(ids).toContain("frontier-one")
    expect(suggestions.every((s) => s.reason.length > 0)).toBe(true)
    const bridge = suggestions.find((s) => s.id === "bridge-one")!
    expect(bridge.kind).toBe("bridge")
    expect(bridge.reason).toContain("Anchor Alpha")
  })
})
