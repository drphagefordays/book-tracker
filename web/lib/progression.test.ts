import { describe, expect, it } from "vitest"
import {
  ORBITAL_RANKS,
  PROGRESSION_SCALE_VERSION,
  buildOrbitalLadder,
  computePerihelionProgression,
  createBaselineProgressionRecord,
  detectProgressionEvents,
  getOrbitalRankByIndex,
  mergeProgressionRecords,
  normalizeProgressionRecord,
  progressionStorageKey,
  resolveOrbitalRank,
  syncProgressionRecord,
} from "./progression"
import type { Author, BookRecord, TasteData } from "./types"

function makeTaste(actions: string[] = []): TasteData {
  return {
    schema_version: 1,
    updated_at: "2026-12-13T00:00:00.000Z",
    email_threshold: 75,
    tier_base_scores: { core: 70, watchlist: 55, discovery: 40, muted: 0 },
    tag_weights: {
      "space-opera": { label: "Space Opera", weight: 1.4 },
      "hard-sf": { label: "Hard SF", weight: 1.3 },
      "cyberpunk": { label: "Cyberpunk", weight: 1.1 },
      "first-contact": { label: "First Contact", weight: 1.2 },
    },
    award_boosts: {},
    imprint_boosts: {},
    launch_week_boost: 5,
    feedback_history: actions.map((action, idx) => ({
      date: "2026-12-13",
      action,
      target: `target-${idx}`,
    })),
  }
}

function makeAuthors(count: number, mutedCount = 0): Author[] {
  const out: Author[] = []
  for (let i = 0; i < count; i++) {
    out.push({
      id: `author-${i}`,
      name: `Author ${i}`,
      tier: "core",
      affinity: 0.9,
      tags: ["space-opera"],
    })
  }
  for (let i = 0; i < mutedCount; i++) {
    out.push({
      id: `muted-${i}`,
      name: `Muted ${i}`,
      tier: "muted",
      affinity: 0,
      tags: ["space-opera"],
    })
  }
  return out
}

function makeBook(overrides: Partial<BookRecord> = {}): BookRecord {
  return {
    id: overrides.id ?? "book-1",
    title: overrides.title ?? "Test Novel",
    author: overrides.author ?? "Author 0",
    author_id: overrides.author_id ?? "author-0",
    release_date: overrides.release_date ?? "2026-05-01",
    tags: overrides.tags ?? ["space-opera"],
    ...overrides,
  }
}

describe("Perihelion expansive progression engine (v2)", () => {
  it("starts a blank profile at 0 TP / Rank 1 (Orbital Observer) and keeps starter rosters in early ranks", () => {
    const blank = computePerihelionProgression({
      authors: makeAuthors(0, 4),
      books: [],
      taste: makeTaste(),
    })
    expect(blank.points).toBe(0)
    expect(blank.rank.index).toBe(0)
    expect(blank.rank.id).toBe("orbital-observer")
    expect(blank.nextRank.id).toBe("telemetry-ensign")
    expect(blank.pointsToNextRank).toBe(175)

    // 28 starter authors with 0 books read should NOT rocket past Rank 1
    // 25*4 + 3*3 + 25 (20+ goal) + 35 (comm-fleet-20) = 169 TP -> Rank 1 (6 TP away from Rank 2!)
    const starter = computePerihelionProgression({
      authors: makeAuthors(28),
      books: [],
      taste: makeTaste(),
    })
    expect(starter.points).toBe(169)
    expect(starter.rank.index).toBe(0)
    expect(starter.rank.id).toBe("orbital-observer")
    expect(starter.pointsToNextRank).toBe(6)
  })

  it("rewards sustained reading, 3-tier review depth, subgenre mastery, and progressive commendations without early inflation", () => {
    const essayReview =
      "A breathtaking meditation on orbital mechanics, deep-time memory, and alien linguistics that never loses its emotional pulse from chapter one through the finale. " +
      "Its structural symmetry mirrors the twin generational arcs across relativistic light-years, grounding hard physics in deeply humane choices about trust, translation, and survival across hostile biospheres."
    expect(essayReview.length).toBeGreaterThanOrEqual(350)

    const books: BookRecord[] = [
      makeBook({
        id: "b1",
        rating: 5,
        reading_status: "read",
        user_note: essayReview,
        tags: ["space-opera", "first-contact"],
        is_cataloged: true,
      }),
      makeBook({
        id: "b2",
        rating: 4.5,
        reading_status: "read",
        user_note: "Crisp hard-SF pacing with unforgettable characters and rigorous worldbuilding.",
        tags: ["hard-sf"],
      }),
      makeBook({
        id: "b3",
        rating: 4,
        reading_status: "read",
        tags: ["cyberpunk"],
      }),
      makeBook({ id: "b4", reading_status: "reading" }),
      makeBook({ id: "b5", reading_status: "want" }),
    ]
    const summary = computePerihelionProgression({
      authors: makeAuthors(20),
      books,
      taste: makeTaste(["matchup", "triage", "pair"]),
    })

    // Breakdown verification:
    // Authors: 20*4 + 25 = 105
    // Author Engagement: 1 engaged (+10) + 1 devoted (+25) = 35
    // Ratings: 3*20 = 60
    // Reviews: 2*30 + 1*20 (depth) + 1*25 (essay) = 105
    // Reading: 3*35 + 1*8 + 1*3 = 116
    // Calibration: 3*8 = 24
    // Cataloged: 1*15 = 15
    // Sectors: 4 distinct * 15 = 60
    // Follows: 0
    // Commendations: first-signal(25) + first-log(25) + calibration(25) + fleet-20(35) + explorer-4(50) = 160
    // Total = 680 TP -> Rank 3 (Signal Scout, >= 400, < 750) — far below Fleet Navigator (3,800)!
    expect(summary.points).toBe(680)
    expect(summary.rank.id).toBe("signal-scout")
    expect(summary.rank.index).toBe(2)
    expect(summary.nextRank.id).toBe("trajectory-plotter")
  })

  it("expands continuously beyond Rank 12 into boundless Ascension tiers (Grand Heliarch II, III, IV...) and endless milestones", () => {
    const r12 = getOrbitalRankByIndex(11)
    expect(r12.id).toBe("grand-heliarch")
    expect(r12.minPoints).toBe(11000)

    const asc2 = getOrbitalRankByIndex(12)
    expect(asc2.title).toBe("Grand Heliarch II")
    expect(asc2.minPoints).toBe(13800)
    expect(asc2.ascensionLevel).toBe(1)

    const asc3 = getOrbitalRankByIndex(13)
    expect(asc3.title).toBe("Grand Heliarch III")
    expect(asc3.minPoints).toBe(17000)

    const asc4 = getOrbitalRankByIndex(14)
    expect(asc4.title).toBe("Grand Heliarch IV")
    expect(asc4.minPoints).toBe(20600)

    expect(resolveOrbitalRank(17500).title).toBe("Grand Heliarch III")
    const ladder = buildOrbitalLadder(13)
    expect(ladder[ladder.length - 1].title).toBe("Grand Heliarch V")

    // Verify endless 50-book & 25-review commendations appear automatically
    const longReview = "A deeply thoughtful, well-crafted science fiction classic with lasting resonance."
    const veteranBooks = Array.from({ length: 55 }, (_, i) =>
      makeBook({
        id: `vb-${i}`,
        rating: 4.5,
        reading_status: "read",
        user_note: i < 26 ? longReview : undefined,
        tags: ["space-opera"],
      })
    )
    const veteran = computePerihelionProgression({
      authors: makeAuthors(45),
      books: veteranBooks,
      taste: makeTaste(Array.from({ length: 30 }, () => "matchup")),
    })
    expect(veteran.commendations.some((c) => c.id === "comm-endless-read-50" && c.unlocked)).toBe(true)
    expect(veteran.commendations.some((c) => c.id === "comm-endless-read-75" && !c.unlocked)).toBe(true)
    expect(veteran.commendations.some((c) => c.id === "comm-endless-review-25" && c.unlocked)).toBe(true)
  })

  it("detects rank-up transitions idempotently and migrates legacy v1 records cleanly without blocking v2 celebrations", () => {
    const startSummary = computePerihelionProgression({
      authors: makeAuthors(28), // 169 TP (Rank 0, 6 TP below Rank 1)
      books: [],
      taste: makeTaste(),
    })
    const baseline = createBaselineProgressionRecord(startSummary)
    expect(baseline.scale_version).toBe(PROGRESSION_SCALE_VERSION)
    expect(baseline.highest_rank_celebrated).toBe(0)

    expect(detectProgressionEvents(startSummary.points, startSummary, baseline)).toBeNull()

    // Rate 1 book -> +20 rating + 15 sector + 10 engaged author + 25 first-signal = +70 TP -> 239 TP (Rank 1 Telemetry Ensign!)
    const nextSummary = computePerihelionProgression({
      authors: makeAuthors(28),
      books: [makeBook({ rating: 4.5, tags: ["space-opera"] })],
      taste: makeTaste(),
    })
    expect(nextSummary.points).toBe(239)
    const ev = detectProgressionEvents(startSummary.points, nextSummary, baseline)
    expect(ev?.pointDelta).toBe(70)
    expect(ev?.rankUp?.id).toBe("telemetry-ensign")
    expect(ev?.hundredStepCrossed).toBe(200)

    const synced = syncProgressionRecord(baseline, nextSummary)
    expect(detectProgressionEvents(nextSummary.points, nextSummary, synced)).toBeNull()

    // Legacy v1 record with inflated rank_index=6 should cleanly re-baseline on sync & lose to v2 on CRDT merge
    const legacyV1 = normalizeProgressionRecord({
      points: 2650,
      rank_index: 6,
      rank_id: "solar-commander",
      rank_title: "Solar Commander",
      highest_rank_celebrated: 6,
      highest_points_celebrated: 2600,
      celebrated_milestones: ["comm-first-signal"],
      updated_at: "2026-12-13T10:00:00.000Z",
    })!
    expect(legacyV1.scale_version).toBe(1)
    const migrated = syncProgressionRecord(legacyV1, startSummary)
    expect(migrated.scale_version).toBe(PROGRESSION_SCALE_VERSION)
    expect(migrated.highest_rank_celebrated).toBe(0)

    const mergedV2OverV1 = mergeProgressionRecords(synced, legacyV1)!
    expect(mergedV2OverV1.scale_version).toBe(PROGRESSION_SCALE_VERSION)
    expect(mergedV2OverV1.points).toBe(239)
  })

  it("merges v2 progression records monotonically and keeps all named ranks strictly ascending", () => {
    const local = normalizeProgressionRecord({
      scale_version: PROGRESSION_SCALE_VERSION,
      points: 820,
      rank_index: 3,
      rank_id: "trajectory-plotter",
      rank_title: "Trajectory Plotter",
      highest_rank_celebrated: 3,
      highest_points_celebrated: 800,
      celebrated_milestones: ["comm-first-signal", "comm-first-log"],
      updated_at: "2026-12-13T10:00:00.000Z",
    })!
    const remote = normalizeProgressionRecord({
      scale_version: PROGRESSION_SCALE_VERSION,
      points: 13850,
      rank_index: 12,
      rank_id: "grand-heliarch-2",
      rank_title: "Grand Heliarch II",
      highest_rank_celebrated: 12,
      highest_points_celebrated: 13500,
      celebrated_milestones: ["comm-first-signal", "comm-fleet-40"],
      updated_at: "2026-12-13T11:00:00.000Z",
    })!

    const merged = mergeProgressionRecords(local, remote)!
    expect(merged.points).toBe(13850)
    expect(merged.rank_index).toBe(12)
    expect(merged.rank_title).toBe("Grand Heliarch II")
    expect(merged.celebrated_milestones).toEqual(
      expect.arrayContaining(["comm-first-signal", "comm-first-log", "comm-fleet-40"])
    )

    expect(progressionStorageKey("default")).toBe("perihelion_progression_v1")
    expect(progressionStorageKey("alex")).toBe("perihelion_progression_alex_v1")
    for (let i = 1; i < ORBITAL_RANKS.length; i++) {
      expect(ORBITAL_RANKS[i].minPoints).toBeGreaterThan(ORBITAL_RANKS[i - 1].minPoints)
      expect(ORBITAL_RANKS[i].index).toBe(i)
    }
  })
})
