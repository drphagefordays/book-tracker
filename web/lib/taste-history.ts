import type { FeedbackEntry, TasteData } from "./types"
import { awardInfo } from "./honors"
import { themeDistribution } from "./themes"
import { LEGACY_PAIRS } from "./model/archetypes"
import {
  type ModelInputs,
  type Observation,
  type Posterior,
  applyObservation,
  buildModel,
  deriveObservations,
  drift,
  priorCovariance,
  priorFor,
  tagBlockLogDet,
  RATING_PRIOR_MEAN,
  sliderWeights,
  tagWeightView,
} from "./model/posterior"

/*
 * Taste drift: your subgenre weights, with their uncertainty, at past points
 * in time, replayed from the Bayesian preference model (lib/model).
 *
 * Taste is a pure function of prior + dated events, so the weights at a past
 * date D are what the model says after replaying only the events up to D and
 * drifting the posterior to D (random walk, Σ += q·Δt; Kalman 1960, Glicko's
 * RD growth, Glickman 1999; Koren 2009 temporal dynamics). No per-entry
 * deltas are needed for evidence.
 *
 * The prior is the slider weights (taste.tag_weights), and sliders change it.
 * Each slider drag records a "tune" entry with the exact applied deltas
 * (recordTune), so the prior in force at D = today's weights − Σ tune deltas
 * dated after D. Those are the only deltas read here.
 *
 * Legacy history (before the model, Dec 2026): boosts, dismisses, ratings and
 * calibration answers once nudged tag_weights directly and recorded `deltas`.
 * Those deltas are NOT evidence and are ignored: the evidence is the book
 * state they came from, which deriveObservations replays at its logged date
 * (an old entry whose book state is gone, e.g. an un-boosted book, carries
 * no evidence at all). The old nudges are baked into today's tag_weights,
 * but sliderWeights (called by priorFor) subtracts every non-tune delta
 * whatever its date, so they are in no frame's prior either: nothing is
 * counted twice and the nudges appear nowhere on the timeline.
 *
 * Frame spacing adapts to how much history there is: one frame per day for
 * up to ~6 weeks, per ISO week up to a year, per month beyond that; at most
 * maxFrames, evenly sampled, always keeping the pre-history frame and today.
 */
export interface DriftFrame {
  /** ISO date at the end of the period. */
  date: string
  label: string
  /** Posterior mean per tag on the 0.2–2.0 slider scale (as tagWeightView). */
  weights: Record<string, number>
  /** Posterior sd per tag on the slider scale (as tagWeightView). */
  sd: Record<string, number>
  /**
   * Every themeDistribution axis (parents and their active child themes,
   * tag- or theme-feature, keyed by axis key) at this frame: weight and sd on
   * the slider scale, computed by themeDistribution itself so the radar's
   * axes and the replay agree. For a tag axis it equals weights/sd above.
   */
  axes: Record<string, { weight: number; sd: number }>
  /** Observations plus slider tunes dated within this period. */
  events: number
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
/** posterior.ts's "no events yet" date; observations dated here have no real date. */
const NO_DATE = "1970-01-01"

function toDay(iso: string): number {
  const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`)
  return Math.round(d.getTime() / 86_400_000)
}
function fromDay(n: number): string {
  return new Date(n * 86_400_000).toISOString().slice(0, 10)
}
function shortDate(iso: string): string {
  return `${MONTHS[Number(iso.slice(5, 7)) - 1]} ${Number(iso.slice(8, 10))}`
}

export function hasDeltas(e: FeedbackEntry): boolean {
  return !!e.deltas && Object.keys(e.deltas).length > 0
}

/** A slider tune: the only kind of entry whose deltas still mean something (they moved the prior). */
export function isTune(e: FeedbackEntry): boolean {
  return e.action === "tune" && hasDeltas(e) && !!e.date && e.date.length >= 10
}

/** Period end days (inclusive), oldest first, ending today; first entry is the day before history. */
function frameEnds(first: number, today: number, todayIso: string, maxFrames: number): number[] {
  const span = today - first
  const ends: number[] = []
  if (span <= 42) {
    for (let d = first - 1; d <= today; d++) ends.push(d)
  } else if (span <= 366) {
    for (let d = today; d >= first - 7; d -= 7) ends.unshift(d)
  } else {
    const t = new Date(`${todayIso}T00:00:00Z`)
    let y = t.getUTCFullYear()
    let m = t.getUTCMonth()
    ends.unshift(today)
    while (true) {
      const lastOfPrev = toDay(new Date(Date.UTC(y, m, 1)).toISOString()) - 1
      ends.unshift(lastOfPrev)
      if (lastOfPrev < first) break
      m -= 1
      if (m < 0) {
        m = 11
        y -= 1
      }
    }
  }
  if (ends.length <= maxFrames) return ends
  const n = Math.max(2, maxFrames)
  return Array.from({ length: n }, (_, i) => ends[Math.round((i * (ends.length - 1)) / (n - 1))])
}

/** Slider weights in force at the end of `day`: today's minus the tunes dated after it. */
function priorTaste(taste: TasteData, tunes: { day: number; deltas: Record<string, number> }[], day: number): TasteData {
  const tag_weights = { ...taste.tag_weights }
  for (const t of tunes) {
    if (t.day <= day) continue
    for (const [k, v] of Object.entries(t.deltas)) {
      const w = tag_weights[k]
      // 6 dp, exactly as model/asof.ts sliderTasteAt (and sliderWeights):
      // the same rule must give the same prior in the timeline and the
      // evaluator. recordTune keeps 3 dp, so this only removes float noise.
      if (w) tag_weights[k] = { ...w, weight: Math.round((Number(w.weight) - v) * 1e6) / 1e6 }
    }
  }
  return { ...taste, tag_weights }
}

/**
 * Taste over time, replayed from the model.
 *
 * Frame at date D = tagWeightView of the posterior from the prior in force
 * at D (sliders minus later tunes), updated by every observation dated ≤ D
 * and drifted to D. Equal to buildModel({..., taste: prior_D, until: D,
 * today: D}) exactly, ratings included: each replay starts from the prior
 * r̄ and keeps the running rating mean, as replayModel does (re-centring
 * lands on the bias weight, which no frame shows), so there is no
 * look-ahead. Legacy winner-only A/B entries resolve against
 * inputs.legacyPairs ?? LEGACY_PAIRS, buildModel's default, so the frame at
 * today equals buildModel({...inputs, today}) for the same inputs.
 *
 * Cost: one ADF replay per prior epoch, snapshotting at frame boundaries
 * (drift is additive in days, so drifting to a frame date mid-replay changes
 * nothing). Tunes split the timeline into epochs with different priors. A
 * prior shift is NOT a mean offset of the posterior: in the linear-Gaussian
 * case the posterior mean moves by Σ_post·Σ₀⁻¹·δ (evidence absorbs part of
 * it), and probit/ordinal ADF updates depend on the mean nonlinearly. So
 * each epoch that holds a frame is replayed from the start with its own
 * prior, which is exact. Epochs ≤ min(tune days, maxFrames) + 1.
 *
 * Accepts a bare TasteData for older callers; that replays only what needs
 * no catalogue (A/B archetype picks and tunes) and uses the app's award-boost
 * lookup (awardInfo(k).boost; AwardBoostOf maps an award key to the
 * taste.award_boosts key, a string). Pass ModelInputs.
 */
export function driftFrames(
  input: ModelInputs | TasteData,
  todayIso: string,
  maxFrames = 24
): DriftFrame[] {
  const inputs: ModelInputs =
    "tag_weights" in input
      ? { books: [], authors: [], taste: input, awardBoostOf: (k: string) => awardInfo(k).boost }
      : input
  const taste = inputs.taste
  const today = toDay(todayIso)

  // Feature space and vectors do not depend on the slider weights, so build
  // them once (until before any event: no replay happens here).
  const base = buildModel({ ...inputs, until: "0000-00-00", today: undefined })
  // Same legacy pairs as buildModel (base.legacyPairs is its resolved
  // inputs.legacyPairs ?? LEGACY_PAIRS), so "Now" equals the current model.
  const observations: Observation[] = deriveObservations(
    inputs.books,
    taste,
    base.legacyPairs ?? LEGACY_PAIRS
  ).filter((o) => o.date <= todayIso)
  // A tune dated after today (clock skew) counts as today, so the last frame
  // is always today's prior.
  const tunes = (taste.feedback_history ?? [])
    .filter(isTune)
    .map((e) => ({ day: Math.min(toDay(e.date), today), deltas: e.deltas ?? {} }))

  const dated = [
    ...observations.filter((o) => o.date !== NO_DATE).map((o) => toDay(o.date)),
    ...tunes.map((t) => t.day),
  ]
  const ends = dated.length ? frameEnds(Math.min(...dated), today, todayIso, maxFrames) : [today]
  const span = dated.length ? today - Math.min(...dated) : 0

  // Group frames by prior epoch (number of tunes after the frame date).
  const epochOf = (end: number) => tunes.filter((t) => t.day > end).length
  const frames: DriftFrame[] = new Array(ends.length)
  let i = 0
  while (i < ends.length) {
    const epoch = epochOf(ends[i])
    let j = i
    while (j + 1 < ends.length && epochOf(ends[j + 1]) === epoch) j++
    const prior = priorTaste(taste, tunes, ends[i])
    const p = priorFor(base.post.space, prior)
    const post: Posterior = {
      space: base.post.space,
      mean: p.mean.slice(),
      cov: priorCovariance(base.post.space, p.variance, base.vectors.values()),
      priorVariance: p.variance,
      // Running rating mean, exactly as replayModel does (no look-ahead).
      ratingMean: RATING_PRIOR_MEAN,
      ratingSum: 0,
      ratingCount: 0,
      asOf: NO_DATE,
      events: 0,
    }
    post.priorTagLogDet = tagBlockLogDet(base.post.space, post.cov)
    const sliders = sliderWeights(prior)
    let k = 0
    for (let f = i; f <= j; f++) {
      const endIso = fromDay(ends[f])
      while (k < observations.length && observations[k].date <= endIso) {
        drift(post, observations[k].date)
        applyObservation(post, observations[k], base.vectors, base.sideVector)
        post.events++
        k++
      }
      // Before any dated event the posterior is the prior: no widening
      // (buildModel does the same; drift() from its no-events date only sets asOf).
      if (post.asOf !== NO_DATE) drift(post, endIso)
      const view = tagWeightView(post, prior)
      const weights: Record<string, number> = {}
      const sd: Record<string, number> = {}
      for (const [tag, v] of Object.entries(view)) {
        weights[tag] = v.weight
        sd[tag] = v.sd
      }
      // Theme axes as the radar draws them (all parents, all active children).
      const axes: DriftFrame["axes"] = {}
      const dist = themeDistribution(
        { post, vectors: base.vectors, observations: observations.slice(0, k), sliders },
        base.themes ?? [],
        Infinity,
        { taste: prior, childrenPerParent: Infinity }
      )
      for (const a of dist) for (const x of [a, ...a.children]) axes[x.key] = { weight: x.weight, sd: x.sd }
      frames[f] = { date: endIso, label: "", weights, sd, axes, events: 0 }
    }
    i = j + 1
  }

  for (let f = 0; f < ends.length; f++) {
    const end = ends[f]
    const prevEnd = f > 0 ? ends[f - 1] : -Infinity
    const inPeriod = (d: number) => d <= end && d > prevEnd
    frames[f].events =
      observations.filter((o) => inPeriod(o.date === NO_DATE ? -Infinity : toDay(o.date))).length +
      tunes.filter((t) => inPeriod(t.day)).length
    const iso = frames[f].date
    frames[f].label =
      end === today
        ? "Now"
        : span <= 42
          ? shortDate(iso)
          : span <= 366
            ? `Wk of ${shortDate(fromDay(end - 6))}`
            : `${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`
  }
  return frames
}

export interface DriftMover {
  tag: string
  from: number
  to: number
  change: number
  /** |change| in units of its combined uncertainty √(sd_from² + sd_to²). */
  z: number
}

/**
 * Movers must exceed their combined uncertainty: |Δ| > z·√(sd₁² + sd₂²).
 * z = 1 is the "outside the ±1 sd bands the timeline shows" rule (two bands
 * of sd₁ and sd₂ stop overlapping at sd₁ + sd₂ ≥ √(sd₁² + sd₂²)), roughly a
 * one-sided p ≈ 0.16 under independence. The two frames share evidence, so
 * they are positively correlated and the true sd of Δ is smaller than
 * √(sd₁² + sd₂²): the rule is conservative. A stricter z (1.96) would almost
 * never fire with one reader's thin data (a tag's prior sd is 0.5 slider
 * units), and this is a headline, not a hypothesis test.
 */
export const MOVER_Z = 1

/** Subgenres that moved by more than their uncertainty between two frames, largest change first. */
export function biggestMovers(from: DriftFrame, to: DriftFrame, n = 3, zMin = MOVER_Z): DriftMover[] {
  const out: DriftMover[] = []
  for (const tag of Object.keys(to.weights)) {
    const a = from.weights[tag] ?? to.weights[tag]
    const b = to.weights[tag]
    const change = Math.round((b - a) * 100) / 100
    if (change === 0) continue
    const s = Math.hypot(from.sd?.[tag] ?? 0, to.sd?.[tag] ?? 0)
    const z = s > 0 ? Math.abs(change) / s : Infinity
    if (z <= zMin) continue
    out.push({ tag, from: a, to: b, change, z: Number.isFinite(z) ? Math.round(z * 100) / 100 : z })
  }
  return out
    .sort((x, y) => Math.abs(y.change) - Math.abs(x.change) || y.z - x.z || x.tag.localeCompare(y.tag))
    .slice(0, n)
}

/**
 * Record a manual slider change. Sliders edit the model's prior, so the
 * applied change is kept as `deltas` on a "tune" entry; driftFrames uses
 * them to reconstruct the prior at past dates. Dragging fires many changes,
 * so consecutive same-day tune entries merge into one, keeping history short.
 */
export function recordTune(
  history: FeedbackEntry[],
  tag: string,
  label: string,
  change: number,
  todayIso: string
): FeedbackEntry[] {
  if (change === 0) return history
  const [head, ...rest] = history
  if (head && head.action === "tune" && head.date === todayIso && head.deltas) {
    const deltas = { ...head.deltas }
    deltas[tag] = Math.round(((deltas[tag] ?? 0) + change) * 1000) / 1000
    if (deltas[tag] === 0) delete deltas[tag]
    const tags = Object.keys(deltas)
    return [
      {
        ...head,
        target: tags.length === 1 ? tags[0] : "sliders",
        note: `Tuned ${tags.length} subgenre slider${tags.length === 1 ? "" : "s"}`,
        deltas,
      },
      ...rest,
    ]
  }
  return [
    {
      date: todayIso,
      action: "tune",
      target: tag,
      note: `Tuned ${label}`,
      deltas: { [tag]: Math.round(change * 1000) / 1000 },
    },
    ...history,
  ]
}
