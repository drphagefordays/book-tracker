/*
 * Follow authors and series, and turn what the scanner records into alerts:
 * new announcements, release dates that slip or move up, and the next
 * preorder dates for everything followed.
 *
 * Follows are personal, so they live in localStorage per profile rather than
 * in the shared data files. Date changes come from two places: the scanner's
 * `release_history` on each book (authoritative, written by
 * scripts/build_feeds.py), and the date this browser saw when you followed,
 * which catches a change even between scanner runs.
 */
import type { Author, BookRecord } from "./types"
import { isBacklist } from "./backlist"
import { slugify } from "./scoring"
import { seriesKey, seriesOf } from "./series"

export interface FollowState {
  /** author id → ISO date followed */
  authors: Record<string, string>
  /** series key (see seriesKey) → { name, followed } */
  series: Record<string, { name: string; followed: string }>
  /** Book ids already known when the follow began (not "new"). */
  known: string[]
  /** book id → release date this browser last acknowledged */
  dates: Record<string, string>
  /** Alert keys already read. */
  seen: string[]
}

export const EMPTY_FOLLOWS: FollowState = {
  authors: {},
  series: {},
  known: [],
  dates: {},
  seen: [],
}

export function followsStorageKey(profileId: string): string {
  return `perihelion_follows_${profileId}_v1`
}

export function loadFollows(profileId: string): FollowState {
  try {
    const raw = JSON.parse(localStorage.getItem(followsStorageKey(profileId)) || "null")
    if (raw && typeof raw === "object" && !Array.isArray(raw)) return normalizeFollows(raw)
  } catch {
    // Fall through
  }
  return EMPTY_FOLLOWS
}

const isRecord = (x: unknown): x is Record<string, unknown> =>
  Boolean(x) && typeof x === "object" && !Array.isArray(x)

/**
 * Coerce stored JSON to a FollowState: a field of the wrong shape falls back
 * to empty, and wrongly typed entries are dropped, so a corrupted save loses
 * only what is broken instead of throwing later (e.g. `new Set(seen)`).
 */
export function normalizeFollows(raw: unknown): FollowState {
  const r = isRecord(raw) ? raw : {}
  const strings = (x: unknown) => (Array.isArray(x) ? x.filter((v): v is string => typeof v === "string") : [])
  const stringMap = (x: unknown) =>
    isRecord(x)
      ? Object.fromEntries(Object.entries(x).filter((e): e is [string, string] => typeof e[1] === "string"))
      : {}
  const series: FollowState["series"] = {}
  if (isRecord(r.series)) {
    for (const [k, v] of Object.entries(r.series)) {
      if (isRecord(v) && typeof v.name === "string" && typeof v.followed === "string") {
        series[k] = { name: v.name, followed: v.followed }
      }
    }
  }
  return {
    authors: stringMap(r.authors),
    series,
    known: strings(r.known),
    dates: stringMap(r.dates),
    seen: strings(r.seen),
  }
}

export function saveFollows(profileId: string, state: FollowState): void {
  try {
    localStorage.setItem(followsStorageKey(profileId), JSON.stringify(state))
  } catch {
    // Ignore quota errors
  }
}

// Series detection and reading order live in ./series; re-exported so callers keep importing from here.
export { seriesKey, seriesOf, seriesIndex, detectSeries } from "./series"
export type { SeriesInfo, SeriesGroup } from "./series"

export function authorIdOf(book: BookRecord): string {
  return book.author_id || slugify(book.author)
}

/* ---------- author matching ---------- */

/** A name, or an author record with optional id and aliases. */
export type AuthorLike = string | { id?: string; name: string; aliases?: string[] }

const NAME_SUFFIXES = new Set(["jr", "sr", "ii", "iii", "iv"])

/**
 * Name → comparable tokens: accents folded (Künsken = Kunsken), case and dots
 * dropped, initials split ("E.J." → e j), "Surname, Given" reordered, and
 * generational suffixes removed.
 */
export function nameTokens(name: string): string[] {
  let n = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
  const comma = n.match(/^([^,]+),\s*(.+)$/)
  if (comma && !/^(jr|sr|ii|iii|iv)\.?$/i.test(comma[2].trim())) n = `${comma[2]} ${comma[1]}`
  return n
    .toLowerCase()
    .replace(/\./g, " ")
    .replace(/[^a-z0-9'\-\s]/g, " ")
    .split(/\s+/)
    .filter((t) => t && !NAME_SUFFIXES.has(t))
}

function namesOf(x: AuthorLike): string[] {
  return typeof x === "string" ? [x] : [x.name, ...(x.aliases ?? [])]
}

/**
 * Initials-compatible: same number of tokens, same full surname (last
 * token, 2+ letters), and each given-name pair equal or an initial of the
 * other ("a" ~ "adrian"), with at least one full given name on some side.
 * Dropped middle names ("Peter Hamilton" vs "Peter F. Hamilton") do not
 * match: that is where most false merges between relatives would come from.
 */
function initialsCompatible(a: string[], b: string[]): boolean {
  if (a.length !== b.length || a.length < 2) return false
  const last = a.length - 1
  if (a[last] !== b[last] || a[last].length < 2) return false
  let full = false
  for (let i = 0; i < last; i++) {
    const x = a[i]
    const y = b[i]
    if (x.length > 1 || y.length > 1) full = true
    if (x === y) continue
    if (x.length === 1 && y.startsWith(x)) continue
    if (y.length === 1 && x.startsWith(y)) continue
    return false
  }
  return full
}

const sameTokens = (a: string[], b: string[]) => a.length > 0 && a.join(" ") === b.join(" ")

function identityOf(x: AuthorLike): { id?: string; names: string[][] } {
  return {
    id: typeof x === "string" ? undefined : x.id,
    names: namesOf(x).map(nameTokens),
  }
}

/**
 * Do two names or author records denote the same person? Pure and
 * conservative: equal ids, an equal (normalised) name or alias, or an
 * initials match ("A. Tchaikovsky" ≈ "Adrian Tchaikovsky"). An initials
 * match is refused when `roster` holds a third, different author the
 * initials would also fit ("A. Tchaikovsky" with both Adrian and Anton on
 * the roster), because a wrong merge hides a whole author while a missed one
 * only splits alerts (record linkage weighs the two errors the same way:
 * Fellegi & Sunter 1969, JASA, "A theory for record linkage").
 */
export function sameAuthor(a: AuthorLike, b: AuthorLike, roster: AuthorLike[] = []): boolean {
  const A = identityOf(a)
  const B = identityOf(b)
  if (A.id && B.id && A.id === B.id) return true
  for (const x of A.names) for (const y of B.names) if (sameTokens(x, y)) return true

  const pairs: [string[], string[]][] = []
  for (const x of A.names) for (const y of B.names) if (initialsCompatible(x, y)) pairs.push([x, y])
  if (!pairs.length) return false

  // Ambiguity check: another author on the roster that either side's form also fits.
  const isAorB = (r: ReturnType<typeof identityOf>) =>
    [A, B].some(
      (s) => (r.id && s.id && r.id === s.id) || r.names.some((rn) => s.names.some((sn) => sameTokens(rn, sn))),
    )
  for (const entry of roster) {
    const r = identityOf(entry)
    if (isAorB(r)) continue
    for (const [x, y] of pairs) {
      if (r.names.some((rn) => initialsCompatible(rn, x) || initialsCompatible(rn, y))) return false
    }
  }
  return true
}

/** Book → canonical author id (used for follows and slip statistics). */
export type AuthorResolver = (book: BookRecord) => string

/**
 * Resolve books to author ids through `authors` (with aliases) and the
 * author_id that other books carry. A book's own author_id always wins, so
 * ids already stored in follows stay valid; a book without one takes the id
 * of the single roster author it matches (exact name, alias, initials), else
 * falls back to slug(author) as before.
 */
export function makeAuthorResolver(books: BookRecord[], authors: Author[] = []): AuthorResolver {
  const byId = new Map<string, { id: string; name: string; aliases: string[] }>()
  const add = (id: string, name: string, aliases: string[] = []) => {
    const cur = byId.get(id)
    if (!cur) byId.set(id, { id, name, aliases: [...aliases] })
    else for (const n of [name, ...aliases]) if (n !== cur.name && !cur.aliases.includes(n)) cur.aliases.push(n)
  }
  for (const a of authors) add(a.id, a.name, a.aliases ?? [])
  for (const b of books) if (b.author_id && b.author) add(b.author_id, b.author)
  const canonical = [...byId.values()]
  // Id-less names join the roster only for the ambiguity check.
  const roster: AuthorLike[] = [...canonical, ...books.filter((b) => !b.author_id && b.author).map((b) => b.author)]
  const cache = new Map<string, string>()
  return (book) => {
    if (book.author_id) return book.author_id
    const name = book.author ?? ""
    const hit = cache.get(name)
    if (hit) return hit
    const ids = new Set(canonical.filter((c) => sameAuthor(name, c, roster)).map((c) => c.id))
    const id = ids.size === 1 ? [...ids][0] : slugify(name)
    cache.set(name, id)
    return id
  }
}

/**
 * Pass `books` (the catalogue the book belongs to) so a series known only
 * from "sequel to <title>" resolves; without it only explicit fields and
 * self-contained cues count (BACKEND_PLAN H3).
 */
export function isFollowed(
  book: BookRecord,
  f: FollowState,
  resolve: AuthorResolver = authorIdOf,
  books?: BookRecord[],
): boolean {
  if (f.authors[resolve(book)]) return true
  const s = seriesOf(book, books)
  return Boolean(s && f.series[seriesKey(s.name)])
}

export type FollowAlertKind = "announced" | "slipped" | "moved-up" | "dated"

export interface FollowAlert {
  key: string
  kind: FollowAlertKind
  book: BookRecord
  /** Why it's followed: the author name or the series name. */
  via: string
  from?: string
  to?: string
  /** Positive = later. */
  shiftDays?: number
  /** ISO date the change happened or was recorded. */
  date?: string
}

function daysBetween(a?: string, b?: string): number | undefined {
  if (!a || !b || a.length < 10 || b.length < 10) return undefined
  const da = Date.parse(`${a.slice(0, 10)}T00:00:00Z`)
  const db = Date.parse(`${b.slice(0, 10)}T00:00:00Z`)
  if (Number.isNaN(da) || Number.isNaN(db)) return undefined
  return Math.round((db - da) / 86_400_000)
}

/** null when both sides name the same day (no change worth an alert). */
function dateAlertKind(from: string, to: string): FollowAlertKind | null {
  const shift = daysBetween(from, to)
  if (shift === undefined) return "dated" // e.g. "2027" → "2027-05-04"
  if (shift === 0) return null
  return shift > 0 ? "slipped" : "moved-up"
}

function followedSince(
  book: BookRecord,
  f: FollowState,
  resolve: AuthorResolver,
  books: BookRecord[],
): { via: string; since: string } | null {
  const aid = resolve(book)
  const s = seriesOf(book, books)
  const viaSeries = s ? f.series[seriesKey(s.name)] : undefined
  const viaAuthor = f.authors[aid]
  if (!viaAuthor && !viaSeries) return null
  // The earliest follow wins: that's when we started watching.
  if (viaAuthor && (!viaSeries || viaAuthor <= viaSeries.followed)) {
    return { via: book.author, since: viaAuthor }
  }
  return { via: viaSeries!.name, since: viaSeries!.followed }
}

/**
 * Every alert for followed books, newest first. With `authors`, books are
 * matched to followed authors through aliases and initials too; alert keys
 * (`announced:<id>`, `date:<id>:<from>><to>`) do not depend on the match.
 */
export function collectFollowAlerts(books: BookRecord[], f: FollowState, authors?: Author[]): FollowAlert[] {
  const resolve = makeAuthorResolver(books, authors)
  const known = new Set(f.known)
  const out: FollowAlert[] = []
  for (const b of books) {
    const fol = followedSince(b, f, resolve, books)
    if (!fol) continue

    // Books already on your shelf are not news.
    if (b.is_cataloged || b.reading_status === "read") continue
    // Backlist books (plan B7) were published last year: not an announcement.
    if (isBacklist(b)) continue

    if (!known.has(b.id)) {
      // New to you: one alert, carrying its current date.
      out.push({
        key: `announced:${b.id}`,
        kind: "announced",
        book: b,
        via: fol.via,
        to: b.release_date,
        date: b.last_reported,
      })
      continue
    }

    // One net alert per book: what this browser last acknowledged → the
    // current date. Comparing each history step as well gave A>B, B>C and
    // A>C for A→B→C (BACKEND_PLAN H2). The history only supplies the "from"
    // when nothing was acknowledged (a follow made before `dates` existed),
    // and the date the change was recorded.
    const to = b.release_date
    if (!to) continue
    const hist = (b.release_history ?? []).filter((h) => h.changed_on >= fol.since)
    const from = f.dates[b.id] ?? hist[0]?.date
    if (!from || from === to) continue // unchanged, or moved and moved back
    const kind = dateAlertKind(from, to)
    if (!kind) continue // same day, e.g. a time suffix added: not news
    out.push({
      key: `date:${b.id}:${from}>${to}`,
      kind,
      book: b,
      via: fol.via,
      from,
      to,
      shiftDays: daysBetween(from, to),
      date: hist.length ? hist[hist.length - 1].changed_on : b.last_reported,
    })
  }
  return out.sort((a, b) => (b.date ?? "").localeCompare(a.date ?? "") || a.key.localeCompare(b.key))
}

/** Following something marks its current books as known and their dates as seen. */
export function snapshotFor(
  books: BookRecord[],
  f: FollowState,
  authors?: Author[],
): Pick<FollowState, "known" | "dates"> {
  const resolve = makeAuthorResolver(books, authors)
  const known = new Set(f.known)
  const dates = { ...f.dates }
  for (const b of books) {
    if (!isFollowed(b, f, resolve, books)) continue
    known.add(b.id)
    if (!dates[b.id] && b.release_date) dates[b.id] = b.release_date
  }
  return { known: [...known], dates }
}

export function toggleAuthor(
  f: FollowState,
  authorId: string,
  books: BookRecord[],
  today: string,
  roster?: Author[],
): FollowState {
  const authors = { ...f.authors }
  if (authors[authorId]) delete authors[authorId]
  else authors[authorId] = today
  const next = { ...f, authors }
  return { ...next, ...snapshotFor(books, next, roster) }
}

/** Idempotently follow an author (never unfollows if already followed). */
export function followAuthor(
  f: FollowState,
  authorId: string,
  books: BookRecord[],
  today: string,
  roster?: Author[],
): FollowState {
  if (!authorId) return f
  const authors = f.authors[authorId] ? f.authors : { ...f.authors, [authorId]: today }
  const next = { ...f, authors }
  return { ...next, ...snapshotFor(books, next, roster) }
}

/** Idempotently follow multiple authors at once and snapshot their current books. */
export function followAuthors(
  f: FollowState,
  authorIds: readonly string[],
  books: BookRecord[],
  today: string,
  roster?: Author[],
): FollowState {
  const authors = { ...f.authors }
  for (const id of authorIds) {
    if (id && !authors[id]) authors[id] = today
  }
  const next = { ...f, authors }
  return { ...next, ...snapshotFor(books, next, roster) }
}

/** Idempotently unfollow an author (used when muting or removing an author). */
export function unfollowAuthor(f: FollowState, authorId: string): FollowState {
  if (!f.authors[authorId]) return f
  const authors = { ...f.authors }
  delete authors[authorId]
  return { ...f, authors }
}

export function toggleSeries(
  f: FollowState,
  name: string,
  books: BookRecord[],
  today: string,
  roster?: Author[],
): FollowState {
  const series = { ...f.series }
  const k = seriesKey(name)
  if (series[k]) delete series[k]
  else series[k] = { name, followed: today }
  const next = { ...f, series }
  return { ...next, ...snapshotFor(books, next, roster) }
}

/** Mark alerts read; date alerts also move the acknowledged date forward. */
export function markAlertsSeen(f: FollowState, alerts: FollowAlert[]): FollowState {
  const seen = new Set(f.seen)
  const known = new Set(f.known)
  const dates = { ...f.dates }
  for (const a of alerts) {
    seen.add(a.key)
    known.add(a.book.id)
    if (a.book.release_date) dates[a.book.id] = a.book.release_date
  }
  return { ...f, seen: [...seen], known: [...known], dates }
}

/* ---------- release-date reliability ---------- */

/*
 * Will a book's current release date hold? Each announced exact date whose
 * fate we know is a Bernoulli trial: it either held (the book came out on
 * it) or failed (it moved, later or earlier). An author's failure rate θ_a
 * gets a Beta prior fitted to all authors at once (empirical Bayes: Efron &
 * Morris 1975, JASA, "Data analysis using Stein's estimator and its
 * generalizations"; the Beta-binomial case as in Casella 1985, Am. Stat.,
 * "An introduction to empirical Bayes data analysis"), so an author with
 * two dates is pulled toward the pool and one with twenty is not.
 *
 * Data is thin: the radar has a few dozen books and a handful of recorded
 * changes, and most current dates are still in the future (censored, not
 * counted). Until a few dozen dates resolve, the answer is close to the
 * pooled rate and the per-author part barely matters; the API is here so it
 * sharpens as history accumulates.
 */

/** Pseudo-dates behind the pooled prior when overdispersion can't be estimated (fewer than 3 authors with data). Five means an author's own record outweighs the pool after five resolved dates. */
export const SLIP_PRIOR_STRENGTH_DEFAULT = 5
/** Bounds on the fitted prior strength κ: at least one pseudo-date (no author is judged on one date alone), at most 50 (beyond that the pool swamps any realistic per-author record). */
export const SLIP_PRIOR_STRENGTH_MIN = 1
export const SLIP_PRIOR_STRENGTH_MAX = 50
/** Pseudo-slips behind the pooled mean delay: slip sizes range from days to years, so one slip shouldn't define an author. */
export const SLIP_DAYS_PRIOR_N = 3

type Precision = "day" | "month" | "year" | "none"

function precisionOf(date: string | undefined): Precision {
  if (!date) return "none"
  if (/^\d{4}-\d{2}-\d{2}/.test(date)) return "day"
  if (/^\d{4}-\d{2}$/.test(date)) return "month"
  if (/^\d{4}$/.test(date)) return "year"
  return "none"
}

/** Inclusive end of a partial date's period, for "has it passed". */
function periodEnd(date: string): string {
  const p = precisionOf(date)
  if (p === "day") return date.slice(0, 10)
  if (p === "month") return `${date}-31`
  if (p === "year") return `${date}-12-31`
  return "9999-12-31"
}

export interface DateTrials {
  /** Resolved exact dates (held + failed). */
  n: number
  /** Of those, how many failed (moved). */
  failed: number
  /** Day shifts of dates that slipped later. */
  slips: number[]
}

/**
 * Trials from one book. A superseded date fails unless the change only
 * refined it: a partial date narrowed inside its own period ("2027" →
 * "2027-06-15"), or a first-of-month placeholder fixed within the month
 * ("2027-02-01" → "2027-02-09", the scanner's typical placeholder). The
 * current date counts as held once `asOf` is past it.
 */
export function dateTrials(book: BookRecord, asOf?: string): DateTrials {
  const seq = [...(book.release_history ?? []).map((h) => h.date), book.release_date].filter(Boolean)
  const out: DateTrials = { n: 0, failed: 0, slips: [] }
  for (let i = 0; i + 1 < seq.length; i++) {
    const from = seq[i]
    const to = seq[i + 1]
    if (from === to) continue
    const pf = precisionOf(from)
    if (pf === "none") continue
    if (pf !== "day" && to.startsWith(from)) continue // refinement of a partial date
    if (pf === "day" && from.slice(8, 10) === "01" && to.slice(0, 7) === from.slice(0, 7)) continue // placeholder
    out.n++
    out.failed++
    const shift = daysBetween(from, to)
    if (shift !== undefined && shift > 0) out.slips.push(shift)
  }
  const cur = book.release_date
  if (asOf && cur && precisionOf(cur) !== "none" && periodEnd(cur) <= asOf) out.n++
  return out
}

/** The data's own "today": the latest scan date it records. Keeps results independent of the clock. */
export function dataAsOf(books: BookRecord[]): string | undefined {
  let max: string | undefined
  for (const b of books) {
    for (const d of [b.last_reported, ...(b.release_history ?? []).map((h) => h.changed_on)]) {
      if (d && /^\d{4}-\d{2}-\d{2}/.test(d) && (!max || d.slice(0, 10) > max)) max = d.slice(0, 10)
    }
  }
  return max
}

export interface SlipPrior {
  /** Pooled failure rate μ (with a uniform Beta(1,1) hyperprior on the pool). */
  mean: number
  /** κ = α + β, in pseudo-dates. */
  strength: number
  /** "moments" when fitted from overdispersion, "default" when too few authors. */
  fit: "moments" | "default"
  /** Pooled mean delay of slipped dates, in days. */
  meanSlipDays?: number
}

/**
 * Fit the Beta prior over author failure rates by the method of moments for
 * unequal group sizes (Kleinman 1973, JASA, "Proportions with extraneous
 * variance: single and independent samples"): with S = Σ nᵢ(pᵢ − p̂)²,
 * E[S] ≈ p̂(1−p̂)[(m−1) + ρ(N − Σnᵢ²/N)] where ρ = 1/(κ+1) is the
 * intra-author correlation. No overdispersion (ρ ≤ 0) → κ at its maximum.
 */
export function fitSlipPrior(stats: DateTrials[]): SlipPrior {
  const withData = stats.filter((s) => s.n > 0)
  const N = withData.reduce((a, s) => a + s.n, 0)
  const K = withData.reduce((a, s) => a + s.failed, 0)
  const mean = (K + 1) / (N + 2)
  const allSlips = stats.flatMap((s) => s.slips)
  const meanSlipDays = allSlips.length ? allSlips.reduce((a, x) => a + x, 0) / allSlips.length : undefined
  const m = withData.length
  const p = N ? K / N : 0
  const denom = N ? N - withData.reduce((a, s) => a + s.n * s.n, 0) / N : 0
  if (m < 3 || p <= 0 || p >= 1 || denom <= 0) {
    return {
      mean,
      strength: SLIP_PRIOR_STRENGTH_DEFAULT,
      fit: "default",
      meanSlipDays,
    }
  }
  const S = withData.reduce((a, s) => a + s.n * (s.failed / s.n - p) ** 2, 0)
  const rho = (S / (p * (1 - p)) - (m - 1)) / denom
  const strength =
    rho <= 0
      ? SLIP_PRIOR_STRENGTH_MAX
      : Math.min(SLIP_PRIOR_STRENGTH_MAX, Math.max(SLIP_PRIOR_STRENGTH_MIN, 1 / rho - 1))
  return { mean, strength, fit: "moments", meanSlipDays }
}

export interface DateReliability {
  authorId: string
  /** P(the current date holds) = 1 − posterior mean failure rate. 1 once the date has passed. */
  pHold: number
  /** Posterior Beta(α, β) of the author's failure rate. */
  alpha: number
  beta: number
  /** The author's resolved dates and failures. */
  n: number
  failed: number
  /** Expected delay if the date slips, shrunk toward the pooled mean (undefined with no slips anywhere). */
  meanSlipDays?: number
  precision: Precision
  /** The current date is already past `asOf`. */
  resolved: boolean
  prior: SlipPrior
}

export interface ReliabilityOptions {
  /** Date to judge "already out" against; defaults to dataAsOf(books), never the clock. */
  asOf?: string
  authors?: Author[]
}

/** How likely `book`'s current release date is to hold, from its author's record and everyone's. */
export function dateReliability(book: BookRecord, books: BookRecord[], opts: ReliabilityOptions = {}): DateReliability {
  const asOf = opts.asOf ?? dataAsOf(books)
  const resolve = makeAuthorResolver(books, opts.authors)
  const byAuthor = new Map<string, DateTrials>()
  const pool = books.some((b) => b.id === book.id) ? books : [...books, book]
  for (const b of pool) {
    const t = dateTrials(b, asOf)
    const id = resolve(b)
    const cur = byAuthor.get(id) ?? { n: 0, failed: 0, slips: [] }
    byAuthor.set(id, {
      n: cur.n + t.n,
      failed: cur.failed + t.failed,
      slips: [...cur.slips, ...t.slips],
    })
  }
  const prior = fitSlipPrior([...byAuthor.values()])
  const authorId = resolve(book)
  const own = byAuthor.get(authorId) ?? { n: 0, failed: 0, slips: [] }
  const alpha = prior.strength * prior.mean + own.failed
  const beta = prior.strength * (1 - prior.mean) + (own.n - own.failed)
  const resolved = Boolean(
    asOf && book.release_date && precisionOf(book.release_date) !== "none" && periodEnd(book.release_date) <= asOf,
  )
  const meanSlipDays =
    prior.meanSlipDays === undefined
      ? undefined
      : (own.slips.reduce((a, x) => a + x, 0) + SLIP_DAYS_PRIOR_N * prior.meanSlipDays) /
        (own.slips.length + SLIP_DAYS_PRIOR_N)
  return {
    authorId,
    pHold: resolved ? 1 : beta / (alpha + beta),
    alpha,
    beta,
    n: own.n,
    failed: own.failed,
    meanSlipDays,
    precision: precisionOf(book.release_date),
    resolved,
    prior,
  }
}
