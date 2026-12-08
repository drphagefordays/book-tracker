import type { FeedbackEntry, TasteData } from "./types"

/*
 * Taste drift: your subgenre weights at past points in time.
 *
 * Every nudge records the exact per-tag change it applied (after clamping to
 * 0.2–2.0) on its feedback entry as `deltas`. Replaying backwards is then
 * exact: weights at the end of a period = today's weights − the sum of every
 * delta recorded after that period. Entries from before deltas were recorded
 * carry none, so history before them shows as flat.
 *
 * Frame spacing adapts to how much history there is: one frame per day for
 * up to ~6 weeks, per ISO week up to a year, per month beyond that.
 */
export interface DriftFrame {
  /** ISO date at the end of the period. */
  date: string
  label: string
  weights: Record<string, number>
  /** Entries that changed weights within this period. */
  events: number
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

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

export function driftFrames(taste: TasteData, todayIso: string, maxFrames = 24): DriftFrame[] {
  const current: Record<string, number> = {}
  for (const [k, w] of Object.entries(taste.tag_weights ?? {})) current[k] = Number(w.weight)

  const entries = (taste.feedback_history ?? []).filter(
    (e) => hasDeltas(e) && e.date && e.date.length >= 10
  )
  const today = toDay(todayIso)
  if (entries.length === 0) {
    return [{ date: todayIso, label: "Now", weights: current, events: 0 }]
  }
  const first = Math.min(...entries.map((e) => toDay(e.date)))
  const span = today - first

  // Period boundaries (inclusive end days), oldest first, ending today.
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
  // Too many periods: sample evenly, always keeping the first (pre-history)
  // and the last (today).
  const trimmed =
    ends.length <= maxFrames
      ? ends
      : Array.from(
          { length: maxFrames },
          (_, i) => ends[Math.round((i * (ends.length - 1)) / (maxFrames - 1))]
        )

  const frames: DriftFrame[] = []
  for (let i = 0; i < trimmed.length; i++) {
    const end = trimmed[i]
    const prevEnd = i > 0 ? trimmed[i - 1] : -Infinity
    const weights = { ...current }
    let events = 0
    for (const e of entries) {
      const d = toDay(e.date)
      if (d > end) {
        for (const [k, v] of Object.entries(e.deltas ?? {})) {
          if (k in weights) weights[k] = Math.round((weights[k] - v) * 1000) / 1000
        }
      } else if (d > prevEnd) {
        events++
      }
    }
    const iso = fromDay(end)
    const label =
      end === today
        ? "Now"
        : span <= 42
          ? shortDate(iso)
          : span <= 366
            ? `Wk of ${shortDate(fromDay(end - 6))}`
            : `${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`
    frames.push({ date: iso, label, weights, events })
  }
  return frames
}

export interface DriftMover {
  tag: string
  from: number
  to: number
  change: number
}

/** Subgenres that moved most between two frames, largest change first. */
export function biggestMovers(from: DriftFrame, to: DriftFrame, n = 3): DriftMover[] {
  return Object.keys(to.weights)
    .map((tag) => ({
      tag,
      from: from.weights[tag] ?? to.weights[tag],
      to: to.weights[tag],
      change: Math.round((to.weights[tag] - (from.weights[tag] ?? to.weights[tag])) * 100) / 100,
    }))
    .filter((m) => m.change !== 0)
    .sort((a, b) => Math.abs(b.change) - Math.abs(a.change))
    .slice(0, n)
}

/**
 * Record a manual slider change. Dragging fires many changes, so consecutive
 * same-day tune entries merge into one, keeping history short.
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
