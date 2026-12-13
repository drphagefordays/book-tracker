/*
 * Perihelion — Orbital Telemetry (TP) & Deep-Space Navigator Rank System.
 *
 * Points and ranks are computed deterministically from each profile's live
 * library state (authors selected, books rated/reviewed/finished, taste
 * calibration, hand-logged books, subgenre breadth, and mission commendations),
 * while a compact, CRDT-mergeable `ProgressionRecord` is persisted per profile
 * inside `localStorage`, local `.json` backups, and the E2E-encrypted
 * Cloudflare Workers sync vault (`MemoryFileEnvelope.progression`).
 *
 * Never mutates or distorts the Bayesian recommendation model (`lib/model/`).
 */
import type { Author, BookRecord, TasteData } from "./types"
import type { FollowState } from "./follows"
import { AUTHOR_GOAL_MIN } from "./expansion"

export type PerihelionAnimationKind =
  | "none"
  | "sonar-ping"
  | "trajectory-arc"
  | "constellation-lock"
  | "plasma-shockwave"
  | "hyperdrive-streaks"
  | "perihelion-flare"
  | "supernova-alignment"

export interface OrbitalRank {
  index: number
  id: string
  title: string
  shortTitle: string
  minPoints: number
  motto: string
  accentHex: string
  animation: PerihelionAnimationKind
  animationLabel: string
}

export const ORBITAL_RANKS: readonly OrbitalRank[] = [
  {
    index: 0,
    id: "orbital-observer",
    title: "Orbital Observer",
    shortTitle: "Observer",
    minPoints: 0,
    motto: "First sensor lock on the ecliptic.",
    accentHex: "#94a3b8",
    animation: "none",
    animationLabel: "Baseline Sensor Lock",
  },
  {
    index: 1,
    id: "signal-scout",
    title: "Signal Scout",
    shortTitle: "Scout",
    minPoints: 150,
    motto: "Tracking live transmissions across nearby sectors.",
    accentHex: "#38bdf8",
    animation: "sonar-ping",
    animationLabel: "Sonar Ping Sweep",
  },
  {
    index: 2,
    id: "trajectory-plotter",
    title: "Trajectory Plotter",
    shortTitle: "Plotter",
    minPoints: 350,
    motto: "Charting launch windows and calibrating orbital drift.",
    accentHex: "#22d3ee",
    animation: "trajectory-arc",
    animationLabel: "Orbital Vector Ignition",
  },
  {
    index: 3,
    id: "deep-space-cartographer",
    title: "Deep-Space Cartographer",
    shortTitle: "Cartographer",
    minPoints: 650,
    motto: "Mapping star-charts across adjacent speculative sectors.",
    accentHex: "#34d399",
    animation: "constellation-lock",
    animationLabel: "Constellation Lock",
  },
  {
    index: 4,
    id: "astrogation-officer",
    title: "Astrogation Officer",
    shortTitle: "Astrogator",
    minPoints: 1100,
    motto: "Precision posterior locked across deep-time canons.",
    accentHex: "#818cf8",
    animation: "plasma-shockwave",
    animationLabel: "Plasma Ring Shockwave",
  },
  {
    index: 5,
    id: "fleet-navigator",
    title: "Fleet Navigator",
    shortTitle: "Navigator",
    minPoints: 1750,
    motto: "Commanding a veteran fleet of tracked authors & series.",
    accentHex: "#c084fc",
    animation: "hyperdrive-streaks",
    animationLabel: "Hyperdrive Star-Streak",
  },
  {
    index: 6,
    id: "solar-commander",
    title: "Solar Commander",
    shortTitle: "Commander",
    minPoints: 2600,
    motto: "At closest approach to the speculative horizon.",
    accentHex: "#f59e0b",
    animation: "perihelion-flare",
    animationLabel: "Perihelion Solar Flare",
  },
  {
    index: 7,
    id: "grand-heliarch",
    title: "Grand Heliarch",
    shortTitle: "Heliarch",
    minPoints: 3800,
    motto: "Sovereign keeper of the Perihelion orbital bridge.",
    accentHex: "#fbbf24",
    animation: "supernova-alignment",
    animationLabel: "Supernova Alignment",
  },
] as const

export interface ProgressionBreakdownItem {
  id: string
  label: string
  count: number
  points: number
  hint: string
}

export interface MissionCommendation {
  id: string
  patchId: string
  label: string
  criteria: string
  bonusPoints: number
  unlocked: boolean
}

export interface ProgressionSummary {
  points: number
  rank: OrbitalRank
  nextRank: OrbitalRank | null
  pointsIntoRank: number
  pointsToNextRank: number
  progressPct: number
  breakdown: ProgressionBreakdownItem[]
  commendations: MissionCommendation[]
  milestonesReached: string[]
  nextActions: { label: string; reward: string }[]
}

/**
 * Persisted per-profile progression snapshot saved in localStorage,
 * linked `.json` backups, and E2E-encrypted Cloudflare Workers vaults.
 */
export interface ProgressionRecord {
  points: number
  rank_index: number
  rank_id: string
  rank_title: string
  highest_rank_celebrated: number
  highest_points_celebrated: number
  celebrated_milestones: string[]
  updated_at: string
}

export interface ProgressionCelebrationEvent {
  pointDelta: number
  totalPoints: number
  rankUp: OrbitalRank | null
  newCommendations: MissionCommendation[]
  milestoneBanner: { id: string; title: string; subtitle: string; animation: PerihelionAnimationKind } | null
  hundredStepCrossed: number | null
}

const CALIBRATION_ACTIONS = new Set([
  "matchup",
  "pair",
  "calibrate-must",
  "calibrate-maybe",
  "calibrate-pass",
  "triage",
])

/**
 * Deterministic computation of Perihelion Telemetry Points (TP), Orbital Rank,
 * Mission Commendations, and category breakdown from live profile state.
 */
export function computePerihelionProgression(input: {
  authors: readonly Author[]
  books: readonly BookRecord[]
  taste: TasteData
  follows?: FollowState | null
}): ProgressionSummary {
  const activeAuthors = input.authors.filter((a) => a.tier !== "muted")
  const authorCount = activeAuthors.length
  const authorPoints =
    Math.min(authorCount, 25) * 15 + Math.max(0, authorCount - 25) * 10
  const rosterGoalMet = authorCount >= AUTHOR_GOAL_MIN
  const rosterGoalPoints = rosterGoalMet ? 75 : 0

  const ratedBooks = input.books.filter((b) => (b.rating ?? 0) > 0)
  const ratedPoints = ratedBooks.length * 30

  let reviewCount = 0
  let deepReviewCount = 0
  for (const b of input.books) {
    const note = (b.user_note ?? "").trim()
    if (note.length >= 12) {
      reviewCount++
      if (note.length >= 120) deepReviewCount++
    }
  }
  const reviewPoints = reviewCount * 35 + deepReviewCount * 15

  const readBooks = input.books.filter((b) => b.reading_status === "read")
  const readingBooks = input.books.filter((b) => b.reading_status === "reading")
  const queuedBooks = input.books.filter(
    (b) => b.reading_status === "want" || (b.user_signal === "liked" && b.reading_status !== "read")
  )
  const readingPoints = readBooks.length * 40 + readingBooks.length * 10 + queuedBooks.length * 5

  const catalogedBooks = input.books.filter((b) => b.is_cataloged)
  const catalogedPoints = catalogedBooks.length * 25

  const calCount = (input.taste.feedback_history ?? []).filter((f) =>
    CALIBRATION_ACTIONS.has(f.action)
  ).length
  const calPoints = Math.min(calCount, 30) * 15 + Math.max(0, calCount - 30) * 5

  const knownTags = new Set(Object.keys(input.taste.tag_weights ?? {}))
  const exploredSectors = new Set<string>()
  for (const b of input.books) {
    if ((b.rating ?? 0) > 0 || b.reading_status === "read") {
      for (const t of b.tags ?? []) {
        if (knownTags.size === 0 || knownTags.has(t)) exploredSectors.add(t)
      }
    }
  }
  const sectorPoints = exploredSectors.size * 25

  const followedCount = Object.keys(input.follows?.authors ?? {}).length

  const commendations: MissionCommendation[] = [
    {
      id: "comm-first-signal",
      patchId: "patch-1",
      label: "First Telemetry Lock",
      criteria: "Rate your first book (1–5★)",
      bonusPoints: 50,
      unlocked: ratedBooks.length >= 1,
    },
    {
      id: "comm-first-log",
      patchId: "patch-2",
      label: "Field Log Author",
      criteria: "Write a review or personal note (12+ chars) on a book",
      bonusPoints: 50,
      unlocked: reviewCount >= 1,
    },
    {
      id: "comm-calibration",
      patchId: "patch-3",
      label: "Taste Calibrator",
      criteria: "Complete at least 3 Taste Calibration picks",
      bonusPoints: 50,
      unlocked: calCount >= 3,
    },
    {
      id: "comm-fleet-20",
      patchId: "patch-4",
      label: "Fleet Assembled",
      criteria: `Track ${AUTHOR_GOAL_MIN}+ active authors on your radar`,
      bonusPoints: 50,
      unlocked: rosterGoalMet,
    },
    {
      id: "comm-completions",
      patchId: "patch-5",
      label: "Deep-Space Reader",
      criteria: "Mark at least 3 books as Read",
      bonusPoints: 50,
      unlocked: readBooks.length >= 3,
    },
    {
      id: "comm-explorer",
      patchId: "patch-6",
      label: "Multi-Sector Explorer",
      criteria: "Rate or finish books across 3+ distinct subgenres",
      bonusPoints: 50,
      unlocked: exploredSectors.size >= 3,
    },
  ]

  const commendationPoints = commendations.reduce(
    (sum, c) => sum + (c.unlocked ? c.bonusPoints : 0),
    0
  )

  const breakdown: ProgressionBreakdownItem[] = [
    {
      id: "authors",
      label: "Authors Tracked",
      count: authorCount,
      points: authorPoints + rosterGoalPoints,
      hint: rosterGoalMet
        ? "+15 TP (first 25), +10 TP beyond · +75 TP 20-author bonus earned"
        : `+15 TP per author · +75 TP bonus at ${AUTHOR_GOAL_MIN} authors`,
    },
    {
      id: "ratings",
      label: "Books Rated",
      count: ratedBooks.length,
      points: ratedPoints,
      hint: "+30 TP per rated book",
    },
    {
      id: "reviews",
      label: "Reviews & Field Notes",
      count: reviewCount,
      points: reviewPoints,
      hint: "+35 TP per review (+15 TP depth bonus for 120+ chars)",
    },
    {
      id: "reading",
      label: "Reading & Finished",
      count: readBooks.length,
      points: readingPoints,
      hint: "+40 TP Read · +10 TP Reading · +5 TP Want/Saved",
    },
    {
      id: "calibration",
      label: "Taste Calibration",
      count: calCount,
      points: calPoints,
      hint: "+15 TP per pick (first 30), +5 TP after",
    },
    {
      id: "cataloged",
      label: "Hand-Logged Books",
      count: catalogedBooks.length,
      points: catalogedPoints,
      hint: "+25 TP per manually logged book",
    },
    {
      id: "sectors",
      label: "Subgenre Reach",
      count: exploredSectors.size,
      points: sectorPoints,
      hint: "+25 TP per distinct subgenre rated or finished",
    },
    {
      id: "commendations",
      label: "Mission Commendations",
      count: commendations.filter((c) => c.unlocked).length,
      points: commendationPoints,
      hint: `+50 TP each (${followedCount} authors followed)`,
    },
  ]

  const points = breakdown.reduce((sum, row) => sum + row.points, 0)

  let rank = ORBITAL_RANKS[0]
  for (const r of ORBITAL_RANKS) {
    if (points >= r.minPoints) rank = r
  }
  const nextRank = ORBITAL_RANKS[rank.index + 1] ?? null
  const pointsIntoRank = points - rank.minPoints
  const span = nextRank ? Math.max(1, nextRank.minPoints - rank.minPoints) : 1
  const pointsToNextRank = nextRank ? Math.max(0, nextRank.minPoints - points) : 0
  const progressPct = nextRank
    ? Math.max(0, Math.min(100, Math.round((pointsIntoRank / span) * 100)))
    : 100

  const milestonesReached: string[] = []
  if (rosterGoalMet) milestonesReached.push("roster-20")
  for (const c of commendations) {
    if (c.unlocked) milestonesReached.push(c.id)
  }

  const nextActions: { label: string; reward: string }[] = []
  if (!rosterGoalMet) {
    nextActions.push({
      label: `Track ${AUTHOR_GOAL_MIN - authorCount} more ${AUTHOR_GOAL_MIN - authorCount === 1 ? "author" : "authors"} to hit your 20+ fleet goal`,
      reward: "+15 TP each & +75 TP bonus",
    })
  }
  if (reviewCount < Math.max(3, ratedBooks.length)) {
    nextActions.push({
      label: "Add a written review or field note in any book's Dossier",
      reward: "+35 TP (+15 TP for 120+ chars)",
    })
  }
  nextActions.push({
    label: "Rate a finished or backlist sci-fi novel",
    reward: "+30 TP (+40 TP if marked Read)",
  })
  if (exploredSectors.size < Math.min(5, knownTags.size || 5)) {
    nextActions.push({
      label: "Explore & rate a book from an uncharted subgenre",
      reward: "+25 TP sector bonus",
    })
  }

  return {
    points,
    rank,
    nextRank,
    pointsIntoRank,
    pointsToNextRank,
    progressPct,
    breakdown,
    commendations,
    milestonesReached,
    nextActions: nextActions.slice(0, 3),
  }
}

export function createBaselineProgressionRecord(summary: ProgressionSummary): ProgressionRecord {
  return {
    points: summary.points,
    rank_index: summary.rank.index,
    rank_id: summary.rank.id,
    rank_title: summary.rank.title,
    highest_rank_celebrated: summary.rank.index,
    highest_points_celebrated: Math.floor(summary.points / 100) * 100,
    celebrated_milestones: [...summary.milestonesReached],
    updated_at: new Date().toISOString(),
  }
}

export function syncProgressionRecord(
  existing: ProgressionRecord | null | undefined,
  summary: ProgressionSummary
): ProgressionRecord {
  if (!existing) return createBaselineProgressionRecord(summary)
  const mergedMilestones = Array.from(
    new Set([...(existing.celebrated_milestones ?? []), ...summary.milestonesReached])
  )
  return {
    points: summary.points,
    rank_index: summary.rank.index,
    rank_id: summary.rank.id,
    rank_title: summary.rank.title,
    highest_rank_celebrated: Math.max(existing.highest_rank_celebrated, summary.rank.index),
    highest_points_celebrated: Math.max(
      existing.highest_points_celebrated,
      Math.floor(summary.points / 100) * 100
    ),
    celebrated_milestones: mergedMilestones,
    updated_at: new Date().toISOString(),
  }
}

/**
 * Pure transition detector: compares live `next` summary against the profile's
 * persisted `celebrated` record so each rank-up, commendation, and 100-TP
 * threshold fires at most once per profile (never replaying on reload/toggle).
 */
export function detectProgressionEvents(
  prevPoints: number,
  next: ProgressionSummary,
  celebrated: ProgressionRecord
): ProgressionCelebrationEvent | null {
  const pointDelta = next.points - prevPoints
  const rankUp =
    next.rank.index > celebrated.highest_rank_celebrated ? next.rank : null

  const seenMilestones = new Set(celebrated.celebrated_milestones ?? [])
  const newCommendations = next.commendations.filter(
    (c) => c.unlocked && !seenMilestones.has(c.id)
  )

  let milestoneBanner: ProgressionCelebrationEvent["milestoneBanner"] = null
  if (!rankUp && next.milestonesReached.includes("roster-20") && !seenMilestones.has("roster-20")) {
    milestoneBanner = {
      id: "roster-20",
      title: "Fleet Assembled · 20+ Authors",
      subtitle: "Goal minimum reached · +75 TP bonus telemetry locked in",
      animation: "sonar-ping",
    }
  } else if (!rankUp && newCommendations.length > 0) {
    const first = newCommendations[0]
    milestoneBanner = {
      id: first.id,
      title: `Commendation Unlocked · ${first.label}`,
      subtitle: `${first.criteria} (+${first.bonusPoints} TP)`,
      animation: "trajectory-arc",
    }
  }

  const nextHundred = Math.floor(next.points / 100) * 100
  const hundredStepCrossed =
    nextHundred > 0 && nextHundred > celebrated.highest_points_celebrated
      ? nextHundred
      : null

  if (pointDelta <= 0 && !rankUp && !milestoneBanner && !hundredStepCrossed) {
    return null
  }

  return {
    pointDelta: Math.max(0, pointDelta),
    totalPoints: next.points,
    rankUp,
    newCommendations,
    milestoneBanner,
    hundredStepCrossed,
  }
}

/**
 * Monotonic CRDT merge for Cloudflare Workers 409 conflict resolution and
 * cross-device profile merges.
 */
export function mergeProgressionRecords(
  local?: ProgressionRecord,
  remote?: ProgressionRecord
): ProgressionRecord | undefined {
  if (!local && !remote) return undefined
  if (!local) return remote
  if (!remote) return local
  const bestPoints = Math.max(local.points, remote.points)
  const bestRankIndex = Math.max(local.rank_index, remote.rank_index)
  const rank = ORBITAL_RANKS[Math.min(bestRankIndex, ORBITAL_RANKS.length - 1)] ?? ORBITAL_RANKS[0]
  return {
    points: bestPoints,
    rank_index: rank.index,
    rank_id: rank.id,
    rank_title: rank.title,
    highest_rank_celebrated: Math.max(local.highest_rank_celebrated, remote.highest_rank_celebrated),
    highest_points_celebrated: Math.max(
      local.highest_points_celebrated,
      remote.highest_points_celebrated
    ),
    celebrated_milestones: Array.from(
      new Set([...(remote.celebrated_milestones ?? []), ...(local.celebrated_milestones ?? [])])
    ),
    updated_at:
      (local.updated_at ?? "") >= (remote.updated_at ?? "") ? local.updated_at : remote.updated_at,
  }
}

export function normalizeProgressionRecord(raw: unknown): ProgressionRecord | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined
  const o = raw as Record<string, unknown>
  const points = typeof o.points === "number" && Number.isFinite(o.points) && o.points >= 0 ? Math.floor(o.points) : 0
  const rankIndexRaw =
    typeof o.rank_index === "number" && Number.isInteger(o.rank_index) && o.rank_index >= 0
      ? Math.min(o.rank_index, ORBITAL_RANKS.length - 1)
      : 0
  const rank = ORBITAL_RANKS[rankIndexRaw] ?? ORBITAL_RANKS[0]
  const highestRank =
    typeof o.highest_rank_celebrated === "number" && Number.isInteger(o.highest_rank_celebrated)
      ? Math.max(0, Math.min(o.highest_rank_celebrated, ORBITAL_RANKS.length - 1))
      : rank.index
  const highestPoints =
    typeof o.highest_points_celebrated === "number" && Number.isFinite(o.highest_points_celebrated)
      ? Math.max(0, Math.floor(o.highest_points_celebrated))
      : Math.floor(points / 100) * 100
  const milestones = Array.isArray(o.celebrated_milestones)
    ? o.celebrated_milestones.filter((x): x is string => typeof x === "string")
    : []
  return {
    points,
    rank_index: rank.index,
    rank_id: typeof o.rank_id === "string" && o.rank_id ? o.rank_id : rank.id,
    rank_title: typeof o.rank_title === "string" && o.rank_title ? o.rank_title : rank.title,
    highest_rank_celebrated: highestRank,
    highest_points_celebrated: highestPoints,
    celebrated_milestones: Array.from(new Set(milestones)),
    updated_at: typeof o.updated_at === "string" ? o.updated_at : new Date().toISOString(),
  }
}

export function progressionStorageKey(profileId = "default"): string {
  return profileId === "default"
    ? "perihelion_progression_v1"
    : `perihelion_progression_${profileId}_v1`
}

export function loadProgressionRecord(profileId = "default"): ProgressionRecord | null {
  if (typeof window === "undefined") return null
  try {
    const raw = localStorage.getItem(progressionStorageKey(profileId))
    if (!raw) return null
    return normalizeProgressionRecord(JSON.parse(raw)) ?? null
  } catch {
    return null
  }
}

export function saveProgressionRecord(profileId: string, record: ProgressionRecord): void {
  if (typeof window === "undefined") return
  try {
    localStorage.setItem(progressionStorageKey(profileId), JSON.stringify(record))
  } catch {
    // Ignore storage quota errors
  }
}
