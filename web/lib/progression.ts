/*
 * Perihelion — Orbital Telemetry (TP) & Deep-Space Navigator Rank System (v2).
 *
 * Continuously expansive progression designed for months and years of reading:
 *  - 12 named Orbital Ranks (0 TP → 11,000 TP) where Fleet Navigator (3,800 TP)
 *    and Solar Commander (5,100 TP) represent genuine multi-month reading depth.
 *  - Boundless Ascension Prestige Tiers beyond Rank 12 (`Grand Heliarch II`,
 *    `III`, `IV`, …) with smoothly widening intervals and endless reading,
 *    review, and roster milestones — progression never hits a hard ceiling.
 *  - Deterministic computation from live profile state + CRDT-mergeable
 *    `ProgressionRecord` (scale_version = 2) persisted per profile in
 *    localStorage, local `.json` backups, and E2E-encrypted Cloudflare Workers.
 *
 * Never mutates or distorts the Bayesian recommendation model (`lib/model/`).
 */
import type { Author, BookRecord, TasteData } from "./types"
import type { FollowState } from "./follows"
import { AUTHOR_GOAL_MIN, computeAuthorEngagement } from "./expansion"

export const PROGRESSION_SCALE_VERSION = 2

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
  /** 0 for named Ranks 1–12; 1+ for boundless Ascension tiers (II, III, IV...). */
  ascensionLevel: number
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
    ascensionLevel: 0,
  },
  {
    index: 1,
    id: "telemetry-ensign",
    title: "Telemetry Ensign",
    shortTitle: "Ensign",
    minPoints: 175,
    motto: "First live ratings and beacons calibrated on bridge.",
    accentHex: "#7dd3fc",
    animation: "sonar-ping",
    animationLabel: "Sonar Ping Sweep",
    ascensionLevel: 0,
  },
  {
    index: 2,
    id: "signal-scout",
    title: "Signal Scout",
    shortTitle: "Scout",
    minPoints: 400,
    motto: "Tracking live transmissions across nearby sectors.",
    accentHex: "#38bdf8",
    animation: "trajectory-arc",
    animationLabel: "Orbital Vector Ignition",
    ascensionLevel: 0,
  },
  {
    index: 3,
    id: "trajectory-plotter",
    title: "Trajectory Plotter",
    shortTitle: "Plotter",
    minPoints: 750,
    motto: "Charting launch windows and calibrating orbital drift.",
    accentHex: "#22d3ee",
    animation: "constellation-lock",
    animationLabel: "Constellation Lock",
    ascensionLevel: 0,
  },
  {
    index: 4,
    id: "deep-space-cartographer",
    title: "Deep-Space Cartographer",
    shortTitle: "Cartographer",
    minPoints: 1250,
    motto: "Mapping star-charts across adjacent speculative sectors.",
    accentHex: "#34d399",
    animation: "plasma-shockwave",
    animationLabel: "Plasma Ring Shockwave",
    ascensionLevel: 0,
  },
  {
    index: 5,
    id: "astrogation-officer",
    title: "Astrogation Officer",
    shortTitle: "Astrogator",
    minPoints: 1900,
    motto: "Precision posterior locked across deep-time canons.",
    accentHex: "#2dd4bf",
    animation: "hyperdrive-streaks",
    animationLabel: "Hyperdrive Star-Streak",
    ascensionLevel: 0,
  },
  {
    index: 6,
    id: "sector-lieutenant",
    title: "Sector Lieutenant",
    shortTitle: "Lieutenant",
    minPoints: 2750,
    motto: "Veteran command over a thriving speculative reading log.",
    accentHex: "#818cf8",
    animation: "constellation-lock",
    animationLabel: "Deep-Sector Alignment",
    ascensionLevel: 0,
  },
  {
    index: 7,
    id: "fleet-navigator",
    title: "Fleet Navigator",
    shortTitle: "Navigator",
    minPoints: 3800,
    motto: "Commanding a veteran fleet of tracked authors, reviews & series.",
    accentHex: "#a78bfa",
    animation: "plasma-shockwave",
    animationLabel: "Fleet Warp Pulse",
    ascensionLevel: 0,
  },
  {
    index: 8,
    id: "solar-commander",
    title: "Solar Commander",
    shortTitle: "Commander",
    minPoints: 5100,
    motto: "At closest approach to the speculative horizon.",
    accentHex: "#c084fc",
    animation: "perihelion-flare",
    animationLabel: "Perihelion Solar Flare",
    ascensionLevel: 0,
  },
  {
    index: 9,
    id: "void-admiral",
    title: "Void Admiral",
    shortTitle: "Admiral",
    minPoints: 6700,
    motto: "Charting deep-space canons across whole decades of SF.",
    accentHex: "#f472b6",
    animation: "hyperdrive-streaks",
    animationLabel: "Starfleet Slipstream",
    ascensionLevel: 0,
  },
  {
    index: 10,
    id: "ecliptic-archon",
    title: "Ecliptic Archon",
    shortTitle: "Archon",
    minPoints: 8600,
    motto: "Master curator whose field logs illuminate every subgenre.",
    accentHex: "#f59e0b",
    animation: "perihelion-flare",
    animationLabel: "Coronal Crown Flare",
    ascensionLevel: 0,
  },
  {
    index: 11,
    id: "grand-heliarch",
    title: "Grand Heliarch",
    shortTitle: "Heliarch",
    minPoints: 11000,
    motto: "Sovereign keeper of the Perihelion orbital bridge.",
    accentHex: "#fbbf24",
    animation: "supernova-alignment",
    animationLabel: "Supernova Alignment",
    ascensionLevel: 0,
  },
] as const

const ASCENSION_BASE_POINTS = ORBITAL_RANKS[ORBITAL_RANKS.length - 1].minPoints // 11,000
const ASCENSION_FIRST_STEP = 2800
const ASCENSION_STEP_GROWTH = 400

export function toRomanNumeral(num: number): string {
  const n = Math.max(1, Math.floor(num))
  const pairs: [number, string][] = [
    [1000, "M"],
    [900, "CM"],
    [500, "D"],
    [400, "CD"],
    [100, "C"],
    [90, "XC"],
    [50, "L"],
    [40, "XL"],
    [10, "X"],
    [9, "IX"],
    [5, "V"],
    [4, "IV"],
    [1, "I"],
  ]
  let rem = n
  let out = ""
  for (const [val, sym] of pairs) {
    while (rem >= val) {
      out += sym
      rem -= val
    }
  }
  return out
}

/**
 * Return any OrbitalRank by 0-based index, seamlessly generating boundless
 * Ascension Prestige Tiers (`Grand Heliarch II`, `III`, `IV`, …) for index >= 12.
 */
export function getOrbitalRankByIndex(index: number): OrbitalRank {
  const safe = Math.max(0, Math.floor(index))
  if (safe < ORBITAL_RANKS.length) {
    return ORBITAL_RANKS[safe]
  }
  const ascensionLevel = safe - (ORBITAL_RANKS.length - 1) // 1 => II, 2 => III, ...
  // Sum of arithmetic series: sum_{k=1..a} (2800 + (k - 1) * 400)
  const extra =
    ascensionLevel * ASCENSION_FIRST_STEP +
    ((ascensionLevel * (ascensionLevel - 1)) / 2) * ASCENSION_STEP_GROWTH
  const roman = toRomanNumeral(ascensionLevel + 1)
  return {
    index: safe,
    id: `grand-heliarch-${ascensionLevel + 1}`,
    title: `Grand Heliarch ${roman}`,
    shortTitle: `Heliarch ${roman}`,
    minPoints: ASCENSION_BASE_POINTS + extra,
    motto: `Ascension Tier ${roman} — boundless deep-space mastery across the Perihelion archive.`,
    accentHex: ascensionLevel % 2 === 1 ? "#fcd34d" : "#fb923c",
    animation: "supernova-alignment",
    animationLabel: `Supernova Ascension ${roman}`,
    ascensionLevel,
  }
}

/** Resolve the exact current OrbitalRank for any non-negative TP total. */
export function resolveOrbitalRank(points: number): OrbitalRank {
  const safePts = Math.max(0, Math.floor(points))
  if (safePts < ASCENSION_BASE_POINTS) {
    let rank = ORBITAL_RANKS[0]
    for (const r of ORBITAL_RANKS) {
      if (safePts >= r.minPoints) rank = r
    }
    return rank
  }
  let idx = ORBITAL_RANKS.length - 1
  while (getOrbitalRankByIndex(idx + 1).minPoints <= safePts) {
    idx++
  }
  return getOrbitalRankByIndex(idx)
}

/** Build the visible rank ladder, always expanding past the reader's current tier. */
export function buildOrbitalLadder(currentRankIndex: number): OrbitalRank[] {
  const maxIndex = Math.max(ORBITAL_RANKS.length, currentRankIndex + 2)
  const out: OrbitalRank[] = []
  for (let i = 0; i <= maxIndex; i++) {
    out.push(getOrbitalRankByIndex(i))
  }
  return out
}

/**
 * Dynamic milestone step for celebratory threshold pulses between ranks:
 * every 100 TP below 1,000; every 250 TP from 1,000–4,000; every 500 TP beyond.
 */
export function currentMilestoneFloor(points: number): number {
  const p = Math.max(0, Math.floor(points))
  if (p < 1000) return Math.floor(p / 100) * 100
  if (p < 4000) return 1000 + Math.floor((p - 1000) / 250) * 250
  return 4000 + Math.floor((p - 4000) / 500) * 500
}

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
  tier: "initiate" | "veteran" | "master" | "endless"
}

export interface ProgressionSummary {
  points: number
  rank: OrbitalRank
  nextRank: OrbitalRank
  pointsIntoRank: number
  pointsToNextRank: number
  progressPct: number
  ladder: OrbitalRank[]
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
  scale_version: number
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
 * Deterministic computation of Perihelion Telemetry Points (TP), Orbital Rank
 * (12 named ranks + boundless Ascension tiers), progressive Mission Commendations,
 * and endless reading/review/roster milestones from live profile state.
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
    Math.min(authorCount, 25) * 4 +
    Math.min(Math.max(0, authorCount - 25), 35) * 3 +
    Math.max(0, authorCount - 60) * 2
  const rosterGoalMet = authorCount >= AUTHOR_GOAL_MIN
  const rosterGoalPoints = rosterGoalMet ? 25 : 0

  const ratedBooks = input.books.filter((b) => (b.rating ?? 0) > 0)
  const ratedPoints = ratedBooks.length * 20

  let reviewCount = 0
  let deepReviewCount = 0
  let essayReviewCount = 0
  for (const b of input.books) {
    const note = (b.user_note ?? "").trim()
    if (note.length >= 20) {
      reviewCount++
      if (note.length >= 140) deepReviewCount++
      if (note.length >= 350) essayReviewCount++
    }
  }
  const reviewPoints = reviewCount * 30 + deepReviewCount * 20 + essayReviewCount * 25

  const readBooks = input.books.filter((b) => b.reading_status === "read")
  const readingBooks = input.books.filter((b) => b.reading_status === "reading")
  const queuedBooks = input.books.filter(
    (b) => b.reading_status === "want" || (b.user_signal === "liked" && b.reading_status !== "read")
  )
  const readingPoints = readBooks.length * 35 + readingBooks.length * 8 + queuedBooks.length * 3

  const catalogedBooks = input.books.filter((b) => b.is_cataloged)
  const catalogedPoints =
    Math.min(catalogedBooks.length, 12) * 15 + Math.max(0, catalogedBooks.length - 12) * 10

  const calCount = (input.taste.feedback_history ?? []).filter((f) =>
    CALIBRATION_ACTIONS.has(f.action)
  ).length
  const calPoints =
    Math.min(calCount, 25) * 8 +
    Math.min(Math.max(0, calCount - 25), 50) * 4 +
    Math.max(0, calCount - 75) * 2

  const knownTags = new Set(Object.keys(input.taste.tag_weights ?? {}))
  const sectorBookCounts = new Map<string, number>()
  for (const b of input.books) {
    if ((b.rating ?? 0) > 0 || b.reading_status === "read") {
      for (const t of b.tags ?? []) {
        if (knownTags.size === 0 || knownTags.has(t)) {
          sectorBookCounts.set(t, (sectorBookCounts.get(t) ?? 0) + 1)
        }
      }
    }
  }
  const exploredSectors = sectorBookCounts.size
  let masteredSectors = 0
  for (const count of sectorBookCounts.values()) {
    if (count >= 5) masteredSectors++
  }
  const sectorPoints = exploredSectors * 15 + masteredSectors * 25

  const followedCount =
    Object.keys(input.follows?.authors ?? {}).length +
    Object.keys(input.follows?.series ?? {}).length
  const followPoints = Math.min(followedCount, 40) * 2 + Math.max(0, followedCount - 40)

  const engagementByAuthor = computeAuthorEngagement(activeAuthors, input.books)
  let engagedAuthorsCount = 0
  let devotedAuthorsCount = 0
  for (const st of engagementByAuthor.values()) {
    if (st.engaged) engagedAuthorsCount++
    if (st.devoted) devotedAuthorsCount++
  }
  const authorDepthPoints = engagedAuthorsCount * 10 + devotedAuthorsCount * 25

  const commendations: MissionCommendation[] = [
    {
      id: "comm-first-signal",
      patchId: "patch-1",
      label: "First Telemetry Lock",
      criteria: "Rate your first book (1–5★)",
      bonusPoints: 25,
      unlocked: ratedBooks.length >= 1,
      tier: "initiate",
    },
    {
      id: "comm-first-log",
      patchId: "patch-2",
      label: "Field Log Author",
      criteria: "Write a review or personal note (20+ chars) on a book",
      bonusPoints: 25,
      unlocked: reviewCount >= 1,
      tier: "initiate",
    },
    {
      id: "comm-calibration",
      patchId: "patch-3",
      label: "Signal Calibrator",
      criteria: "Complete 3 Taste Calibration picks",
      bonusPoints: 25,
      unlocked: calCount >= 3,
      tier: "initiate",
    },
    {
      id: "comm-fleet-20",
      patchId: "patch-4",
      label: "Fleet Assembled",
      criteria: `Track ${AUTHOR_GOAL_MIN}+ active authors on your radar`,
      bonusPoints: 35,
      unlocked: rosterGoalMet,
      tier: "initiate",
    },
    {
      id: "comm-completions-5",
      patchId: "patch-5",
      label: "Orbital Reader",
      criteria: "Mark 5 books as Read",
      bonusPoints: 50,
      unlocked: readBooks.length >= 5,
      tier: "veteran",
    },
    {
      id: "comm-explorer-4",
      patchId: "patch-6",
      label: "Multi-Sector Explorer",
      criteria: "Rate or finish books across 4+ distinct subgenres",
      bonusPoints: 50,
      unlocked: exploredSectors >= 4,
      tier: "veteran",
    },
    {
      id: "comm-reviewer-10",
      patchId: "patch-2",
      label: "Senior Chronicler",
      criteria: "Write 10 book reviews (20+ chars each)",
      bonusPoints: 75,
      unlocked: reviewCount >= 10,
      tier: "veteran",
    },
    {
      id: "comm-completions-15",
      patchId: "patch-5",
      label: "Deep-Space Voyager",
      criteria: "Mark 15 books as Read",
      bonusPoints: 85,
      unlocked: readBooks.length >= 15,
      tier: "veteran",
    },
    {
      id: "comm-calibrator-25",
      patchId: "patch-3",
      label: "Precision Astrogator",
      criteria: "Complete 25 Taste Calibration picks",
      bonusPoints: 75,
      unlocked: calCount >= 25,
      tier: "master",
    },
    {
      id: "comm-fleet-40",
      patchId: "patch-4",
      label: "Armada Curator",
      criteria: "Track 40+ active authors on your radar",
      bonusPoints: 90,
      unlocked: authorCount >= 40,
      tier: "master",
    },
    {
      id: "comm-completions-35",
      patchId: "patch-1",
      label: "Galactic Archivist",
      criteria: "Mark 35 books as Read",
      bonusPoints: 125,
      unlocked: readBooks.length >= 35,
      tier: "master",
    },
    {
      id: "comm-mastery-3",
      patchId: "patch-6",
      label: "Sector Specialist",
      criteria: "Master 3+ subgenres (5+ rated/read books in each)",
      bonusPoints: 125,
      unlocked: masteredSectors >= 3,
      tier: "master",
    },
    {
      id: "comm-engaged-voices-5",
      patchId: "patch-4",
      label: "Active Roster",
      criteria: "Read, rate, or queue books across 5+ different authors",
      bonusPoints: 45,
      unlocked: engagedAuthorsCount >= 5,
      tier: "veteran",
    },
    {
      id: "comm-devoted-patron-3",
      patchId: "patch-1",
      label: "Devoted Patron",
      criteria: "Finish or highly rate 2+ books each from 3+ authors",
      bonusPoints: 90,
      unlocked: devotedAuthorsCount >= 3,
      tier: "master",
    },
  ]

  // Endless repeating milestones so long-term readers keep unlocking honors forever
  const readTierCount = readBooks.length >= 50 ? Math.floor((readBooks.length - 25) / 25) : 0
  for (let i = 1; i <= readTierCount; i++) {
    const target = 25 + i * 25 // 50, 75, 100, 125...
    commendations.push({
      id: `comm-endless-read-${target}`,
      patchId: "patch-5",
      label: `Horizon Reader · ${target} Books`,
      criteria: `Mark ${target} books as Read`,
      bonusPoints: 100,
      unlocked: true,
      tier: "endless",
    })
  }
  const nextEndlessRead = readBooks.length >= 35 ? Math.max(50, Math.floor(readBooks.length / 25) * 25 + 25) : null
  if (nextEndlessRead !== null) {
    commendations.push({
      id: `comm-endless-read-${nextEndlessRead}`,
      patchId: "patch-5",
      label: `Horizon Reader · ${nextEndlessRead} Books`,
      criteria: `Mark ${nextEndlessRead} books as Read`,
      bonusPoints: 100,
      unlocked: false,
      tier: "endless",
    })
  }

  const reviewTierCount = reviewCount >= 25 ? Math.floor((reviewCount - 10) / 15) : 0
  for (let i = 1; i <= reviewTierCount; i++) {
    const target = 10 + i * 15 // 25, 40, 55, 70...
    commendations.push({
      id: `comm-endless-review-${target}`,
      patchId: "patch-2",
      label: `Field Essayist · ${target} Reviews`,
      criteria: `Write ${target} book reviews (20+ chars each)`,
      bonusPoints: 75,
      unlocked: true,
      tier: "endless",
    })
  }
  const nextEndlessReview = reviewCount >= 10 ? Math.max(25, Math.floor((reviewCount - 10) / 15) * 15 + 25) : null
  if (nextEndlessReview !== null) {
    commendations.push({
      id: `comm-endless-review-${nextEndlessReview}`,
      patchId: "patch-2",
      label: `Field Essayist · ${nextEndlessReview} Reviews`,
      criteria: `Write ${nextEndlessReview} book reviews (20+ chars each)`,
      bonusPoints: 75,
      unlocked: false,
      tier: "endless",
    })
  }

  const authorTierCount = authorCount >= 75 ? Math.floor((authorCount - 50) / 25) : 0
  for (let i = 1; i <= authorTierCount; i++) {
    const target = 50 + i * 25 // 75, 100, 125...
    commendations.push({
      id: `comm-endless-authors-${target}`,
      patchId: "patch-4",
      label: `Deep-Space Fleet · ${target} Authors`,
      criteria: `Track ${target}+ active authors`,
      bonusPoints: 60,
      unlocked: true,
      tier: "endless",
    })
  }

  const commendationPoints = commendations.reduce(
    (sum, c) => sum + (c.unlocked ? c.bonusPoints : 0),
    0
  )

  const breakdown: ProgressionBreakdownItem[] = [
    {
      id: "reading",
      label: "Books Finished & Reading",
      count: readBooks.length,
      points: readingPoints,
      hint: "+35 TP Read · +8 TP Reading · +3 TP Want/Saved",
    },
    {
      id: "reviews",
      label: "Reviews & Field Notes",
      count: reviewCount,
      points: reviewPoints,
      hint: "+30 TP (20+ chars) · +20 TP depth (140+) · +25 TP essay (350+)",
    },
    {
      id: "ratings",
      label: "Books Rated",
      count: ratedBooks.length,
      points: ratedPoints,
      hint: "+20 TP per rated book",
    },
    {
      id: "authors",
      label: "Authors Tracked",
      count: authorCount,
      points: authorPoints + rosterGoalPoints,
      hint: rosterGoalMet
        ? "+4/+3/+2 TP per author · +25 TP 20-author goal earned"
        : `+4 TP per author · +25 TP bonus at ${AUTHOR_GOAL_MIN} authors`,
    },
    {
      id: "author-depth",
      label: "Author Engagement & Patronage",
      count: engagedAuthorsCount,
      points: authorDepthPoints,
      hint:
        devotedAuthorsCount > 0
          ? `+10 TP per engaged author · +25 TP each for ${devotedAuthorsCount} devoted (2+ books)`
          : "+10 TP per author whose books you read/queue · +25 TP at 2+ books",
    },
    {
      id: "sectors",
      label: "Subgenre Reach & Mastery",
      count: exploredSectors,
      points: sectorPoints,
      hint:
        masteredSectors > 0
          ? `+15 TP per subgenre · +25 TP each for ${masteredSectors} mastered (5+ books)`
          : "+15 TP per subgenre · +25 TP mastery bonus at 5+ books",
    },
    {
      id: "calibration",
      label: "Taste Calibration",
      count: calCount,
      points: calPoints,
      hint: "+8 TP (first 25), +4 TP (26–75), +2 TP beyond",
    },
    {
      id: "cataloged",
      label: "Hand-Logged Books",
      count: catalogedBooks.length,
      points: catalogedPoints,
      hint: "+15 TP per manually logged book (+10 TP after 12)",
    },
    {
      id: "follows",
      label: "Followed Authors & Series",
      count: followedCount,
      points: followPoints,
      hint: "+2 TP each (first 40), +1 TP beyond",
    },
    {
      id: "commendations",
      label: "Commendations & Milestones",
      count: commendations.filter((c) => c.unlocked).length,
      points: commendationPoints,
      hint: "Progressive honors + endless 25-book & 15-review streaks",
    },
  ]

  const points = breakdown.reduce((sum, row) => sum + row.points, 0)

  const rank = resolveOrbitalRank(points)
  const nextRank = getOrbitalRankByIndex(rank.index + 1)
  const pointsIntoRank = points - rank.minPoints
  const span = Math.max(1, nextRank.minPoints - rank.minPoints)
  const pointsToNextRank = Math.max(0, nextRank.minPoints - points)
  const progressPct = Math.max(0, Math.min(100, Math.round((pointsIntoRank / span) * 100)))
  const ladder = buildOrbitalLadder(rank.index)

  const milestonesReached: string[] = []
  if (rosterGoalMet) milestonesReached.push("roster-20")
  for (const c of commendations) {
    if (c.unlocked) milestonesReached.push(c.id)
  }

  const nextActions: { label: string; reward: string }[] = []
  if (!rosterGoalMet) {
    nextActions.push({
      label: `Track ${AUTHOR_GOAL_MIN - authorCount} more ${AUTHOR_GOAL_MIN - authorCount === 1 ? "author" : "authors"} to hit your 20+ fleet goal`,
      reward: "+4 TP each & +25 TP bonus",
    })
  }
  if (reviewCount < Math.max(3, ratedBooks.length)) {
    nextActions.push({
      label: "Write a field review in any book's Dossier (20+ chars)",
      reward: "+30 TP (+20 depth · +25 essay)",
    })
  }
  nextActions.push({
    label: "Finish & rate a sci-fi book from your reading queue",
    reward: "+55 TP (+35 Read · +20 Rating)",
  })
  if (masteredSectors < Math.max(3, exploredSectors)) {
    nextActions.push({
      label: "Reach 5 rated/read books in a favorite subgenre for Mastery",
      reward: "+25 TP sector mastery",
    })
  }

  return {
    points,
    rank,
    nextRank,
    pointsIntoRank,
    pointsToNextRank,
    progressPct,
    ladder,
    breakdown,
    commendations,
    milestonesReached,
    nextActions: nextActions.slice(0, 3),
  }
}

export function createBaselineProgressionRecord(summary: ProgressionSummary): ProgressionRecord {
  return {
    scale_version: PROGRESSION_SCALE_VERSION,
    points: summary.points,
    rank_index: summary.rank.index,
    rank_id: summary.rank.id,
    rank_title: summary.rank.title,
    highest_rank_celebrated: summary.rank.index,
    highest_points_celebrated: currentMilestoneFloor(summary.points),
    celebrated_milestones: [...summary.milestonesReached],
    updated_at: new Date().toISOString(),
  }
}

export function syncProgressionRecord(
  existing: ProgressionRecord | null | undefined,
  summary: ProgressionSummary
): ProgressionRecord {
  // Re-baseline cleanly if missing or migrating from legacy v1 point scale
  if (!existing || (existing.scale_version ?? 1) < PROGRESSION_SCALE_VERSION) {
    return createBaselineProgressionRecord(summary)
  }
  const mergedMilestones = Array.from(
    new Set([...(existing.celebrated_milestones ?? []), ...summary.milestonesReached])
  )
  return {
    scale_version: PROGRESSION_SCALE_VERSION,
    points: summary.points,
    rank_index: summary.rank.index,
    rank_id: summary.rank.id,
    rank_title: summary.rank.title,
    highest_rank_celebrated: Math.max(existing.highest_rank_celebrated, summary.rank.index),
    highest_points_celebrated: Math.max(
      existing.highest_points_celebrated,
      currentMilestoneFloor(summary.points)
    ),
    celebrated_milestones: mergedMilestones,
    updated_at: new Date().toISOString(),
  }
}

/**
 * Pure transition detector: compares live `next` summary against the profile's
 * persisted `celebrated` record so each rank-up, commendation, and threshold
 * step fires at most once per profile (never replaying on reload/toggle).
 */
export function detectProgressionEvents(
  prevPoints: number,
  next: ProgressionSummary,
  celebrated: ProgressionRecord
): ProgressionCelebrationEvent | null {
  const effectiveCelebrated =
    (celebrated.scale_version ?? 1) < PROGRESSION_SCALE_VERSION
      ? createBaselineProgressionRecord(next)
      : celebrated
  const pointDelta = next.points - prevPoints
  const rankUp =
    next.rank.index > effectiveCelebrated.highest_rank_celebrated ? next.rank : null

  const seenMilestones = new Set(effectiveCelebrated.celebrated_milestones ?? [])
  const newCommendations = next.commendations.filter(
    (c) => c.unlocked && !seenMilestones.has(c.id)
  )

  let milestoneBanner: ProgressionCelebrationEvent["milestoneBanner"] = null
  if (!rankUp && next.milestonesReached.includes("roster-20") && !seenMilestones.has("roster-20")) {
    milestoneBanner = {
      id: "roster-20",
      title: "Fleet Assembled · 20+ Authors",
      subtitle: "Goal minimum reached · +25 TP bonus telemetry locked in",
      animation: "sonar-ping",
    }
  } else if (!rankUp && newCommendations.length > 0) {
    const first = newCommendations[0]
    milestoneBanner = {
      id: first.id,
      title: `Commendation Unlocked · ${first.label}`,
      subtitle: `${first.criteria} (+${first.bonusPoints} TP)`,
      animation: first.tier === "endless" ? "supernova-alignment" : "trajectory-arc",
    }
  }

  const nextFloor = currentMilestoneFloor(next.points)
  const hundredStepCrossed =
    nextFloor > 0 && nextFloor > effectiveCelebrated.highest_points_celebrated
      ? nextFloor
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
 * cross-device profile merges. Prefers newer `scale_version` records so legacy
 * inflated v1 vaults never overwrite rebalanced v2 profiles.
 */
export function mergeProgressionRecords(
  local?: ProgressionRecord,
  remote?: ProgressionRecord
): ProgressionRecord | undefined {
  if (!local && !remote) return undefined
  if (!local) return remote
  if (!remote) return local

  const localVer = local.scale_version ?? 1
  const remoteVer = remote.scale_version ?? 1
  if (localVer > remoteVer) return local
  if (remoteVer > localVer) return remote

  const bestPoints = Math.max(local.points, remote.points)
  const bestRankIndex = Math.max(local.rank_index, remote.rank_index)
  const rank = getOrbitalRankByIndex(bestRankIndex)
  return {
    scale_version: localVer,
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
  const scaleVersion =
    typeof o.scale_version === "number" && Number.isInteger(o.scale_version) && o.scale_version >= 1
      ? o.scale_version
      : 1
  const points = typeof o.points === "number" && Number.isFinite(o.points) && o.points >= 0 ? Math.floor(o.points) : 0
  const rankIndexRaw =
    typeof o.rank_index === "number" && Number.isInteger(o.rank_index) && o.rank_index >= 0
      ? Math.min(o.rank_index, 999)
      : 0
  const rank = getOrbitalRankByIndex(rankIndexRaw)
  const highestRank =
    typeof o.highest_rank_celebrated === "number" && Number.isInteger(o.highest_rank_celebrated)
      ? Math.max(0, Math.min(o.highest_rank_celebrated, 999))
      : rank.index
  const highestPoints =
    typeof o.highest_points_celebrated === "number" && Number.isFinite(o.highest_points_celebrated)
      ? Math.max(0, Math.floor(o.highest_points_celebrated))
      : currentMilestoneFloor(points)
  const milestones = Array.isArray(o.celebrated_milestones)
    ? o.celebrated_milestones.filter((x): x is string => typeof x === "string")
    : []
  return {
    scale_version: scaleVersion,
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
