/*
 * Gentle taste expansion & roster propagation helpers.
 *
 * Philosophy:
 *   - 20 authors is a goal minimum to start with, never a hard ceiling.
 *   - The author roster stays flexible over time (add, promote, watch, mute, remove).
 *   - Chosen authors gently seed the Bayesian prior so recommendations reflect your
 *     starting voices immediately without locking out adjacent or new subgenres.
 *   - Expansion suggestions surface adjacent ("bridge") and under-explored ("frontier")
 *     authors alongside release updates — always opt-in, never forced.
 */
import type { Author, BookRecord, TasteData } from "./types"
import type { Model } from "./model"
import { sameAuthor } from "./follows"
import { canonicalAuthorId } from "./live-catalog"

/** Recommended starting goal minimum (never a hard cap). */
export const AUTHOR_GOAL_MIN = 20

export interface ExpansionCandidate {
  id?: string
  name: string
  tags: string[]
  notableWork?: string
  notable_works?: string[]
  similar_to?: string[]
}

export interface AuthorExpansionSuggestion {
  id: string
  name: string
  tags: string[]
  notableWork?: string
  kind: "bridge" | "frontier" | "live"
  reason: string
  score: number
  anchorAuthor?: string
  frontierTag?: string
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}

function round2(v: number): number {
  return Math.round(v * 100) / 100
}

function tagLabel(key: string, taste: TasteData): string {
  return taste.tag_weights?.[key]?.label ?? key.replace(/-/g, " ")
}

/**
 * Gently propagate a newly chosen author roster into the Bayesian tag prior
 * (`taste.tag_weights`) without zeroing out unrepresented subgenres or
 * overriding explicit manual slider tunes.
 */
export function seedTasteFromRoster(taste: TasteData, authors: readonly Author[]): TasteData {
  const existing = taste.tag_weights ?? {}
  const keys = Object.keys(existing)
  if (keys.length === 0) return taste

  const active = authors.filter((a) => a.tier !== "muted")
  if (active.length === 0) return taste

  const counts: Record<string, number> = {}
  for (const k of keys) counts[k] = 0

  let total = 0
  for (const a of active) {
    const w = a.tier === "core" ? 1.0 : 0.6
    for (const t of a.tags ?? []) {
      if (t in counts) {
        counts[t] += w
        total += w
      }
    }
  }
  if (total <= 0) return taste

  const mean = total / keys.length
  const scale = Math.max(1.5, mean + 1.5)
  const hasManualTune = (taste.feedback_history ?? []).some((e) => e.action === "tune")
  const blend = hasManualTune ? 0.25 : 0.6

  const nextWeights: TasteData["tag_weights"] = {}
  for (const k of keys) {
    const item = existing[k]
    const cur = Number.isFinite(Number(item.weight)) ? Number(item.weight) : 1.0
    const target = clamp(1.0 + 0.55 * ((counts[k] - mean) / scale), 0.72, 1.58)
    const next = round2(clamp(cur * (1 - blend) + target * blend, 0.55, 1.85))
    nextWeights[k] = { ...item, weight: next }
  }

  return {
    ...taste,
    tag_weights: nextWeights,
  }
}

/**
 * Choose target subgenre tags for opt-in live Open Library expansion scouting:
 * 1 strong affinity tag + up to 2 under-represented or high-uncertainty frontier tags.
 */
export function pickExpansionTargetTags(opts: {
  model?: Model
  authors: readonly Author[]
  taste: TasteData
}): string[] {
  const keys = Object.keys(opts.taste.tag_weights ?? {})
  if (keys.length === 0) return []

  const active = opts.authors.filter((a) => a.tier !== "muted")
  const rosterCounts = new Map<string, number>()
  for (const k of keys) rosterCounts.set(k, 0)
  for (const a of active) {
    for (const t of a.tags ?? []) {
      if (rosterCounts.has(t)) rosterCounts.set(t, (rosterCounts.get(t) ?? 0) + 1)
    }
  }

  const ranked = keys.map((k) => {
    const idx = opts.model?.post.space.index[`tag:${k}`]
    const mu = idx !== undefined && opts.model ? opts.model.post.mean[idx] : (Number(opts.taste.tag_weights[k]?.weight ?? 1) - 1) * 0.5
    const unc =
      idx !== undefined && opts.model && opts.model.post.priorVariance[idx] > 0
        ? opts.model.post.cov[idx][idx] / opts.model.post.priorVariance[idx]
        : 1
    const count = rosterCounts.get(k) ?? 0
    return { key: k, mu, unc, count }
  })

  const topLiked = [...ranked].sort((a, b) => b.mu - a.mu || b.count - a.count || a.key.localeCompare(b.key))[0]

  const frontiers = ranked
    .filter((r) => r.key !== topLiked?.key && r.mu > -0.25)
    .sort((a, b) => a.count - b.count || b.unc - a.unc || b.mu - a.mu || a.key.localeCompare(b.key))
    .slice(0, 2)

  return [topLiked?.key, ...frontiers.map((f) => f.key)].filter((x): x is string => Boolean(x))
}

/**
 * Rank non-intrusive, opt-in author expansion suggestions outside the reader's
 * current roster: mixes "bridge" authors (connected to favorite voices while
 * introducing a fresh angle) with "frontier" authors (opening under-explored
 * subgenres where the Bayesian model still has high uncertainty).
 */
export function suggestExpansionAuthors(opts: {
  model?: Model
  authors: readonly Author[]
  books?: readonly BookRecord[]
  taste: TasteData
  candidatePool: readonly ExpansionCandidate[]
  dismissedIds?: ReadonlySet<string>
  limit?: number
}): AuthorExpansionSuggestion[] {
  const limit = opts.limit ?? 6
  const dismissed = opts.dismissedIds ?? new Set<string>()
  const roster = [...opts.authors]
  const active = roster.filter((a) => a.tier !== "muted")
  const knownKeys = Object.keys(opts.taste.tag_weights ?? {})

  // Tag affinity (posterior mean when model available, else centered slider weight)
  // and uncertainty ratio (posterior var / prior var)
  const tagMean = new Map<string, number>()
  const tagUnc = new Map<string, number>()
  const rosterTagCount = new Map<string, number>()

  for (const k of knownKeys) {
    const idx = opts.model?.post.space.index[`tag:${k}`]
    const mu =
      idx !== undefined && opts.model
        ? opts.model.post.mean[idx]
        : (Number(opts.taste.tag_weights[k]?.weight ?? 1) - 1) * 0.5
    const unc =
      idx !== undefined && opts.model && opts.model.post.priorVariance[idx] > 0
        ? opts.model.post.cov[idx][idx] / opts.model.post.priorVariance[idx]
        : 1
    tagMean.set(k, mu)
    tagUnc.set(k, unc)
    rosterTagCount.set(k, 0)
  }

  for (const a of active) {
    for (const t of a.tags ?? []) {
      if (rosterTagCount.has(t)) {
        rosterTagCount.set(t, (rosterTagCount.get(t) ?? 0) + (a.tier === "core" ? 1 : 0.6))
      }
    }
  }

  // Build similar_to reverse index from active roster
  const similarAnchorById = new Map<string, Author>()
  for (const a of active) {
    for (const simId of a.similar_to ?? []) {
      if (!similarAnchorById.has(simId) || a.tier === "core") {
        similarAnchorById.set(simId, a)
      }
    }
  }

  // Rated book count per author (if candidate already has books in catalog)
  const ratedAuthors = new Set<string>()
  for (const b of opts.books ?? []) {
    if ((b.rating ?? 0) > 0 && b.author) ratedAuthors.add(canonicalAuthorId(b.author))
  }

  // Dedupe candidates & exclude anyone already on the roster (including muted) or dismissed
  const deduped = new Map<string, ExpansionCandidate>()
  for (const c of opts.candidatePool) {
    const name = c.name.trim()
    if (!name) continue
    const id = c.id?.trim() || canonicalAuthorId(name)
    if (dismissed.has(id)) continue
    if (roster.some((a) => a.id === id || sameAuthor({ id, name }, a, roster))) continue
    if (!deduped.has(id)) {
      deduped.set(id, { ...c, id, name })
    }
  }

  const maxRosterCount = Math.max(1, ...rosterTagCount.values())

  const scored: AuthorExpansionSuggestion[] = []
  for (const [id, c] of deduped.entries()) {
    const tags = [...new Set(c.tags.filter(Boolean))]
    const anchor = similarAnchorById.get(id)
    const notableWork = c.notableWork ?? c.notable_works?.[0]

    // Split candidate's tags into familiar/liked vs frontier (under-represented or uncertain)
    let affinitySum = 0
    let likedTag: string | undefined
    let bestLikedScore = -Infinity
    let frontierTag: string | undefined
    let bestFrontierScore = -Infinity

    for (const t of tags) {
      const mu = tagMean.get(t) ?? 0
      const unc = tagUnc.get(t) ?? 0.8
      const rc = rosterTagCount.get(t) ?? 0
      affinitySum += mu

      if (rc > 0 || mu > 0.05) {
        const ls = mu + (rc / maxRosterCount) * 0.4
        if (ls > bestLikedScore) {
          bestLikedScore = ls
          likedTag = t
        }
      }

      const scarcity = 1 - Math.min(1, rc / Math.max(2, maxRosterCount))
      if (mu > -0.25 && (scarcity >= 0.45 || unc >= 0.65)) {
        const fs = scarcity * 0.7 + unc * 0.5 + Math.max(0, mu) * 0.3
        if (fs > bestFrontierScore) {
          bestFrontierScore = fs
          frontierTag = t
        }
      }
    }

    const avgAffinity = tags.length > 0 ? affinitySum / tags.length : 0
    const isUnratedBonus = ratedAuthors.has(id) ? 0 : 0.15

    const isBridge = Boolean(anchor || (likedTag && frontierTag && likedTag !== frontierTag))
    const kind: "bridge" | "frontier" = isBridge ? "bridge" : "frontier"

    let score = avgAffinity + isUnratedBonus
    if (anchor) score += anchor.tier === "core" ? 0.9 : 0.55
    if (likedTag && frontierTag && likedTag !== frontierTag) score += 0.5
    if (frontierTag) score += Math.max(0, bestFrontierScore) * 0.45

    let reason: string
    if (anchor && frontierTag) {
      reason = `Similar to ${anchor.name} · opens up ${tagLabel(frontierTag, opts.taste)}`
    } else if (anchor) {
      reason = `Recommended alongside ${anchor.name}`
    } else if (likedTag && frontierTag && likedTag !== frontierTag) {
      reason = `Bridges ${tagLabel(likedTag, opts.taste)} with ${tagLabel(frontierTag, opts.taste)}`
    } else if (frontierTag) {
      reason = `Broaden your horizon · explore ${tagLabel(frontierTag, opts.taste)}`
    } else if (likedTag) {
      reason = `Fresh voice in ${tagLabel(likedTag, opts.taste)}`
    } else {
      reason = "Outside your current roster · worth a look"
    }

    scored.push({
      id,
      name: c.name,
      tags,
      notableWork,
      kind,
      reason,
      score,
      anchorAuthor: anchor?.name,
      frontierTag,
    })
  }

  scored.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))

  if (limit <= 2) return scored.slice(0, limit)

  // Guarantee gentle balance: include both bridge picks (close to comfort zone)
  // and frontier picks (encouraging expansion without forcing it).
  const bridges = scored.filter((s) => s.kind === "bridge")
  const frontiers = scored.filter((s) => s.kind === "frontier")
  const out: AuthorExpansionSuggestion[] = []
  const pickedIds = new Set<string>()
  const push = (item?: AuthorExpansionSuggestion) => {
    if (!item || pickedIds.has(item.id) || out.length >= limit) return
    pickedIds.add(item.id)
    out.push(item)
  }

  // Up to 60% bridge, 40% frontier, then backfill by score
  const targetBridges = Math.ceil(limit * 0.6)
  for (const b of bridges.slice(0, targetBridges)) push(b)
  for (const f of frontiers) {
    if (out.length >= limit) break
    push(f)
  }
  for (const s of scored) {
    if (out.length >= limit) break
    push(s)
  }

  return out
}
