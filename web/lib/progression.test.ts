import { describe, expect, it } from "vitest"
import {
  ORBITAL_RANKS,
  computePerihelionProgression,
  createBaselineProgressionRecord,
  detectProgressionEvents,
  mergeProgressionRecords,
  normalizeProgressionRecord,
  progressionStorageKey,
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

describe("Perihelion progression engine", () => {
  it("starts a blank profile at 0 TP / Rank 1 (Orbital Observer) and ignores muted authors", () => {
    const summary = computePerihelionProgression({
      authors: makeAuthors(0, 4),
      books: [],
      taste: makeTaste(),
    })
    expect(summary.points).toBe(0)
    expect(summary.rank.index).toBe(0)
    expect(summary.rank.id).toBe("orbital-observer")
    expect(summary.nextRank?.id).toBe("signal-scout")
    expect(summary.pointsToNextRank).toBe(150)
    expect(summary.progressPct).toBe(0)
  })

  it("awards expected points for authors, 20+ roster goal bonus, ratings, depth reviews, reading statuses, calibration, and subgenre breadth", () => {
    const longReview =
      "A breathtaking meditation on orbital mechanics, deep-time memory, and alien linguistics that never loses its emotional pulse from chapter one through the finale."
    const books: BookRecord[] = [
      makeBook({
        id: "b1",
        rating: 5,
        reading_status: "read",
        user_note: longReview,
        tags: ["space-opera", "first-contact"],
        is_cataloged: true,
      }),
      makeBook({
        id: "b2",
        rating: 4.5,
        reading_status: "read",
        user_note: "Crisp hard-SF pacing with unforgettable characters.",
        tags: ["hard-sf"],
      }),
      makeBook({
        id: "b3",
        rating: 4,
        reading_status: "read",
        tags: ["cyberpunk"],
      }),
      makeBook({
        id: "b4",
        reading_status: "reading",
      }),
      makeBook({
        id: "b5",
        reading_status: "want",
      }),
    ]
    const summary = computePerihelionProgression({
      authors: makeAuthors(20),
      books,
      taste: makeTaste(["matchup", "triage", "pair"]),
    })

    // Breakdown verification:
    // Authors: 20*15 + 75 = 375
    // Ratings: 3*30 = 90
    // Reviews: 2*35 + 1*15 = 85
    // Reading: 3*40 + 1*10 + 1*5 = 135
    // Calibration: 3*15 = 45
    // Cataloged: 1*25 = 25
    // Sectors: 4 distinct tags * 25 = 100
    // Commendations: all 6 unlocked * 50 = 300
    // Total = 1155 TP -> Rank 5 (Astrogation Officer, >= 1100)
    expect(summary.points).toBe(1155)
    expect(summary.rank.id).toBe("astrogation-officer")
    expect(summary.rank.index).toBe(4)
    expect(summary.commendations.every((c) => c.unlocked)).toBe(true)
  })

  it("detects rank-up, commendation, and 100-TP threshold transitions idempotently", () => {
    const startSummary = computePerihelionProgression({
      authors: makeAuthors(8), // 120 TP (Rank 0)
      books: [],
      taste: makeTaste(),
    })
    const baseline = createBaselineProgressionRecord(startSummary)
    expect(baseline.highest_rank_celebrated).toBe(0)
    expect(baseline.highest_points_celebrated).toBe(100)

    // No change -> null
    expect(detectProgressionEvents(startSummary.points, startSummary, baseline)).toBeNull()

    // Rate a book -> +30 rating + 25 sector + 50 comm-first-signal = +105 TP -> 225 TP (Rank 1 Signal Scout!)
    const nextSummary = computePerihelionProgression({
      authors: makeAuthors(8),
      books: [makeBook({ rating: 4.5, tags: ["space-opera"] })],
      taste: makeTaste(),
    })
    expect(nextSummary.points).toBe(225)
    const ev = detectProgressionEvents(startSummary.points, nextSummary, baseline)
    expect(ev).not.toBeNull()
    expect(ev?.pointDelta).toBe(105)
    expect(ev?.rankUp?.id).toBe("signal-scout")
    expect(ev?.hundredStepCrossed).toBe(200)
    expect(ev?.newCommendations.map((c) => c.id)).toContain("comm-first-signal")

    // Syncing prevents duplicate replay on reload or re-evaluation
    const synced = syncProgressionRecord(baseline, nextSummary)
    expect(detectProgressionEvents(nextSummary.points, nextSummary, synced)).toBeNull()
  })

  it("merges progression records monotonically for Cloudflare Workers 409 conflict resolution", () => {
    const local = normalizeProgressionRecord({
      points: 420,
      rank_index: 2,
      rank_id: "trajectory-plotter",
      rank_title: "Trajectory Plotter",
      highest_rank_celebrated: 2,
      highest_points_celebrated: 400,
      celebrated_milestones: ["comm-first-signal", "comm-first-log"],
      updated_at: "2026-12-13T10:00:00.000Z",
    })!
    const remote = normalizeProgressionRecord({
      points: 720,
      rank_index: 3,
      rank_id: "deep-space-cartographer",
      rank_title: "Deep-Space Cartographer",
      highest_rank_celebrated: 3,
      highest_points_celebrated: 700,
      celebrated_milestones: ["comm-first-signal", "comm-fleet-20"],
      updated_at: "2026-12-13T11:00:00.000Z",
    })!

    const merged = mergeProgressionRecords(local, remote)!
    expect(merged.points).toBe(720)
    expect(merged.rank_index).toBe(3)
    expect(merged.rank_id).toBe("deep-space-cartographer")
    expect(merged.highest_rank_celebrated).toBe(3)
    expect(merged.highest_points_celebrated).toBe(700)
    expect(merged.celebrated_milestones).toEqual(
      expect.arrayContaining(["comm-first-signal", "comm-first-log", "comm-fleet-20"])
    )
    expect(merged.updated_at).toBe("2026-12-13T11:00:00.000Z")
  })

  it("isolates storage keys per profile and keeps ranks strictly ascending", () => {
    expect(progressionStorageKey("default")).toBe("perihelion_progression_v1")
    expect(progressionStorageKey("alex")).toBe("perihelion_progression_alex_v1")
    for (let i = 1; i < ORBITAL_RANKS.length; i++) {
      expect(ORBITAL_RANKS[i].minPoints).toBeGreaterThan(ORBITAL_RANKS[i - 1].minPoints)
      expect(ORBITAL_RANKS[i].index).toBe(i)
    }
  })
})
