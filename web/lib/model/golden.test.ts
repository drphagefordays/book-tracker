/*
 * Golden parity fixture for the preference model, shared with
 * scripts/tests/test_model_parity.py (Python must match to 1e-9).
 *
 *   Regenerate after an intended change:  UPDATE_GOLDEN=1 npx vitest run lib/model/golden.test.ts
 *   Otherwise this asserts the TS model still produces the file.
 *
 * The fixture is synthetic and fixed (no current date anywhere) and touches
 * every input the model reads: ratings, all three triage answers, boost,
 * dismiss, DNF with and without page progress, new and legacy A/B entries,
 * won/nominated/longlist honors, pedigree, imprint, series continuation,
 * author aliases, tag_probs, embeddings, slider tunes and legacy nudges.
 */
import { describe, expect, it } from "vitest"
import fs from "node:fs"
import path from "node:path"
import type { Author, BookRecord, TasteData, ThemesData } from "../types"
import { awardInfo } from "../honors"
import {
  type ArchetypePair,
  type Model,
  buildModel,
  contributions,
  definingTags,
  erfc,
  erfcx,
  findAuthor,
  fnv1a,
  mulberry32,
  normCdf,
  pairNoiseSd,
  predict,
  savePosterior,
  tagWeightView,
  themeDecisionEntry,
  themeView,
  truncatedMoments,
} from "./index"

const GOLDEN = path.join(__dirname, "../../../data/fixtures/model_golden.json")
const boostOf = (k: string) => awardInfo(k).boost

const tagWeight = (label: string, weight: number) => ({ label, weight })

export const FIXTURE_TASTE: TasteData = {
  schema_version: 1,
  updated_at: "2026-06-30T12:00:00+02:00",
  email_threshold: 85,
  tier_base_scores: { core: 62, watchlist: 46, discovered: 34 },
  tag_weights: {
    "hard-sf": tagWeight("Hard SF", 1.6),
    "space-opera": tagWeight("Space Opera", 1.3),
    "first-contact": tagWeight("First Contact", 1.1),
    "cozy-humanist-sf": tagWeight("Cozy", 0.7),
    "climate-sf": tagWeight("Climate", 0.9),
    "post-human-ai": tagWeight("AI", 1.0),
  },
  award_boosts: { Hugo: 12, Nebula: 10, "Arthur C. Clarke": 10, Locus: 8 },
  imprint_boosts: { Tor: 4, Orbit: 4, DAW: 3 },
  launch_week_boost: 6,
  feedback_history: [
    // Newest first, as the app prepends.
    { date: "2026-06-20", action: "tune", target: "cozy-humanist-sf", note: "Tuned Cozy", deltas: { "cozy-humanist-sf": -0.2 } },
    { date: "2026-06-01", action: "matchup-soften", target: "Cozy Found Family", note: "Softened", deltas: { "cozy-humanist-sf": -0.03 } },
    { date: "2026-06-01", action: "matchup", target: "Hard Engineering", note: "Preferred", deltas: { "hard-sf": 0.07 } },
    { date: "2026-05-20", action: "matchup", target: "Climate Systems", note: "Legacy, no soften entry" },
    {
      // Catalogue pair of two unrated books: kept, noise pairNoiseSd(2).
      date: "2026-05-12",
      action: "matchup",
      target: "New Sky",
      pair: { a: { title: "New Sky", book_id: "new-sky" }, b: { title: "Orbit Rising", book_id: "orbit-rising" }, winner: "a" },
    },
    {
      // Duel between two rated books with different ratings (5 vs 2): dropped.
      date: "2026-05-10",
      action: "matchup",
      target: "Orbit Down",
      pair: { a: { title: "Orbit Down", book_id: "orbit-down" }, b: { title: "Low Tide", book_id: "low-tide" }, winner: "a" },
    },
    {
      date: "2026-05-15T09:00:00Z",
      action: "matchup",
      target: "Orbit Down",
      pair: {
        a: { title: "Orbit Down", book_id: "orbit-down" },
        b: { title: "Gentle Archetype", tags: ["cozy-humanist-sf", "climate-sf"] },
        winner: "a",
      },
    },
    { date: "2026-05-01", action: "boost", target: "Signal Fires", book_id: "signal-fires", deltas: { "first-contact": 0.04 } },
    { date: "2026-04-20", action: "dnf", target: "Slow Drift", book_id: "slow-drift" },
    { date: "2026-04-10", action: "calibrate-radar", target: "Middle Ground", book_id: "middle-ground" },
    { date: "2026-04-05", action: "calibrate-pass", target: "TEA AND MOSS" },
    { date: "2026-04-03", action: "dismiss", target: "Grey Machines", book_id: "grey-machines" },
    { date: "2026-04-02", action: "calibrate-must", target: "Signal Fires", book_id: "signal-fires" },
    { date: "2026-04-01", action: "calibrate-must", target: "Deep Lattice", book_id: "deep-lattice" },
    { date: "2026-03-10", action: "calibrate-must", target: "Low Tide", book_id: "low-tide" },
    { date: "2026-03-02", action: "rate", target: "Orbit Down", book_id: "orbit-down", deltas: { "hard-sf": 0.05 } },
    { date: "2026-02-01", action: "core", target: "Ada Vance", deltas: { "hard-sf": 0.08, "space-opera": 0.08 } },
    { date: "2026-01-01", action: "init", target: "taste-profile" },
  ],
}

export const FIXTURE_AUTHORS: Author[] = [
  { id: "ada-vance", name: "Ada Vance", tier: "core", affinity: 5, tags: ["hard-sf", "space-opera"] },
  { id: "bo-lindqvist", name: "Bo Lindqvist", tier: "watchlist", affinity: 4, tags: ["cozy-humanist-sf"], aliases: ["B. L. Quist"] },
  { id: "cyra-okafor", name: "Cyra Okafor", tier: "watchlist", affinity: 4, tags: ["first-contact", "climate-sf"] },
  { id: "dov-maren", name: "Dov Maren", tier: "muted", affinity: 1, tags: ["post-human-ai"] },
]

const book = (b: Partial<BookRecord> & { id: string; title: string; author: string }): BookRecord => ({
  release_date: "2026-01-01",
  ...b,
})

export const FIXTURE_BOOKS: BookRecord[] = [
  book({ id: "orbit-down", title: "Orbit Down", author: "Ada Vance", author_id: "ada-vance", tags: ["hard-sf", "space-opera"],
    series: "Orbit Cycle", series_number: 1, reading_status: "read", rating: 5, read_date: "2026-03-01", imprint: "Orbit" }),
  book({ id: "orbit-rising", title: "Orbit Rising", author: "Ada Vance", tags: ["hard-sf", "post-human-ai"],
    series: "Orbit Cycle", series_number: 2, theme_probs: { "generation-ships": 0.9 } }),
  book({ id: "low-tide", title: "Low Tide", author: "Cyra Okafor", tags: ["climate-sf", "cozy-humanist-sf"],
    reading_status: "read", rating: 2, read_date: "2026-03-20", user_signal: "liked",
    theme_probs: { solarpunk: 0.8, biopunk: 0.3 } }),
  book({ id: "deep-lattice", title: "Deep Lattice", author: "Ada Vance", tags: ["hard-sf", "first-contact"], user_signal: "liked",
    honors: [
      { award: "hugo", result: "won", year: 2026 },
      { award: "nebula", result: "nominated", stage: "finalist", year: 2026 },
    ] }),
  book({ id: "signal-fires", title: "Signal Fires", author: "Cyra Okafor", tags: ["first-contact"], user_signal: "liked",
    honors: [
      { award: "clarke", result: "nominated", stage: "longlist" },
      { award: "unknown-prize", result: "nominated" },
    ] }),
  book({ id: "tea-and-moss", title: "Tea and Moss", author: "B. L. Quist", tags: ["cozy-humanist-sf"], user_signal: "dismissed" }),
  book({ id: "grey-machines", title: "Grey Machines", author: "Dov Maren", tags: ["post-human-ai", "hard-sf"], user_signal: "dismissed",
    awards: ["Hugo Award winner (2019)", "Locus Award"] }),
  book({ id: "middle-ground", title: "Middle Ground", author: "Bo Lindqvist", tags: ["space-opera", "cozy-humanist-sf"],
    user_signal: "seen", imprint: "Tor Books", theme_probs: { "gen-ark": 0.7, "generation-ships": 0.2 } }),
  book({ id: "unlogged-radar", title: "Unlogged Radar", author: "Nobody Known", tags: ["climate-sf"], user_signal: "seen",
    tag_probs: { "climate-sf": 0.9, "first-contact": 0.4, "not-a-tag": 1 }, embedding: [0.1, -0.2, 0.3] }),
  book({ id: "slow-drift", title: "Slow Drift", author: "Bo Lindqvist", tags: ["cozy-humanist-sf", "space-opera"],
    reading_status: "dnf", pages: 400, current_page: 100, dnf_date: "2026-04-18", user_signal: "liked" }),
  book({ id: "half-gone", title: "Half Gone", author: "Cyra Okafor", tags: ["climate-sf", "solar-sails"], reading_status: "dnf",
    embedding: [0.5, 0.25], theme_probs: { solarpunk: 0.6, "xeno-linguistics": 1.4 } }),
  book({ id: "new-sky", title: "New Sky", author: "Ezra Pell", tags: ["first-contact", "space-opera"], tier: "discovered",
    imprint: "DAW", tag_probs: { "space-opera": 0.2 }, theme_probs: { "generation-ships": 0.4, solarpunk: -0.2 } }),
]

export const FIXTURE_LEGACY_PAIRS: ArchetypePair[] = [
  { a: { title: "Hard Engineering", tags: ["hard-sf", "post-human-ai"] }, b: { title: "Cozy Found Family", tags: ["cozy-humanist-sf"] } },
  { a: { title: "Space Battles", tags: ["space-opera"] }, b: { title: "Climate Systems", tags: ["climate-sf", "first-contact"] } },
]

/**
 * Theme fixture (plan F): data/themes.json plus a taste whose log decides on
 * them and whose tag_weights hold one custom theme (migrated, tag-backed).
 * Covers: candidate accepted with a parent override, active in the file,
 * candidate merged into an active theme (its theme_probs count), candidate
 * rejected, candidate renamed but left a candidate, a base-tag key (dropped),
 * a duplicate key (first wins), a decision on an unknown key (ignored).
 */
export const FIXTURE_THEMES: ThemesData = {
  schema_version: 2,
  updated_at: "2026-11-01",
  themes: [
    { key: "solarpunk", label: "Solarpunk", parent: "cozy-humanist-sf", status: "candidate", added: "2026-10-01", support: 3,
      aliases: ["hopeful eco futures"], source: "enrichment" },
    { key: "generation-ships", label: "Generation ships", parent: "space-opera", status: "active", added: "2026-09-01", support: 4 },
    { key: "gen-ark", label: "Ark ships", parent: "space-opera", status: "candidate", added: "2026-10-01", support: 3 },
    { key: "biopunk", label: "Biopunk", parent: "post-human-ai", status: "candidate", added: "2026-10-01", support: 3 },
    { key: "xeno-linguistics", label: "Xeno linguistics", parent: "first-contact", status: "candidate", added: "2026-10-01", support: 3 },
    { key: "hard-sf", label: "Hard SF dup", parent: null, status: "active", added: "2026-10-01" },
    { key: "solarpunk", label: "Duplicate", parent: null, status: "retired", added: "2026-10-01" },
  ],
}

export const FIXTURE_THEMED_TASTE: TasteData = {
  ...FIXTURE_TASTE,
  tag_weights: { ...FIXTURE_TASTE.tag_weights, "solar-sails": tagWeight("Solar sails", 1.25) },
  feedback_history: [
    { date: "2026-06-25", action: "theme-rename", target: "xeno-linguistics", theme: { decision: "rename", key: "xeno-linguistics", label: "Xenolinguistics" } },
    { date: "2026-06-25", action: "theme-merge", target: "gen-ark", theme: { decision: "merge", key: "gen-ark", into: "generation-ships" } },
    { date: "2026-06-24", action: "theme-reject", target: "biopunk", theme: { decision: "reject", key: "biopunk" } },
    { date: "2026-06-24", action: "theme-accept", target: "ghost", theme: { decision: "accept", key: "ghost" } },
    { date: "2026-03-05", action: "theme-accept", target: "solarpunk", theme: { decision: "accept", key: "solarpunk", parent: "climate-sf" } },
    ...FIXTURE_TASTE.feedback_history,
  ],
}

export const FIXTURE_UNTIL = "2026-04-15"
export const FIXTURE_TODAY = "2026-12-12"

function run(opts: { until?: string; today?: string }): Model {
  return buildModel({
    books: FIXTURE_BOOKS,
    authors: FIXTURE_AUTHORS,
    taste: FIXTURE_TASTE,
    awardBoostOf: boostOf,
    legacyPairs: FIXTURE_LEGACY_PAIRS,
    ...opts,
  })
}

function snapshot(m: Model) {
  const preds: Record<string, ReturnType<typeof predict>> = {}
  for (const b of FIXTURE_BOOKS) preds[b.id] = predict(m.post, m.vectors.get(b.id)!)
  return {
    mean: m.post.mean,
    cov: m.post.cov,
    rating_mean: m.post.ratingMean,
    as_of: m.post.asOf,
    events: m.post.events,
    predictions: preds,
  }
}

function buildThemed() {
  const m = buildModel({
    books: FIXTURE_BOOKS,
    authors: FIXTURE_AUTHORS,
    taste: FIXTURE_THEMED_TASTE,
    awardBoostOf: boostOf,
    legacyPairs: FIXTURE_LEGACY_PAIRS,
    themes: FIXTURE_THEMES,
    today: FIXTURE_TODAY,
  })
  const vectors: Record<string, number[]> = {}
  for (const b of FIXTURE_BOOKS) vectors[b.id] = m.vectors.get(b.id)!
  const themes = m.themes!
  const today = "2026-12-12"
  const commands = [
    { decision: "accept", theme: "Xenolinguistics" },
    { decision: "accept", theme: "xeno linguistics", parent: "space-opera" },
    { decision: "accept", theme: "solarpunk" },
    { decision: "accept", theme: "solarpunk", parent: "cozy-humanist-sf" },
    { decision: "accept", theme: "solarpunk", parent: "nope" },
    { decision: "accept", theme: "gen-ark" },
    { decision: "reject", theme: "Generation ships" },
    { decision: "reject", theme: "biopunk" },
    { decision: "reject", theme: "Solar sails" },
    { decision: "rename", theme: "hopeful eco futures", label: "Hopepunk" },
    { decision: "rename", theme: "solarpunk", label: " Solarpunk " },
    { decision: "rename", theme: "solarpunk" },
    { decision: "merge", theme: "Xenolinguistics", into: "first-contact" },
    { decision: "merge", theme: "Xenolinguistics", into: "solarpunk" },
    { decision: "merge", theme: "Xenolinguistics", into: "xeno-linguistics" },
    { decision: "merge", theme: "Xenolinguistics", into: "gen-ark" },
    { decision: "merge", theme: "Xenolinguistics", into: "nothing" },
    { decision: "merge", theme: "solar-sails", into: "solarpunk" },
    { decision: "accept", theme: "unknown thing" },
  ] as const
  return {
    taste: FIXTURE_THEMED_TASTE,
    themes_file: FIXTURE_THEMES,
    resolved: themes,
    features: m.post.space.names,
    vectors,
    posterior: snapshot(m),
    contributions: contributions(m.post, vectors["low-tide"]),
    theme_view: themeView(m.post),
    saved: savePosterior(m.post),
    decisions: commands.map((c) => ({ args: c, ...themeDecisionEntry(themes, FIXTURE_THEMED_TASTE, { ...c }, today) })),
  }
}

function buildGolden() {
  const full = run({})
  const known = new Set(full.post.space.tags)
  const vectors: Record<string, number[]> = {}
  const defining: Record<string, string[]> = {}
  for (const b of FIXTURE_BOOKS) {
    vectors[b.id] = full.vectors.get(b.id)!
    defining[b.id] = definingTags(b, findAuthor(b, FIXTURE_AUTHORS), known)
  }
  const rand = mulberry32(fnv1a("perihelion-golden"))
  const tm = (m: number, S: number, lo: number, hi: number) => ({ args: [m, S, lo, hi], ...truncatedMoments(m, S, lo, hi) })
  const xs = [-3, -1, -0.2, 0, 0.3, 1, 2.5, 6]
  return {
    inputs: {
      books: FIXTURE_BOOKS,
      authors: FIXTURE_AUTHORS,
      taste: FIXTURE_TASTE,
      legacy_pairs: FIXTURE_LEGACY_PAIRS,
      until: FIXTURE_UNTIL,
      today: FIXTURE_TODAY,
    },
    math: {
      erfc: xs.map((x) => [x, erfc(x)]),
      erfcx: [0, 0.5, 3, 30, 1e4].map((x) => [x, erfcx(x)]),
      norm_cdf: xs.map((x) => [x, normCdf(x)]),
      // ±Infinity is not JSON: encoded as ±1e308 and decoded by both sides.
      truncated: [
        tm(0, 1, 0, Infinity),
        tm(0.3, 1.2, -Infinity, -0.1),
        tm(-0.1, 1.0, -0.25, 0.35),
        tm(-60, 1, 0, Infinity),
        tm(5, 0.9, -Infinity, -20),
        tm(4, 1, -0.25, 0.35),
        tm(-4, 1, -0.25, 0.35),
        tm(0, 1, 12, 13),
      ].map((t) => ({ ...t, args: t.args.map((a) => (a === Infinity ? 1e308 : a === -Infinity ? -1e308 : a)) })),
      fnv1a: ["", "perihelion", "Åsa’s book"].map((s) => [s, fnv1a(s)]),
      mulberry32: Array.from({ length: 5 }, () => rand()),
      pair_noise_sd: [0, 1, 2].map((k) => [k, pairNoiseSd(k)]),
    },
    features: full.post.space.names,
    vectors,
    defining_tags: defining,
    observations: full.observations,
    posterior: snapshot(full),
    contributions: contributions(full.post, vectors["deep-lattice"]),
    tag_weight_view: tagWeightView(full.post, FIXTURE_TASTE),
    saved: savePosterior(full.post),
    until: snapshot(run({ until: FIXTURE_UNTIL })),
    today: snapshot(run({ today: FIXTURE_TODAY })),
    themed: buildThemed(),
  }
}

/** Recursive comparison with numeric tolerance; returns the first mismatch path. */
function mismatch(a: unknown, b: unknown, at = "$", tol = 1e-12): string | null {
  if (typeof a === "number" && typeof b === "number") {
    return Math.abs(a - b) <= tol * Math.max(1, Math.abs(a), Math.abs(b)) ? null : `${at}: ${a} != ${b}`
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return `${at}: length ${a.length} != ${b.length}`
    for (let i = 0; i < a.length; i++) {
      const m = mismatch(a[i], b[i], `${at}[${i}]`, tol)
      if (m) return m
    }
    return null
  }
  if (a && b && typeof a === "object" && typeof b === "object") {
    const ka = Object.keys(a).sort()
    const kb = Object.keys(b).sort()
    if (ka.join() !== kb.join()) return `${at}: keys ${ka} != ${kb}`
    for (const k of ka) {
      const m = mismatch((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${at}.${k}`, tol)
      if (m) return m
    }
    return null
  }
  return a === b ? null : `${at}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`
}

describe("golden parity fixture", () => {
  const golden = JSON.parse(JSON.stringify(buildGolden()))

  it("matches data/fixtures/model_golden.json (UPDATE_GOLDEN=1 rewrites it)", () => {
    if (process.env.UPDATE_GOLDEN === "1") {
      fs.mkdirSync(path.dirname(GOLDEN), { recursive: true })
      fs.writeFileSync(GOLDEN, JSON.stringify(golden, null, 1) + "\n")
    }
    const onDisk = JSON.parse(fs.readFileSync(GOLDEN, "utf-8"))
    expect(mismatch(golden, onDisk)).toBeNull()
  })

  it("covers every signal kind and the observation rules", () => {
    const kinds = golden.observations.map((o: { kind: string; choice?: string; bookId?: string }) =>
      o.kind === "triage" ? `triage:${o.choice}` : o.kind
    )
    for (const k of ["rating", "triage:must", "triage:pass", "triage:radar", "boost", "dismiss", "dnf", "pair"]) {
      expect(kinds).toContain(k)
    }
    const byBook = (id: string) => golden.observations.filter((o: { bookId?: string }) => o.bookId === id)
    // Rated book with a stale "must": the rating supersedes it.
    expect(byBook("low-tide").map((o: { kind: string }) => o.kind)).toEqual(["rating"])
    // Boost logged after a calibration "must": the newer boost wins.
    expect(byBook("signal-fires")[0].kind).toBe("boost")
    // DNF supersedes the earlier like; page progress 100/400.
    expect(byBook("slow-drift")).toEqual([{ kind: "dnf", bookId: "slow-drift", progress: 0.25, date: "2026-04-18" }])
    expect(byBook("half-gone")[0].progress).toBe(0.3)
    // Unlogged radar answer falls back to taste.updated_at's day.
    expect(byBook("unlogged-radar")[0].date).toBe("2026-06-30")
    // Four A/B picks: two new records (book–archetype, book–book catalogue), legacy with soften entry,
    // legacy without. The duel between two books rated 5 and 2 is dropped (the ratings order them).
    const pairs = golden.observations.filter((o: { kind: string }) => o.kind === "pair")
    expect(pairs).toHaveLength(4)
    expect(
      pairs.filter((o: { a: { book_id?: string }; b: { book_id?: string } }) =>
        [o.a.book_id, o.b.book_id].includes("low-tide")
      )
    ).toHaveLength(0)
    expect(golden.saved.fingerprint).toMatch(/^[0-9a-f]{8}$/)
    expect(golden.vectors["orbit-rising"][golden.features.indexOf("series:continuation")]).toBe(1)
  })
})
