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
import type { Author, AuthorTier, BookRecord, TasteData } from "./types"
import { type Model, predict } from "./model"
import { normCdf } from "./model/math"
import { sameAuthor } from "./follows"
import { canonicalAuthorId, findCanonicalAuthor } from "./live-catalog"
import { type SignalState, recordAddAuthor, recordMoveAuthor } from "./signals"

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
/** Bayes-UCB quantile for author suggestions: z = 1 is the 84th percentile of utility. */
export const UCB_Z = 1
/** Stars added for a curated similar_to link: below the half-star rating step, so it only orders near-ties. */
export const ANCHOR_TIE_BREAK = 0.05
/** J9: a tag is "liked" when P(w > 0) ≥ this under the posterior (z ≈ 0.84). */
export const BRIDGE_LIKED_P = 0.8
/** J9: a tag is "frontier" while fewer rated books than this carry it (discovery's FRONTIER_MAX_RATED)… */
export const BRIDGE_FRONTIER_RATED = 3
/** …and it is not retired: P(w > 0) ≥ this (discovery's RETIRE_P). */
export const BRIDGE_FRONTIER_MIN_P = 0.2

/**
 * Model view of each tag for bridge labels (plan J9): P(w_t > 0) =
 * Φ(μ_t/σ_t) from the posterior marginal, and the number of rated books
 * carrying the tag (feature ≥ 0.5). Liked = P ≥ 0.8; frontier = rated in
 * < 3 books and P ≥ 0.2. A bridge author carries both kinds.
 */
function tagEvidence(model: Model, books: readonly BookRecord[]) {
  const { names, index } = model.post.space
  const pPos = new Map<string, number>()
  const sd = new Map<string, number>()
  for (const n of names) {
    if (!n.startsWith("tag:")) continue
    const i = index[n]
    const s = Math.sqrt(Math.max(model.post.cov[i][i], 1e-12))
    pPos.set(n.slice(4), normCdf(model.post.mean[i] / s))
    sd.set(n.slice(4), s)
  }
  const rated = new Map<string, number>()
  for (const b of books) {
    if (!((b.rating ?? 0) > 0)) continue
    const x = model.featuresOf(b)
    for (const n of names)
      if (n.startsWith("tag:") && (x[index[n]] ?? 0) >= 0.5) rated.set(n.slice(4), (rated.get(n.slice(4)) ?? 0) + 1)
  }
  return { pPos, sd, rated }
}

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
  const ev = opts.model ? tagEvidence(opts.model, opts.books ?? []) : null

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

    if (ev) {
      // J9: with a model, liked and frontier come from the posterior and the
      // rated-book counts, not the hand-tuned scarcity/uncertainty mix above.
      likedTag = undefined
      frontierTag = undefined
      let bestP = -1
      let bestSd = -1
      for (const t of tags) {
        const p = ev.pPos.get(t)
        if (p === undefined) continue
        const n = ev.rated.get(t) ?? 0
        if (p >= BRIDGE_LIKED_P && n >= BRIDGE_FRONTIER_RATED && p > bestP) {
          bestP = p
          likedTag = t
        } else if (n < BRIDGE_FRONTIER_RATED && p >= BRIDGE_FRONTIER_MIN_P && (ev.sd.get(t) ?? 0) > bestSd) {
          bestSd = ev.sd.get(t) ?? 0
          frontierTag = t
        }
      }
    }

    const avgAffinity = tags.length > 0 ? affinitySum / tags.length : 0
    const isUnratedBonus = ratedAuthors.has(id) ? 0 : 0.15

    const isBridge = Boolean(anchor || (likedTag && frontierTag && likedTag !== frontierTag))
    const kind: "bridge" | "frontier" = isBridge ? "bridge" : "frontier"

    let score: number
    if (opts.model) {
      // Plan J4: score by the model, not by hand weights. A typical book by
      // this author is the candidate's tags in order (an untracked author:
      // no tier feature). Bayes-UCB (Kaufmann, Cappé & Garivier 2012,
      // AISTATS) ranks by an upper posterior quantile of its utility,
      // μ + z·σ with z = UCB_Z: optimism in proportion to what the model
      // doesn't know, so an author opening an uncertain genre can outrank a
      // safe near-copy only when the upside is plausibly real. The curated
      // similar_to anchor is evidence the model can't see: it breaks ties.
      const x = opts.model.featuresOf({ id: `expansion:${id}`, title: "", author: c.name, tags } as BookRecord)
      const p = predict(opts.model.post, x)
      score = p.utility + UCB_Z * Math.sqrt(p.utilityVar) + (anchor ? ANCHOR_TIE_BREAK : 0)
    } else {
      // No model yet (onboarding): the slider prior is all there is.
      score = avgAffinity + isUnratedBonus
      if (anchor) score += anchor.tier === "core" ? 0.9 : 0.55
      if (likedTag && frontierTag && likedTag !== frontierTag) score += 0.5
      if (frontierTag) score += Math.max(0, bestFrontierScore) * 0.45
    }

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

// ---------------------------------------------------------------------------
// Book-to-Author Auto-Expansion & Living Engagement Metrics
// ---------------------------------------------------------------------------

export type BookAuthorEngagementReason =
  | "want"
  | "reading"
  | "read"
  | "save"
  | "rate"
  | "log"
  | "discover"

export interface BookAuthorExpansionResult {
  state: SignalState
  action: "none" | "added" | "promoted"
  author?: Author
  previousTier?: AuthorTier
}

const IGNORED_AUTHOR_NAMES = new Set(["unknown", "unknown author", "various", "various authors", "anonymous", "n/a"])

/**
 * Automatically grow and refine the author roster when a reader elects a book
 * to read (Want, Reading, Read, Boost/Save, Log Book, Discovery, or Rate >= 3.5★):
 *  - New author -> added to Watchlist (or Core if rated >= 4.5★), carrying over
 *    canonical metadata & the book's matched subgenre tags.
 *  - Existing Watchlist author -> promoted to Core upon rating >= 4.5★ or
 *    finishing a 2nd book by that author.
 *  - Explicitly Muted author -> never auto-unmuted (respects explicit user intent).
 */
export function expandAuthorFromBook(
  state: SignalState,
  opts: {
    book: BookRecord
    reason: BookAuthorEngagementReason
    todayIso: string
    catalogAuthors?: readonly Author[]
    rating?: number
  }
): BookAuthorExpansionResult {
  const rawName = (opts.book.author ?? "").trim()
  if (!rawName || IGNORED_AUTHOR_NAMES.has(rawName.toLowerCase())) {
    return { state, action: "none" }
  }

  const effectiveRating = opts.rating ?? opts.book.rating ?? 0
  if (opts.reason === "rate" && effectiveRating < 3.5) {
    return { state, action: "none" }
  }

  const existing = state.authorsData.authors.find(
    (a) =>
      (opts.book.author_id && a.id === opts.book.author_id) ||
      sameAuthor({ id: opts.book.author_id, name: rawName }, a, state.authorsData.authors)
  )

  if (existing) {
    if (existing.tier === "muted") {
      return { state, action: "none", author: existing }
    }
    if (existing.tier === "watchlist") {
      const readCount = state.booksData.books.filter(
        (b) =>
          b.reading_status === "read" &&
          (b.author_id === existing.id || sameAuthor(b.author, existing, state.authorsData.authors))
      ).length
      const shouldPromote =
        (opts.reason === "rate" && effectiveRating >= 4.5) ||
        (opts.reason === "read" && readCount >= 2) ||
        (opts.reason === "log" && (effectiveRating >= 4.5 || readCount >= 2))
      if (shouldPromote) {
        const moved = recordMoveAuthor(state, { authorId: existing.id, tier: "core" }, opts.todayIso)
        if (moved.entry) {
          const promoted = moved.state.authorsData.authors.find((a) => a.id === existing.id) ?? {
            ...existing,
            tier: "core" as AuthorTier,
          }
          return {
            state: moved.state,
            action: "promoted",
            author: promoted,
            previousTier: "watchlist",
          }
        }
      }
    }
    return { state, action: "none", author: existing }
  }

  // Brand-new author -> resolve against catalog pool if available and inscribe
  const knownPool = [...state.authorsData.authors, ...(opts.catalogAuthors ?? [])]
  const canonical = findCanonicalAuthor(rawName, knownPool)
  const authorId = canonical?.id ?? (opts.book.author_id?.trim() || canonicalAuthorId(rawName))
  const authorName = canonical?.name ?? rawName
  const knownTagSet = new Set(Object.keys(state.tasteData.tag_weights ?? {}))
  const bookTags = (opts.book.tags ?? []).filter((t) => knownTagSet.size === 0 || knownTagSet.has(t))
  const mergedTags = [...new Set([...(canonical?.tags ?? []), ...bookTags])]
  const notableWorks = [...new Set([opts.book.title, ...(canonical?.notable_works ?? [])].filter(Boolean))].slice(0, 6)
  const aliases = [
    ...new Set([
      ...(canonical?.aliases ?? []),
      ...(canonical && canonical.name.toLowerCase() !== rawName.toLowerCase() ? [rawName] : []),
    ]),
  ]
  const initialTier: AuthorTier =
    (opts.reason === "rate" || opts.reason === "log") && effectiveRating >= 4.5 ? "core" : "watchlist"

  const added = recordAddAuthor(
    state,
    {
      id: authorId,
      name: authorName,
      tier: initialTier,
      tags: mergedTags,
      notable_works: notableWorks,
      similar_to: canonical?.similar_to,
      aliases: aliases.length > 0 ? aliases : undefined,
    },
    opts.todayIso
  )
  if (!added.entry) {
    return { state, action: "none" }
  }

  // Ensure the triggering book's author_id points cleanly at the newly added author
  const alignedBooks = added.state.booksData.books.map((b) =>
    b.id === opts.book.id && b.author_id !== authorId ? { ...b, author_id: authorId } : b
  )
  const nextState: SignalState = {
    ...added.state,
    booksData: { ...added.state.booksData, books: alignedBooks },
  }
  const createdAuthor = nextState.authorsData.authors.find((a) => a.id === authorId)
  return {
    state: nextState,
    action: "added",
    author: createdAuthor,
  }
}

export type AuthorBondLevel = "unexplored" | "queued" | "explored" | "devoted" | "patron"

export interface AuthorEngagementStats {
  authorId: string
  totalBooks: number
  readCount: number
  readingCount: number
  queuedCount: number
  ratedCount: number
  avgRating: number | null
  reviewCount: number
  engaged: boolean
  devoted: boolean
  bond: AuthorBondLevel
  bondLabel: string
}

const BOND_LABELS: Record<AuthorBondLevel, string> = {
  unexplored: "Unexplored",
  queued: "On Deck",
  explored: "Explored",
  devoted: "Devoted",
  patron: "Patron",
}

/**
 * Compute per-author engagement depth from the reader's live books & notes so
 * both the Authors list and progression engine treat author-book relationships
 * as rich engagement milestones rather than passive lists.
 */
export function computeAuthorEngagement(
  authors: readonly Author[],
  books: readonly BookRecord[],
  marginalia?: Record<string, string>
): Map<string, AuthorEngagementStats> {
  const out = new Map<string, AuthorEngagementStats>()
  const authorsList: Author[] = [...authors]
  for (const a of authorsList) {
    let totalBooks = 0
    let readCount = 0
    let readingCount = 0
    let queuedCount = 0
    let ratedCount = 0
    let ratingSum = 0
    let reviewCount = 0

    for (const b of books) {
      if (b.author_id !== a.id && !sameAuthor(b.author, a, authorsList)) continue
      totalBooks++
      if (b.reading_status === "read") readCount++
      else if (b.reading_status === "reading") readingCount++
      else if (b.reading_status === "want" || b.user_signal === "liked") queuedCount++

      if ((b.rating ?? 0) > 0) {
        ratedCount++
        ratingSum += b.rating!
      }
      const noteLen = Math.max(
        (b.user_note ?? "").trim().length,
        (marginalia?.[b.id] ?? "").trim().length
      )
      if (noteLen >= 20) reviewCount++
    }

    const avgRating = ratedCount > 0 ? Math.round((ratingSum / ratedCount) * 10) / 10 : null
    const engaged = readCount + readingCount + queuedCount + ratedCount + reviewCount > 0
    const devoted = readCount >= 2 || (ratedCount >= 2 && (avgRating ?? 0) >= 4)

    let bond: AuthorBondLevel = "unexplored"
    if (readCount >= 3 || (readCount >= 2 && (avgRating ?? 0) >= 4.5)) {
      bond = "patron"
    } else if (devoted) {
      bond = "devoted"
    } else if (readCount >= 1 || ratedCount >= 1 || reviewCount >= 1) {
      bond = "explored"
    } else if (readingCount >= 1 || queuedCount >= 1) {
      bond = "queued"
    }

    out.set(a.id, {
      authorId: a.id,
      totalBooks,
      readCount,
      readingCount,
      queuedCount,
      ratedCount,
      avgRating,
      reviewCount,
      engaged,
      devoted,
      bond,
      bondLabel: BOND_LABELS[bond],
    })
  }
  return out
}

export interface BookEngagementChip {
  kind: "complete" | "review" | "rate" | "finish" | "start"
  label: string
  rewardHint?: string
}

/** Determine the next crisp engagement step for a book card in reading lists. */
export function bookEngagementPrompt(
  book: Pick<BookRecord, "reading_status" | "rating" | "user_note">,
  marginaliaNote?: string,
  unit: "TP" | "ER" = "TP"
): BookEngagementChip {
  const noteLen = Math.max((book.user_note ?? "").trim().length, (marginaliaNote ?? "").trim().length)
  const hasReview = noteLen >= 20
  const hasRating = (book.rating ?? 0) > 0

  if (book.reading_status === "read") {
    if (!hasRating) return { kind: "rate", label: `Rate (+20 ${unit})` }
    if (!hasReview) return { kind: "review", label: `Review (+30 ${unit})` }
    return { kind: "complete", label: unit === "TP" ? "Full Telemetry" : "Illuminated" }
  }
  if (book.reading_status === "reading") {
    return { kind: "finish", label: `Finish (+35 ${unit})` }
  }
  return { kind: "start", label: `Start (+8 ${unit})` }
}
