/**
 * Field-level merge of a reader's local snapshot (localStorage, or the copy
 * being synced) with freshly loaded remote data (the build's data/*.json, or
 * the file just read from GitHub). Fixes B2: a stale local copy of a book no
 * longer hides the scanner's updates to it.
 *
 * Every field has exactly one owner:
 *  - catalog fields are written by the weekly scan → the remote copy wins;
 *  - user fields are written by the reader in the browser → the local copy wins.
 * This is a state-based merge with a fixed per-field owner, so it is
 * deterministic, idempotent (merge(merge(l, r), r) = merge(l, r)) and needs
 * no clocks, in the spirit of CRDT last-writer-wins registers where the
 * "writer" is fixed per field (Shapiro et al. 2011, "Conflict-free
 * Replicated Data Types", SSS). The feedback log is a grow-only multiset.
 */
import type {
  Author,
  AuthorsData,
  BookRecord,
  BooksData,
  FeedbackEntry,
  TasteData,
} from "./types"
import { slugify } from "./scoring"

export type FieldOwner = "catalog" | "user"

/**
 * Owner of every BookRecord field. Typed as Record<keyof BookRecord, …> so
 * adding a field to BookRecord without classifying it is a type error.
 * Fields not in the type are treated as catalog.
 */
export const BOOK_FIELD_OWNER: Record<keyof BookRecord, FieldOwner> = {
  id: "catalog", // special-cased: the local id is kept, see mergeBook
  author: "catalog",
  author_id: "catalog",
  title: "catalog",
  release_date: "catalog",
  status: "catalog",
  tags: "catalog",
  awards: "catalog",
  honors: "catalog",
  imprint: "catalog",
  source_name: "catalog",
  synopsis: "catalog",
  url: "catalog",
  cover_url: "catalog",
  last_reported: "catalog",
  tier: "catalog",
  origin: "catalog",
  series: "catalog",
  series_number: "catalog",
  release_history: "catalog",
  isbn13: "catalog",
  isbn: "catalog", // legacy field the scanner writes; matched like isbn13
  ol_work: "catalog",
  wikidata: "catalog",
  tag_probs: "catalog",
  theme_probs: "catalog",
  embedding: "catalog",
  llm_profile: "catalog", // weekly enrichment
  user_signal: "user",
  reading_status: "user",
  rating: "user",
  read_date: "user",
  started_date: "user",
  pages: "user", // the scan may supply it, the reader may correct it
  dnf_date: "user",
  current_page: "user",
  queue_rank: "user",
  user_note: "user",
  is_cataloged: "user",
}

export const USER_BOOK_FIELDS = (Object.keys(BOOK_FIELD_OWNER) as (keyof BookRecord)[]).filter(
  (k) => BOOK_FIELD_OWNER[k] === "user"
)

/** Author fields the reader owns; everything else comes from the catalog. */
export const USER_AUTHOR_FIELDS = ["tier", "affinity", "aliases"] as const

// ---------------------------------------------------------------- ids

/** ISBN-10 or ISBN-13 (any punctuation) → ISBN-13 digits, or undefined. */
export function normalizeIsbn13(raw: unknown): string | undefined {
  if (typeof raw !== "string" && typeof raw !== "number") return undefined
  const s = String(raw).toUpperCase().replace(/[^0-9X]/g, "")
  if (/^\d{13}$/.test(s)) return s
  if (/^\d{9}[\dX]$/.test(s)) {
    // ISBN-10 → 978-prefixed ISBN-13 with a recomputed EAN-13 check digit
    // (ISO 2108: weights 1,3,1,3…, check = (10 − sum mod 10) mod 10).
    const body = "978" + s.slice(0, 9)
    let sum = 0
    for (let i = 0; i < 12; i++) sum += Number(body[i]) * (i % 2 === 0 ? 1 : 3)
    return body + String((10 - (sum % 10)) % 10)
  }
  return undefined
}

/** The fallback id: `slug(author)-slug(title)`, as the app and scanner build it. */
export function slugBookId(author: string, title: string): string {
  return `${slugify(author ?? "")}-${slugify(title ?? "")}`
}

/**
 * Keys that identify a book, strongest first: isbn13 → ol_work → wikidata →
 * slug(author)-slug(title) → id. Two records are the same book when they
 * share the strongest key both carry (see BookMatcher).
 */
export function bookMatchKeys(b: BookRecord): string[] {
  const keys: string[] = []
  const isbn = normalizeIsbn13(b.isbn13 ?? (b as { isbn?: unknown }).isbn)
  if (isbn) keys.push(`isbn:${isbn}`)
  if (b.ol_work) keys.push(`ol:${b.ol_work.trim().toUpperCase()}`)
  if (b.wikidata) keys.push(`wd:${b.wikidata.trim().toUpperCase()}`)
  if (b.author && b.title) keys.push(`slug:${slugBookId(b.author, b.title)}`)
  if (b.id) keys.push(`id:${b.id}`)
  return keys
}

/** True when two records name the same book by the cascade above. */
export function sameBook(a: BookRecord, b: BookRecord): boolean {
  const kb = new Set(bookMatchKeys(b))
  return bookMatchKeys(a).some((k) => kb.has(k))
}

/**
 * One-to-one matcher over a list of books. `take(b)` returns the index of
 * the first unclaimed book matching b by the strongest key, then claims it,
 * so two incoming records never land on the same target.
 */
export class BookMatcher {
  private readonly byKey = new Map<string, number[]>()
  private readonly claimed = new Set<number>()

  constructor(books: BookRecord[]) {
    books.forEach((b, i) => {
      for (const k of bookMatchKeys(b)) {
        const list = this.byKey.get(k)
        if (list) list.push(i)
        else this.byKey.set(k, [i])
      }
    })
  }

  take(b: BookRecord): number | undefined {
    for (const k of bookMatchKeys(b)) {
      const hit = this.byKey.get(k)?.find((i) => !this.claimed.has(i))
      if (hit !== undefined) {
        this.claimed.add(hit)
        return hit
      }
    }
    return undefined
  }

  isClaimed(i: number): boolean {
    return this.claimed.has(i)
  }
}

/** Fill fields the first record lacks from a duplicate; the first one wins. */
function fillMissing<T extends object>(primary: T, extra: T): T {
  const out = { ...primary } as Record<string, unknown>
  for (const [k, v] of Object.entries(extra)) if (out[k] === undefined && v !== undefined) out[k] = v
  return out as T
}

/** Collapse duplicates within one list (first occurrence wins, gaps filled from later ones). */
export function dedupeBooks(books: BookRecord[]): BookRecord[] {
  const out: BookRecord[] = []
  for (const b of books) {
    const i = out.findIndex((o) => sameBook(o, b))
    if (i === -1) out.push(b)
    else out[i] = fillMissing(out[i], b)
  }
  return out
}

// ---------------------------------------------------------------- books

const hasUserState = (b: BookRecord): boolean =>
  USER_BOOK_FIELDS.some((k) => k !== "pages" && k !== "is_cataloged" && b[k] !== undefined && b[k] !== null)

/**
 * One book present on both sides.
 * - Catalog fields: the remote record's, field for field, including absence
 *   (the scan may delete a bad cover). For a book the reader logged by hand
 *   (`is_cataloged`), local catalog values fill the gaps the remote leaves.
 * - User fields: the local value when defined, else the remote one (so a
 *   rating synced from another device is not dropped).
 * - id: the local id, because feedback_history and follows refer to it.
 */
export function mergeBook(local: BookRecord, remote: BookRecord): BookRecord {
  const out: Record<string, unknown> = {}
  const loc = local as unknown as Record<string, unknown>
  const rem = remote as unknown as Record<string, unknown>
  const keys = new Set([...Object.keys(loc), ...Object.keys(rem)])
  for (const k of keys) {
    const owner = BOOK_FIELD_OWNER[k as keyof BookRecord] ?? "catalog"
    let v: unknown
    if (k === "id") v = loc.id ?? rem.id
    else if (owner === "user") v = loc[k] !== undefined ? loc[k] : rem[k]
    else v = rem[k] !== undefined ? rem[k] : local.is_cataloged ? loc[k] : undefined
    if (v !== undefined) out[k] = v
  }
  return out as unknown as BookRecord
}

export interface MergeOptions {
  /**
   * Add remote records the local side lacks. True for the reader's default
   * profile; false for a soft profile (a blank profile must stay blank, but
   * the books it does have still get catalog updates).
   */
  addNew?: boolean
}

/**
 * Remote books in remote order (merged with their local copy when matched),
 * then local-only books that are kept: ones the reader logged
 * (`is_cataloged`) or carries state on (rating, signal, status…). A
 * local-only scanner book with no user state was pruned upstream and is
 * dropped. Output ids are unique.
 */
export function mergeBookList(local: BookRecord[], remote: BookRecord[], opts: MergeOptions = {}): BookRecord[] {
  const addNew = opts.addNew ?? true
  const loc = dedupeBooks(local)
  const matcher = new BookMatcher(loc)
  const rem = dedupeBooks(remote)
  // A matched book keeps its local id unless another remote book owns that id.
  const remoteIds = new Set(rem.map((r) => r.id))
  const out: BookRecord[] = []
  for (const r of rem) {
    const i = matcher.take(r)
    if (i !== undefined) {
      const m = mergeBook(loc[i], r)
      if (m.id !== r.id && remoteIds.has(m.id)) m.id = r.id
      out.push(m)
    } else if (addNew) out.push(r)
  }
  const used = new Set(out.map((b) => b.id))
  loc.forEach((b, i) => {
    if (matcher.isClaimed(i) || !(b.is_cataloged || hasUserState(b))) return
    out.push(used.has(b.id) ? { ...b, id: `${b.id}-local` } : b)
  })
  return out
}

const laterIso = (a?: string, b?: string): string => ((a ?? "") > (b ?? "") ? a ?? "" : b ?? "")

export function mergeBooksData(local: BooksData, remote: BooksData, opts: MergeOptions = {}): BooksData {
  return {
    ...remote,
    schema_version: remote.schema_version,
    updated_at: laterIso(local.updated_at, remote.updated_at),
    books: mergeBookList(local.books ?? [], remote.books ?? [], opts),
  }
}

// ---------------------------------------------------------------- authors

function authorKeys(a: Author): string[] {
  return [`id:${a.id}`, `name:${slugify(a.name ?? "")}`, ...(a.aliases ?? []).map((x) => `name:${slugify(x)}`)]
}

/** Remote catalog fields + the reader's tier, affinity and aliases (union). */
export function mergeAuthor(local: Author, remote: Author): Author {
  const aliases = [...new Set([...(local.aliases ?? []), ...(remote.aliases ?? [])])]
  const out: Author = { ...remote, id: local.id, tier: local.tier, affinity: local.affinity }
  if (aliases.length) out.aliases = aliases
  else delete out.aliases
  return out
}

export function mergeAuthorList(local: Author[], remote: Author[], opts: MergeOptions = {}): Author[] {
  const addNew = opts.addNew ?? true
  const byKey = new Map<string, number>()
  local.forEach((a, i) => authorKeys(a).forEach((k) => byKey.has(k) || byKey.set(k, i)))
  const claimed = new Set<number>()
  const out: Author[] = []
  for (const r of remote) {
    const i = authorKeys(r)
      .map((k) => byKey.get(k))
      .find((x) => x !== undefined && !claimed.has(x))
    if (i !== undefined) {
      claimed.add(i)
      out.push(mergeAuthor(local[i], r))
    } else if (addNew) out.push(r)
  }
  // Local-only authors were added or moved by the reader: always kept.
  local.forEach((a, i) => claimed.has(i) || out.push(a))
  return out
}

export function mergeAuthorsData(local: AuthorsData, remote: AuthorsData, opts: MergeOptions = {}): AuthorsData {
  return {
    ...remote,
    updated_at: laterIso(local.updated_at, remote.updated_at),
    authors: mergeAuthorList(local.authors ?? [], remote.authors ?? [], opts),
  }
}

// ---------------------------------------------------------------- taste

/** Stable identity of a feedback entry: date|action|target|book_id|pair. */
export function feedbackKey(f: FeedbackEntry): string {
  const side = (s: { title: string; book_id?: string }) => s.book_id ?? s.title
  const pair = f.pair ? `${side(f.pair.a)}~${side(f.pair.b)}~${f.pair.winner}` : ""
  const key = [f.date ?? "", f.action ?? "", f.target ?? "", f.book_id ?? "", pair]
  // Theme decisions (plan F4): two same-day renames to different labels are two events.
  if (f.theme) key.push(`${f.theme.decision}~${f.theme.label ?? ""}~${f.theme.into ?? ""}~${f.theme.parent ?? ""}`)
  return key.join("|")
}

/**
 * Multiset union of two logs: an entry appearing n times locally and m times
 * remotely appears max(n, m) times, so a log synced to GitHub and read back
 * is not doubled, while two genuine same-day matchups with equal keys stay
 * two events. Result is newest first (the app prepends), ties keep local
 * order then remote order.
 */
export function mergeFeedbackHistory(local: FeedbackEntry[], remote: FeedbackEntry[]): FeedbackEntry[] {
  const seen = new Map<string, number>()
  for (const f of local) seen.set(feedbackKey(f), (seen.get(feedbackKey(f)) ?? 0) + 1)
  const extra: FeedbackEntry[] = []
  const used = new Map<string, number>()
  for (const f of remote) {
    const k = feedbackKey(f)
    const n = (used.get(k) ?? 0) + 1
    used.set(k, n)
    if (n > (seen.get(k) ?? 0)) extra.push(f)
  }
  const all = [...local, ...extra].map((f, i) => ({ f, i }))
  all.sort((x, y) => (x.f.date === y.f.date ? x.i - y.i : (x.f.date ?? "") < (y.f.date ?? "") ? 1 : -1))
  return all.map((x) => x.f)
}

/** Per-key union; the local value wins on a shared key. */
function mergeRecord<T>(local: Record<string, T> | undefined, remote: Record<string, T> | undefined): Record<string, T> {
  return { ...(remote ?? {}), ...(local ?? {}) }
}

/**
 * The prior (sliders, boosts, thresholds, discovery focus) is the reader's:
 * local wins. Keys only the remote has (e.g. a subgenre the scan added) are
 * added. The feedback log is unioned. The saved posterior is the local one
 * when present (sync replaces it with a fresh one anyway).
 */
export function mergeTaste(local: TasteData, remote: TasteData): TasteData {
  const out: TasteData = {
    ...remote,
    updated_at: laterIso(local.updated_at, remote.updated_at),
    email_threshold: local.email_threshold ?? remote.email_threshold,
    launch_week_boost: local.launch_week_boost ?? remote.launch_week_boost,
    tier_base_scores: mergeRecord(local.tier_base_scores, remote.tier_base_scores),
    tag_weights: mergeRecord(local.tag_weights, remote.tag_weights),
    award_boosts: mergeRecord(local.award_boosts, remote.award_boosts),
    imprint_boosts: mergeRecord(local.imprint_boosts, remote.imprint_boosts),
    feedback_history: mergeFeedbackHistory(local.feedback_history ?? [], remote.feedback_history ?? []),
  }
  const focus = local.discovery_focus ?? remote.discovery_focus
  if (focus !== undefined) out.discovery_focus = focus
  const model = local.model ?? remote.model
  if (model !== undefined) out.model = model
  else delete out.model
  return out
}

// ---------------------------------------------------------------- profile

export interface ProfileSnapshot {
  authorsData: AuthorsData
  tasteData: TasteData
  booksData: BooksData
}

/** Merge a saved local snapshot with freshly loaded remote data. */
export function mergeProfileData(
  local: ProfileSnapshot,
  remote: ProfileSnapshot,
  opts: MergeOptions = {}
): ProfileSnapshot {
  return {
    authorsData: mergeAuthorsData(local.authorsData, remote.authorsData, opts),
    tasteData: mergeTaste(local.tasteData, remote.tasteData),
    booksData: mergeBooksData(local.booksData, remote.booksData, opts),
  }
}

/**
 * State to show and persist once a GitHub sync returns (plan A6).
 *
 * `syncToGitHub` merges the snapshot taken when the reader pressed Sync;
 * its `merged` result is what GitHub now holds. The reader may have acted
 * during the await (rated a book, answered a triage card, moved an author).
 * Replacing state with `merged` would drop those actions, so instead the
 * latest local state is rebased onto the sync result with the same
 * field-ownership merge used at load time:
 *  - user fields: latestLocal's, because they are at least as new as the
 *    snapshot's (a null written by "clear" is kept, plan A3);
 *  - catalog fields: merged's (the scanner's copy GitHub holds);
 *  - feedback log: multiset union, so entries made during the sync and the
 *    remote's entries both survive without doubling;
 *  - books/authors only on GitHub: added (addNew, as for the default
 *    profile, the only one that syncs);
 *  - saved posterior: merged's, the one this sync just wrote (mergeTaste
 *    alone would keep the older local copy).
 * When nothing happened during the sync, the result has the same content as
 * `merged` (merge idempotence), so it can be stored with `synced: true`
 * exactly when `sameContent(result, merged)`.
 *
 * Limitation: an action *undone* during the sync (a log entry removed) comes
 * back from the union, and a field reset to `undefined` instead of `null`
 * comes back from merged. Both need the event log (plan C1).
 */
export function rebaseAfterSync(latestLocal: ProfileSnapshot, merged: ProfileSnapshot): ProfileSnapshot {
  const out = mergeProfileData(latestLocal, merged, { addNew: true })
  if (merged.tasteData.model !== undefined) out.tasteData = { ...out.tasteData, model: merged.tasteData.model }
  return out
}

/** Canonical JSON (sorted keys) with `updated_at` dropped, for change detection. */
export function contentKey(x: unknown): string {
  const canon = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(canon)
    if (v && typeof v === "object") {
      const o = v as Record<string, unknown>
      return Object.fromEntries(
        Object.keys(o)
          .filter((k) => k !== "updated_at" && o[k] !== undefined)
          .sort()
          .map((k) => [k, canon(o[k])])
      )
    }
    return v
  }
  return JSON.stringify(canon(x))
}

/** Same content ignoring `updated_at` and key order. */
export function sameContent(a: unknown, b: unknown): boolean {
  return contentKey(a) === contentKey(b)
}
