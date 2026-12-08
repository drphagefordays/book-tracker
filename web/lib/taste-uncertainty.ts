/*
 * How sure the app is about each subgenre weight, and which calibration card
 * would teach it the most.
 *
 * Model. Each subgenre weight w_t has a Gaussian belief. Every response that
 * nudges w_t (a rating, a triage answer, an A/B pick, moving an author) is
 * treated as one independent noisy observation of it, which is exactly how the
 * nudges are applied. With prior variance σ₀² and observation noise σₑ², the
 * conjugate update after n observations gives
 *
 *     σ²(n) = 1 / (1/σ₀² + n/σₑ²)
 *
 * We take σ₀ = σₑ = 0.4 weight units (weights live in 0.2–2.0, so ±0.4 is
 * "don't really know"), which makes σ²(n) = 0.16 / (1 + n).
 *
 * Choosing a card. The expected information from observing a Gaussian
 * quantity once is its entropy reduction, ½·ln(1 + σ²/σₑ²) nats (Lindley
 * 1956; MacKay 1992, "Information-based objective functions for active data
 * selection"). A card informs every tag it would nudge, so its value is the
 * sum over those tags. A round of three is picked greedily: after each pick
 * the chosen tags are counted as observed before scoring the next card, so a
 * round doesn't spend all three cards on the same unknown. For this kind of
 * submodular objective, greedy selection is within (1 − 1/e) of the best set
 * (Krause & Guestrin 2005, "Near-optimal nonmyopic value of information").
 *
 * This counts evidence, not direction: two contradicting answers shrink σ as
 * much as two agreeing ones. That is the honest limit of a fixed-noise model.
 */
import type { Author, ScoredBook, TasteData } from "./types"

export const PRIOR_SD = 0.4
export const OBS_SD = 0.4
const PRIOR_VAR = PRIOR_SD ** 2
const OBS_VAR = OBS_SD ** 2

/** Tags a response about this book nudges (mirrors nudgeTaste's top 3). */
export function probedTags(book: Pick<ScoredBook, "matched_tags">): string[] {
  return book.matched_tags.slice(0, 3)
}

export interface MatchupLike {
  id: string
  a: { title: string; tags: string[] }
  b: { title: string; tags: string[] }
}

/** Tags an A/B pick nudges whichever side wins: the winner's, plus the loser's own. */
export function matchupTags(m: MatchupLike): string[] {
  return [...new Set([...m.a.tags, ...m.b.tags])]
}

/** Observations recorded so far for each tag in taste.tag_weights. */
export function evidenceCounts(
  taste: TasteData,
  books: ScoredBook[],
  authors: Author[],
  matchups: MatchupLike[]
): Record<string, number> {
  const n: Record<string, number> = {}
  for (const tag of Object.keys(taste.tag_weights ?? {})) n[tag] = 0
  const add = (tags: string[], k = 1) => {
    for (const t of tags) if (t in n) n[t] += k
  }

  // Ratings and triage answers live on the books themselves.
  for (const b of books) {
    const tags = probedTags(b)
    if ((b.rating ?? 0) > 0) add(tags)
    if (b.user_signal) add(tags)
  }

  // A/B picks and author moves are only in the feedback log.
  const byWinner = new Map<string, MatchupLike>()
  for (const m of matchups) {
    byWinner.set(m.a.title, m)
    byWinner.set(m.b.title, m)
  }
  for (const f of taste.feedback_history ?? []) {
    // Book responses are counted from the books above; the log only adds
    // A/B picks and author moves. Newer entries record exactly which tags
    // moved, so use that when it's there.
    const logged = f.action === "matchup" || f.action === "matchup-soften" ||
      f.action === "core" || f.action === "watchlist" || f.action === "muted"
    if (logged && f.deltas) {
      add(Object.keys(f.deltas))
      continue
    }
    if (f.action === "matchup") {
      const m = byWinner.get(f.target)
      if (m) add(matchupTags(m))
    } else if (f.action === "core" || f.action === "watchlist" || f.action === "muted") {
      const a = authors.find((x) => x.name === f.target)
      if (a) add(a.tags.slice(0, 3))
    }
  }
  return n
}

export function posteriorVar(n: number): number {
  return 1 / (1 / PRIOR_VAR + n / OBS_VAR)
}

export function posteriorSd(n: number): number {
  return Math.sqrt(posteriorVar(n))
}

/** Expected information (bits) from one more observation of each tag. */
export function expectedBits(tags: string[], counts: Record<string, number>): number {
  let nats = 0
  for (const t of tags) {
    if (!(t in counts)) continue
    nats += 0.5 * Math.log(1 + posteriorVar(counts[t]) / OBS_VAR)
  }
  return nats / Math.LN2
}

export interface Probe {
  /** The tags this card asks about, least certain first. */
  tags: { tag: string; sd: number }[]
  bits: number
}

export function describeProbe(tags: string[], counts: Record<string, number>): Probe {
  return {
    tags: tags
      .filter((t) => t in counts)
      .map((tag) => ({ tag, sd: posteriorSd(counts[tag]) }))
      .sort((a, b) => b.sd - a.sd),
    bits: expectedBits(tags, counts),
  }
}

/**
 * Greedy max-information batch. `tagsOf` gives the tags each candidate would
 * nudge; `tiebreak` (higher first) orders cards of equal value.
 */
export function pickMostInformative<T>(
  candidates: T[],
  tagsOf: (c: T) => string[],
  counts: Record<string, number>,
  k: number,
  tiebreak: (c: T) => number = () => 0
): { item: T; probe: Probe }[] {
  const working = { ...counts }
  const pool = [...candidates]
  const out: { item: T; probe: Probe }[] = []
  while (out.length < k && pool.length > 0) {
    let best = -1
    let bestBits = -Infinity
    for (let i = 0; i < pool.length; i++) {
      const bits = expectedBits(tagsOf(pool[i]), working)
      if (
        bits > bestBits + 1e-9 ||
        (Math.abs(bits - bestBits) <= 1e-9 && tiebreak(pool[i]) > tiebreak(pool[best]))
      ) {
        best = i
        bestBits = bits
      }
    }
    const [item] = pool.splice(best, 1)
    const tags = tagsOf(item)
    out.push({ item, probe: describeProbe(tags, working) })
    for (const t of tags) if (t in working) working[t] += 1
  }
  return out
}

/**
 * Overall certainty, 0–1: the share of prior entropy removed, averaged over
 * subgenres. 0 = nothing known, approaching 1 as every σ shrinks.
 */
export function overallCertainty(counts: Record<string, number>): number {
  const tags = Object.keys(counts)
  if (tags.length === 0) return 0
  let sum = 0
  for (const t of tags) sum += 1 - posteriorSd(counts[t]) / PRIOR_SD
  return sum / tags.length
}
