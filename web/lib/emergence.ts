import type { BookRecord } from "./types"

/**
 * Subgenre emergence radar: which subgenres, and which subgenre pairings
 * ("micro-genres", e.g. post-human AI × space opera), take a larger share of
 * upcoming releases than of the recent baseline?
 *
 * Windows. Upcoming = release after today (year-only dates count when the year
 * is later). Baseline = released in the last BASELINE_DAYS. Logged reading
 * history (is_cataloged) is left out: it measures you, not the market.
 *
 * For each cluster c with k_u of n_u upcoming and k_b of n_b baseline books:
 *   - Shares are shrunk towards the pooled rate p0 = (k_u+k_b)/(n_u+n_b) with
 *     a Beta prior worth PRIOR_HITS cluster books (strength PRIOR_HITS / p0,
 *     empirical Bayes), so 1 upcoming vs 0 baseline books can't read as a
 *     huge jump. Lift = shrunk upcoming share ÷ shrunk baseline share; lift 1
 *     means no change.
 *   - One-sided Fisher exact test: P(X ≥ k_u) under the hypergeometric null
 *     that the cluster's books fall into the two windows at random.
 *   - Benjamini–Hochberg q-values over every cluster with total support
 *     ≥ MIN_TEST_SUPPORT (filtering on the total, not on k_u, keeps the
 *     filter independent of the test under the null; Bourgon et al. 2010).
 *   - Pairs also get a co-occurrence lift in the upcoming window,
 *     k_ab·n_u / (k_a·k_b): above 1 means the two tags travel together more
 *     than chance, i.e. a real micro-genre rather than two popular tags.
 *
 * Status needs at least MIN_SUPPORT upcoming books:
 *   emerging  lift ≥ 1.5 and q ≤ 0.10
 *   rising    lift ≥ 1.2 (direction only; not statistically supported yet)
 *   fading    lift ≤ 0.67 with ≥ MIN_SUPPORT baseline books
 *   steady    otherwise
 * With a catalogue of a few dozen books most clusters will be "rising" at
 * best: the test has little power, and the radar says so rather than inventing
 * trends. It also only sees what the scanner tracks, which is biased towards
 * authors you already follow.
 */

export const BASELINE_DAYS = 365
export const MIN_SUPPORT = 3
export const MIN_TEST_SUPPORT = 4
export const PRIOR_HITS = 2
export const Q_THRESHOLD = 0.1

export type EmergenceStatus = "emerging" | "rising" | "steady" | "fading"

export interface EmergenceCluster {
  key: string
  tags: string[]
  upcoming: number
  baseline: number
  nUpcoming: number
  nBaseline: number
  shareUpcoming: number
  shareBaseline: number
  lift: number
  /** Pairs only: co-occurrence lift within the upcoming window. */
  cooccurrence?: number
  p: number | null
  q: number | null
  status: EmergenceStatus
  /** Upcoming book ids in this cluster. */
  bookIds: string[]
}

export interface EmergenceReport {
  nUpcoming: number
  nBaseline: number
  tested: number
  clusters: EmergenceCluster[]
}

const logFactCache: number[] = [0]
function logFact(n: number): number {
  for (let i = logFactCache.length; i <= n; i++) logFactCache[i] = logFactCache[i - 1] + Math.log(i)
  return logFactCache[n]
}
function logChoose(n: number, k: number): number {
  if (k < 0 || k > n) return -Infinity
  return logFact(n) - logFact(k) - logFact(n - k)
}

/** One-sided Fisher exact: P(X ≥ k) for X ~ Hypergeometric(N total, K successes, n draws). */
export function fisherUpperTail(k: number, N: number, K: number, n: number): number {
  const denom = logChoose(N, n)
  let p = 0
  for (let x = k; x <= Math.min(K, n); x++) {
    p += Math.exp(logChoose(K, x) + logChoose(N - K, n - x) - denom)
  }
  return Math.min(1, p)
}

/** Benjamini–Hochberg step-up q-values, in the input order. */
export function benjaminiHochberg(ps: number[]): number[] {
  const m = ps.length
  const order = ps.map((p, i) => [p, i] as const).sort((a, b) => a[0] - b[0])
  const q = new Array<number>(m)
  let prev = 1
  for (let r = m - 1; r >= 0; r--) {
    const [p, i] = order[r]
    prev = Math.min(prev, (p * m) / (r + 1))
    q[i] = prev
  }
  return q
}

type Window = "upcoming" | "baseline" | null

export function releaseWindow(release: string | undefined, todayIso: string): Window {
  if (!release) return null
  if (/^\d{4}$/.test(release)) {
    return Number(release) > Number(todayIso.slice(0, 4)) ? "upcoming" : null
  }
  const iso = release.length === 7 ? `${release}-28` : release.slice(0, 10)
  const t = new Date(`${iso}T00:00:00`).getTime()
  const today = new Date(`${todayIso}T00:00:00`).getTime()
  if (Number.isNaN(t) || Number.isNaN(today)) return null
  if (t > today) return "upcoming"
  return today - t <= BASELINE_DAYS * 86_400_000 ? "baseline" : null
}

function round(n: number, places = 3): number {
  const f = 10 ** places
  return Math.round(n * f) / f
}

export function computeEmergence(books: BookRecord[], todayIso: string): EmergenceReport {
  const up: BookRecord[] = []
  const base: BookRecord[] = []
  for (const b of books) {
    if (b.is_cataloged) continue
    const w = releaseWindow(b.release_date, todayIso)
    if (w === "upcoming") up.push(b)
    else if (w === "baseline") base.push(b)
  }
  const nU = up.length
  const nB = base.length

  const keysOf = (b: BookRecord): string[] => {
    const tags = [...new Set(b.tags ?? [])].sort()
    const keys = [...tags]
    for (let i = 0; i < tags.length; i++)
      for (let j = i + 1; j < tags.length; j++) keys.push(`${tags[i]}|${tags[j]}`)
    return keys
  }

  const count = new Map<string, { u: number; b: number; ids: string[] }>()
  for (const b of up)
    for (const k of keysOf(b)) {
      const c = count.get(k) ?? { u: 0, b: 0, ids: [] }
      c.u++
      c.ids.push(b.id)
      count.set(k, c)
    }
  for (const b of base)
    for (const k of keysOf(b)) {
      const c = count.get(k) ?? { u: 0, b: 0, ids: [] }
      c.b++
      count.set(k, c)
    }

  const N = nU + nB
  const clusters: EmergenceCluster[] = []
  for (const [key, c] of count) {
    const tags = key.split("|")
    const p0 = N > 0 ? (c.u + c.b) / N : 0
    const m = p0 > 0 ? PRIOR_HITS / p0 : 0
    const sU = (c.u + m * p0) / (nU + m)
    const sB = (c.b + m * p0) / (nB + m)
    const lift = sB > 0 ? sU / sB : 1
    let cooccurrence: number | undefined
    if (tags.length === 2) {
      const a = count.get(tags[0])?.u ?? 0
      const bb = count.get(tags[1])?.u ?? 0
      cooccurrence = a > 0 && bb > 0 ? round((c.u * nU) / (a * bb), 2) : undefined
    }
    const testable = nU > 0 && nB > 0 && c.u + c.b >= MIN_TEST_SUPPORT
    clusters.push({
      key,
      tags,
      upcoming: c.u,
      baseline: c.b,
      nUpcoming: nU,
      nBaseline: nB,
      shareUpcoming: round(sU),
      shareBaseline: round(sB),
      lift: round(lift, 2),
      cooccurrence,
      p: testable ? round(fisherUpperTail(c.u, N, c.u + c.b, nU), 4) : null,
      q: null,
      status: "steady",
      bookIds: c.ids,
    })
  }

  const tested = clusters.filter((c) => c.p !== null)
  const qs = benjaminiHochberg(tested.map((c) => c.p as number))
  tested.forEach((c, i) => (c.q = round(qs[i], 4)))

  for (const c of clusters) {
    // A pair whose tags don't actually travel together is just two popular tags.
    const isMicro = c.tags.length === 1 || (c.cooccurrence ?? 0) >= 1
    if (c.upcoming >= MIN_SUPPORT && isMicro && c.lift >= 1.5 && c.q !== null && c.q <= Q_THRESHOLD)
      c.status = "emerging"
    else if (c.upcoming >= MIN_SUPPORT && isMicro && c.lift >= 1.2) c.status = "rising"
    else if (c.baseline >= MIN_SUPPORT && c.lift <= 0.67) c.status = "fading"
  }

  const rank: Record<EmergenceStatus, number> = { emerging: 0, rising: 1, fading: 3, steady: 2 }
  clusters.sort(
    (a, b) => rank[a.status] - rank[b.status] || b.lift - a.lift || b.upcoming - a.upcoming
  )
  return { nUpcoming: nU, nBaseline: nB, tested: tested.length, clusters }
}
