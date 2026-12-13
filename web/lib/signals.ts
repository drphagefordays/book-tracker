/*
 * Feedback signals as recorded events.
 *
 * Every user action is a pure function
 *
 *   (state, args, todayIso) → { state, entry, undo? }
 *
 * that sets book/author state exactly as the workspace handlers did, and
 * appends one FeedbackEntry (newest first) to taste.feedback_history. None of
 * them touches taste.tag_weights: those are the slider prior, edited only by
 * the sliders (recordTune in lib/taste-history.ts). Taste is rebuilt by the
 * preference model (lib/model/posterior.ts → deriveObservations), which reads
 * the *book state* as the authoritative answer and the log for dates, for
 * telling a calibration answer from a boost/dismiss, and for A/B pairs. So:
 *
 *   action            book/author state                 log action        model likelihood (posterior.ts)
 *   recordBoost       user_signal liked ↔ null          boost / unboost   probit u > 0.2, sd NOISE.signal 1.2
 *   recordDismiss     user_signal dismissed             dismiss           probit u < −0.1, sd NOISE.signal 1.2
 *   recordTriage      liked / seen / dismissed          calibrate-<c>     ordinal probit, sd NOISE.triage 1.0
 *   recordAlreadyRead reading_status read               mark-read         none until rated
 *   recordMatchup     —                                 matchup + pair    Thurstone–Mosteller, sd pairNoiseSd(k)
 *                                                                         = √(0.8² + k·0.53²): 0.8 / 0.96 / 1.10
 *                                                                         for k = 0 / 1 / 2 catalogue-book sides
 *   recordDnf         reading_status dnf, current_page  dnf / un-dnf      probit u < 0, sd 1.2 + 1.2·progress
 *                     (leaving DNF: dnf_date null)                        (progress 0.3 without page data)
 *   recordRating      rating (replaces; clear → null)   rate / unrate     Gaussian on r − r̄, sd NOISE.rating 0.8
 *   recordLog         new or updated catalogue book     catalog           as rating, only when status is read
 *   recordAddAuthor   new author, tags as given (B7)    author-add (to)   none (tier is a feature)
 *   recordMoveAuthor  tier + affinity                   author-move       none (tier is a feature)
 *                                                       (from, to)
 *   recordThemeDecision —                               theme-accept /    none: changes the feature space
 *                                                       reject / rename / (an accepted child theme is a new
 *                                                       merge + theme      feature, prior mean 0: no prediction
 *                                                                          moves until books with it are rated)
 *
 * The sds above are copied from NOISE / pairNoiseSd in lib/model/posterior.ts
 * (preference-model owns them and justifies each there); if they change,
 * change this table, not the other way round.
 *
 * Resets write null, never undefined (A3): a cleared rating or a left DNF
 * date must survive mergeBook against a remote copy that still has the old
 * value, and JSON drops undefined keys, so only null says "cleared". The
 * model reads null as absent (deriveObservations: (b.rating ?? 0) > 0).
 *
 * Because the model keeps one observation per book per signal type and
 * reads the current state, re-rating replaces and toggling never stacks
 * (the old fixed-step nudges were order-dependent and lossy). Undo is the
 * exact previous state object.
 */
import type {
  AuthorTier,
  AuthorsData,
  BookRecord,
  BooksData,
  FeedbackEntry,
  PairSide,
  ReadingStatus,
  TasteData,
  ThemesData,
} from "./types"
import { slugify } from "./scoring"
import { type Model, type ThemeDecisionArgs, type Vec, TAG_SCALE, applyObservation, resolveThemes, themeDecisionEntry } from "./model"

export interface SignalState {
  booksData: BooksData
  authorsData: AuthorsData
  tasteData: TasteData
}

export interface SignalResult {
  /** The state after the action (unchanged when entry is null). */
  state: SignalState
  /** The log entry recorded, or null when the action was a no-op. */
  entry: FeedbackEntry | null
  /** The exact state before the action (same object). Absent for no-ops. */
  undo?: SignalState
}

// ---- helpers -------------------------------------------------------------------

function noop(state: SignalState): SignalResult {
  return { state, entry: null }
}

function findBook(state: SignalState, bookId: string): BookRecord | undefined {
  return state.booksData.books.find((b) => b.id === bookId)
}

function patchBook(
  booksData: BooksData,
  bookId: string,
  patch: (b: BookRecord) => BookRecord
): BooksData {
  return { ...booksData, books: booksData.books.map((b) => (b.id === bookId ? patch(b) : b)) }
}

function logged(taste: TasteData, entry: FeedbackEntry): TasteData {
  return { ...taste, feedback_history: [entry, ...(taste.feedback_history ?? [])] }
}

function done(prev: SignalState, next: Partial<SignalState>, entry: FeedbackEntry): SignalResult {
  return {
    state: {
      booksData: next.booksData ?? prev.booksData,
      authorsData: next.authorsData ?? prev.authorsData,
      tasteData: logged(next.tasteData ?? prev.tasteData, entry),
    },
    entry,
    undo: prev,
  }
}

function stars(r: number): string {
  return `${r.toFixed(1)}★`
}

/** Half-star scale used by the rating UI and LIKE_THRESHOLD (0.5–5). */
export function normalizeRating(r: number): number {
  return Math.max(0.5, Math.min(5, Math.round(r * 2) / 2))
}

/** How far through the book the reader got (0–1), or null when pages are unknown. */
export function dnfProgress(book: Pick<BookRecord, "pages" | "current_page">): number | null {
  if (!book.pages || !book.current_page) return null
  return Math.max(0, Math.min(1, book.current_page / book.pages))
}

// ---- book signals ------------------------------------------------------------------

/** Boost toggle: liked ↔ cleared. */
export function recordBoost(state: SignalState, args: { bookId: string }, todayIso: string): SignalResult {
  const target = findBook(state, args.bookId)
  if (!target) return noop(state)
  const turningOn = target.user_signal !== "liked"
  const booksData = patchBook(state.booksData, target.id, (b) => ({
    ...b,
    user_signal: turningOn ? "liked" : null,
  }))
  return done(state, { booksData }, {
    date: todayIso,
    action: turningOn ? "boost" : "unboost",
    target: target.title,
    book_id: target.id,
    note: turningOn ? `Boosted "${target.title}"` : `Unboosted "${target.title}"`,
  })
}

/**
 * Dismiss. B9: this is one observation (a probit "u < −0.1" in the model);
 * scoring no longer subtracts 30 points on top, the UI just filters the book.
 */
export function recordDismiss(state: SignalState, args: { bookId: string }, todayIso: string): SignalResult {
  const target = findBook(state, args.bookId)
  if (!target) return noop(state)
  const booksData = patchBook(state.booksData, target.id, (b) => ({ ...b, user_signal: "dismissed" }))
  return done(state, { booksData }, {
    date: todayIso,
    action: "dismiss",
    target: target.title,
    book_id: target.id,
    note: `Dismissed "${target.title}"`,
  })
}

export type TriageChoice = "pass" | "radar" | "must"

/**
 * Calibration triage. Every choice is logged (radar too): the log entry
 * dates the answer and tells the model it is an ordinal triage answer, not a
 * boost or dismiss.
 */
export function recordTriage(
  state: SignalState,
  args: { bookId: string; choice: TriageChoice },
  todayIso: string
): SignalResult {
  const target = findBook(state, args.bookId)
  if (!target) return noop(state)
  const signal = args.choice === "must" ? "liked" : args.choice === "pass" ? "dismissed" : "seen"
  const booksData = patchBook(state.booksData, target.id, (b) => ({ ...b, user_signal: signal }))
  return done(state, { booksData }, {
    date: todayIso,
    action: `calibrate-${args.choice}`,
    target: target.title,
    book_id: target.id,
    note: `Calibration (${args.choice}): "${target.title}"`,
  })
}

/** "Already read" from the calibration deck. Not evidence until rated. */
export function recordAlreadyRead(
  state: SignalState,
  args: { bookId: string },
  todayIso: string
): SignalResult {
  const target = findBook(state, args.bookId)
  if (!target) return noop(state)
  const booksData = patchBook(state.booksData, target.id, (b) => ({
    ...b,
    reading_status: "read",
    read_date: b.read_date ?? todayIso,
    user_signal: b.user_signal ?? "seen",
  }))
  return done(state, { booksData }, {
    date: todayIso,
    action: "mark-read",
    target: target.title,
    book_id: target.id,
    note: `Marked "${target.title}" as Read`,
  })
}

/**
 * A/B pick. Each side is a catalogue book (book_id) or an archetype (tags);
 * the model compares their feature vectors (Thurstone–Mosteller). One entry,
 * no "matchup-soften": the loser's tags fall through x_a − x_b.
 */
export function recordMatchup(
  state: SignalState,
  args: { a: PairSide; b: PairSide; winner: "a" | "b" },
  todayIso: string
): SignalResult {
  const side = (s: PairSide): PairSide => ({
    title: s.title,
    ...(s.book_id ? { book_id: s.book_id } : {}),
    ...(s.tags ? { tags: [...s.tags] } : {}),
  })
  const a = side(args.a)
  const b = side(args.b)
  const win = args.winner === "a" ? a : b
  const lose = args.winner === "a" ? b : a
  return done(state, {}, {
    date: todayIso,
    action: "matchup",
    target: win.title,
    note: `Preferred ${win.title} over ${lose.title}`,
    pair: { a, b, winner: args.winner },
  })
}

/**
 * Enter or leave DNF (the reading-status path for DNF). Entering records how
 * far you got: `page` (or the existing current_page) against `pages`. The
 * model's DNF noise grows with progress (quitting at 90% says less about the
 * premise than quitting at 10%); without page data it assumes 30%.
 */
export function recordDnf(
  state: SignalState,
  args: { bookId: string; status: ReadingStatus; page?: number },
  todayIso: string
): SignalResult {
  const target = findBook(state, args.bookId)
  if (!target || target.reading_status === args.status) return noop(state)
  const entering = args.status === "dnf"
  const status = args.status
  let next: BookRecord | undefined
  const booksData = patchBook(state.booksData, target.id, (b) => {
    let current_page = b.current_page
    if (entering && args.page !== undefined && Number.isFinite(args.page) && args.page > 0) {
      current_page = Math.round(args.page)
    }
    if (current_page !== undefined && b.pages) current_page = Math.min(current_page, b.pages)
    next = {
      ...b,
      reading_status: status,
      dnf_date: entering ? todayIso : null,
      started_date: status === "reading" ? b.started_date ?? todayIso : b.started_date,
      read_date: status === "read" ? b.read_date ?? todayIso : b.read_date,
      current_page,
    }
    return next
  })
  const p = next ? dnfProgress(next) : null
  const where =
    p !== null && next ? ` at p. ${next.current_page} of ${next.pages} (${Math.round(p * 100)}%)` : ""
  return done(state, { booksData }, {
    date: todayIso,
    action: entering ? "dnf" : "un-dnf",
    target: target.title,
    book_id: target.id,
    note: entering ? `Did not finish "${target.title}"${where}` : `Un-marked DNF on "${target.title}"`,
  })
}

/**
 * Rate (or re-rate) a book. The rating replaces the previous one: the model
 * keeps one rating observation per book. A same-day re-rate of the same book
 * also replaces the newest log entry instead of stacking a second one.
 * A rating ≤ 0 clears it.
 */
export function recordRating(
  state: SignalState,
  args: { bookId: string; rating: number },
  todayIso: string
): SignalResult {
  const target = findBook(state, args.bookId)
  if (!target) return noop(state)
  const clearing = !(args.rating > 0)
  const rating = clearing ? null : normalizeRating(args.rating)
  if (rating === target.rating || (clearing && !target.rating)) return noop(state)
  const booksData = patchBook(state.booksData, target.id, (b) =>
    clearing
      ? { ...b, rating: null }
      : {
          ...b,
          rating,
          reading_status: b.reading_status ?? "read",
          read_date: b.read_date ?? todayIso,
        }
  )
  const entry: FeedbackEntry = {
    date: todayIso,
    action: clearing ? "unrate" : "rate",
    target: target.title,
    book_id: target.id,
    note: clearing ? `Cleared rating of "${target.title}"` : `Rated "${target.title}" ${stars(rating!)}`,
  }
  const [head, ...rest] = state.tasteData.feedback_history ?? []
  const sameDayRerate =
    head &&
    head.date === todayIso &&
    head.book_id === target.id &&
    (head.action === "rate" || head.action === "unrate")
  const tasteData = sameDayRerate ? { ...state.tasteData, feedback_history: rest } : state.tasteData
  return done(state, { booksData, tasteData }, entry)
}

/** Input of the "log a book" drawer (structurally LogBookInput in components/drawers.tsx). */
export interface LogInput {
  title: string
  author: string
  reading_status: ReadingStatus
  /** Half stars; ≤ 0 (or not finite) means "no rating". Kept only when reading_status is "read". */
  rating: number
  tags: string[]
  user_note: string
}

/**
 * The rating a log entry may record (A1). A rating is the model's strongest
 * signal (Gaussian, sd 0.8★, one per book), so it must be one the reader
 * actually gave to a book they finished: only for reading_status "read",
 * only when > 0, snapped to the half-star scale like recordRating. Anything
 * else is "no rating" (undefined, so the caller leaves the field alone).
 */
export function logRating(input: Pick<LogInput, "reading_status" | "rating">): number | undefined {
  if (input.reading_status !== "read") return undefined
  const r = Number(input.rating)
  return Number.isFinite(r) && r > 0 ? normalizeRating(r) : undefined
}

/**
 * Catalogue a book you read elsewhere, or update one you already logged.
 *
 * A1 (phantom ratings): the drawer used to submit 4.5★ and hard-sf +
 * space-opera for every log, and this stored both, so "want to read" a
 * cozy mystery counted as a 4.5★ hard-sf read. Now:
 *   - a rating is stored only via logRating (status read, > 0, half stars);
 *   - a new book logged without a rating has no rating field; an existing
 *     book keeps whatever rating it had (logging it again as reading or
 *     want-to-read is not a "clear"; clearing goes through recordRating);
 *   - tags are exactly what the reader picked (deduplicated); an empty pick
 *     on a new book stays empty, on an existing book keeps its tags.
 */
export function recordLog(state: SignalState, input: LogInput, todayIso: string): SignalResult {
  const id = `${slugify(input.author)}-${slugify(input.title)}`
  const existing = findBook(state, id)
  const rating = logRating(input)
  const tags = [...new Set(input.tags)]
  const read = input.reading_status === "read"
  const booksData: BooksData = existing
    ? patchBook(state.booksData, id, (b) => ({
        ...b,
        reading_status: input.reading_status,
        ...(rating !== undefined ? { rating } : {}),
        tags: tags.length ? tags : b.tags,
        user_note: input.user_note || b.user_note,
        read_date: read ? todayIso : b.read_date,
      }))
    : {
        ...state.booksData,
        books: [
          {
            id,
            title: input.title,
            author: input.author,
            author_id: slugify(input.author),
            release_date: todayIso,
            status: read ? "Read" : input.reading_status === "reading" ? "Currently Reading" : "Reading List",
            tags,
            synopsis: input.user_note || "Logged in your personal reading list.",
            ...(input.user_note ? { user_note: input.user_note } : {}),
            reading_status: input.reading_status,
            ...(rating !== undefined ? { rating } : {}),
            ...(read ? { read_date: todayIso } : {}),
            is_cataloged: true,
            source_name: "Personal Library",
          },
          ...state.booksData.books,
        ],
      }
  return done(state, { booksData }, {
    date: todayIso,
    action: "catalog",
    target: input.title,
    book_id: id,
    note: rating !== undefined ? `Logged "${input.title}" (${stars(rating)})` : `Logged "${input.title}"`,
  })
}

// ---- authors --------------------------------------------------------------------------

/** Affinity a tier move sets (unchanged from the old handler). Not a model feature. */
export function affinityForTier(tier: AuthorTier): number {
  return tier === "core" ? 5 : tier === "watchlist" ? 4 : 1
}

/**
 * Add an author to the roster. B7: the old handler gave every new author
 * ["space-opera", "hard-sf"], which then leaked into every one of their
 * books' features. Tags are now empty unless given (e.g. by the weekly
 * enrichment or the reader). No-op when the id is already in the roster.
 */
export function recordAddAuthor(
  state: SignalState,
  args: {
    id?: string
    name: string
    tier: AuthorTier
    tags?: string[]
    notable_works?: string[]
    similar_to?: string[]
    aliases?: string[]
  },
  todayIso: string
): SignalResult {
  const name = args.name.trim()
  const id = (args.id?.trim() || slugify(name))
  if (!name || state.authorsData.authors.some((a) => a.id === id)) return noop(state)
  const aliases = [...new Set((args.aliases ?? []).map((s) => s.trim()).filter(Boolean))]
  const authorsData: AuthorsData = {
    ...state.authorsData,
    authors: [
      ...state.authorsData.authors,
      {
        id,
        name,
        tier: args.tier,
        affinity: affinityForTier(args.tier),
        tags: [...new Set(args.tags ?? [])],
        notable_works: [...new Set((args.notable_works ?? []).map((s) => s.trim()).filter(Boolean))],
        similar_to: [...new Set((args.similar_to ?? []).map((s) => s.trim()).filter(Boolean))],
        ...(aliases.length > 0 ? { aliases } : {}),
      },
    ],
  }
  return done(state, { authorsData }, {
    date: todayIso,
    action: "author-add",
    target: name,
    to: args.tier,
    note: `Added ${name} to ${args.tier}`,
  })
}

/**
 * Remove an author from the tracked roster so the list stays flexible over time.
 * Keeps existing reading history/ratings intact; their books fall back to
 * discovered/catalog tier instead of disappearing if already rated or logged.
 */
export function recordRemoveAuthor(
  state: SignalState,
  args: { authorId: string },
  todayIso: string
): SignalResult {
  const target = state.authorsData.authors.find((a) => a.id === args.authorId)
  if (!target) return noop(state)
  const authorsData: AuthorsData = {
    ...state.authorsData,
    authors: state.authorsData.authors.filter((a) => a.id !== target.id),
  }
  return done(state, { authorsData }, {
    date: todayIso,
    action: "author-remove",
    target: target.name,
    from: target.tier,
    note: `Removed ${target.name} from roster`,
  })
}

/**
 * Move an author between tiers. State only: the tier is a model feature
 * (tier:core, tier:watchlist), so the move changes the author's books' x and
 * the model learns from your ratings what each tier is worth. Logged as
 * "author-move" (not the bare tier name, which the old evidence counter
 * treated as a taste observation on the author's tags).
 */
export function recordMoveAuthor(
  state: SignalState,
  args: { authorId: string; tier: AuthorTier },
  todayIso: string
): SignalResult {
  const target = state.authorsData.authors.find((a) => a.id === args.authorId)
  if (!target || target.tier === args.tier) return noop(state)
  const authorsData: AuthorsData = {
    ...state.authorsData,
    authors: state.authorsData.authors.map((a) =>
      a.id === target.id ? { ...a, tier: args.tier, affinity: affinityForTier(args.tier) } : a
    ),
  }
  return done(state, { authorsData }, {
    date: todayIso,
    action: "author-move",
    target: target.name,
    // I3: structured tiers for causal evaluation (asof.ts authorsAsOf reads
    // from/to first). The note keeps its exact "from X to Y" wording: it is
    // the fallback asof.ts parses for entries written before these fields.
    from: target.tier,
    to: args.tier,
    note: `Moved ${target.name} from ${target.tier} to ${args.tier}`,
  })
}

// ---- previews ---------------------------------------------------------------------

/**
 * How a rating would move each subgenre weight, on the 0.2–2.0 slider scale
 * (as tagWeightView), before it is saved: the exact model update
 * (applyObservation, i.e. the r̄ re-centring and the Gaussian rating
 * likelihood of posterior.ts) applied to a copy of the posterior. For an
 * unrated book this is exactly the change saving the rating makes to the
 * posterior means. Tags the book does not load on still move a little
 * through posterior correlations; callers usually show the book's own tags.
 */
export function ratingPull(model: Pick<Model, "post">, x: Vec, rating: number): Record<string, number> {
  const before = model.post
  const post = { ...before, mean: before.mean.slice(), cov: before.cov.map((r) => r.slice()) }
  const vectors = new Map([["__preview__", x]])
  applyObservation(
    post,
    { kind: "rating", date: before.asOf, bookId: "__preview__", value: normalizeRating(rating) },
    vectors,
    () => x
  )
  const out: Record<string, number> = {}
  for (const t of before.space.tags) {
    const i = before.space.index[`tag:${t}`]
    out[t] = Math.round(((post.mean[i] - before.mean[i]) / TAG_SCALE) * 1000) / 1000
  }
  return out
}

// ---- themes (plan F4) -------------------------------------------------------------

export interface ThemeDecisionResult extends SignalResult {
  /** Why nothing was recorded (entry null), e.g. "\"Solarpunk\" is already active". */
  reason: string
}

/**
 * Accept, reject, rename or merge a theme (data/themes.json, plan F).
 * Writes only a log entry (`theme-accept|reject|rename|merge` with a `theme`
 * record); the vocabulary in force is resolveThemes(themesData, taste), so
 * the decision syncs and replays like every other event, and a merge maps
 * the old key to the new one wherever features are built (theme_probs of
 * the merged key count for the target). Same entries as the email reply
 * `theme …` (feeds.py), pinned by the golden fixture.
 *
 * `themesData` is the build's data/themes.json (RadarData.themesData). No-ops
 * (unknown theme, already in that state, a slider-backed theme rejected or
 * merged) return entry null and a reason for the toast.
 */
export function recordThemeDecision(
  state: SignalState,
  args: ThemeDecisionArgs,
  todayIso: string,
  themesData?: ThemesData | null
): ThemeDecisionResult {
  const taste = state.tasteData
  const themes = resolveThemes(themesData, taste, state.booksData.books, state.authorsData.authors)
  const { entry, reason } = themeDecisionEntry(themes, taste, args, todayIso)
  if (!entry) return { ...noop(state), reason }
  return { ...done(state, {}, entry), reason: "" }
}
