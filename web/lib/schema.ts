/**
 * Dependency-free validation and migration of Perihelion's data files
 * (data/{authors,taste,books,runs}.json) and of saved browser snapshots.
 *
 * - `parseFile(kind, json, source)` migrates then validates and throws a
 *   SchemaError listing every problem with its JSON path. Used at build
 *   time (lib/data.ts) and on GitHub reads (lib/sync.ts): bad data fails loudly.
 * - `parseSnapshot(json)` is the lenient browser path: invalid entries are
 *   dropped and reported, and it returns null only when the snapshot is
 *   unusable, so the caller falls back to the build data without crashing.
 *
 * Only what the code relies on is checked (required keys, types, enums);
 * unknown keys are allowed so newer scanner fields don't break older apps.
 */
import type { AuthorsData, BooksData, RunsData, TasteData, ThemesData } from "./types"

/**
 * Version history (mirrored by scripts/perihelion/schema.py):
 *  1. original files.
 *  2. (Dec 2026, plan item A4) taste.email_threshold is on the P(≥4★)·100
 *     scale of match_score instead of the old 0–100 points scale; books and
 *     authors are unchanged besides the version (see MIGRATIONS).
 */
export const CURRENT_SCHEMA_VERSION = 2

export type FileKind = "authors" | "taste" | "books" | "runs" | "themes"

export interface FileTypes {
  authors: AuthorsData
  taste: TasteData
  books: BooksData
  runs: RunsData
  themes: ThemesData
}

export class SchemaError extends Error {
  constructor(
    readonly source: string,
    readonly issues: string[]
  ) {
    const shown = issues.slice(0, 20).join("\n  ")
    const more = issues.length > 20 ? `\n  … and ${issues.length - 20} more` : ""
    super(`Invalid ${source}:\n  ${shown}${more}`)
    this.name = "SchemaError"
  }
}

// ---------------------------------------------------------------- checks

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v)
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v)
const isStr = (v: unknown): v is string => typeof v === "string"
const isStrArr = (v: unknown): boolean => Array.isArray(v) && v.every(isStr)

/** Collects issues as "path: message". */
class Checker {
  readonly issues: string[] = []
  add(path: string, msg: string) {
    this.issues.push(`${path}: ${msg}`)
  }
  req(o: Obj, key: string, path: string, test: (v: unknown) => boolean, what: string) {
    if (!(key in o) || o[key] === undefined) this.add(`${path}.${key}`, `missing (expected ${what})`)
    else if (!test(o[key])) this.add(`${path}.${key}`, `expected ${what}, got ${describe(o[key])}`)
  }
  opt(o: Obj, key: string, path: string, test: (v: unknown) => boolean, what: string) {
    if (o[key] !== undefined && o[key] !== null && !test(o[key]))
      this.add(`${path}.${key}`, `expected ${what}, got ${describe(o[key])}`)
  }
}

function describe(v: unknown): string {
  if (v === null) return "null"
  if (Array.isArray(v)) return "array"
  const s = typeof v === "string" ? JSON.stringify(v.length > 40 ? v.slice(0, 40) + "…" : v) : ""
  return s ? `${typeof v} ${s}` : typeof v
}

const oneOf = (...xs: string[]) => (v: unknown) => isStr(v) && xs.includes(v)
const AUTHOR_TIERS = ["core", "watchlist", "muted"]
const BOOK_TIERS = [...AUTHOR_TIERS, "discovered"]
const SIGNALS = ["liked", "seen", "dismissed"]
const READING = ["want", "reading", "read", "dnf"]
/** BookOrigin values (types.ts); absent = a scanner-tracked release. */
const ORIGINS = ["backlist"]
const isRating = (v: unknown) => isNum(v) && v >= 0 && v <= 5
const isNonNeg = (v: unknown) => isNum(v) && v >= 0

function checkHeader(c: Checker, o: Obj, path: string, withUpdated = true) {
  c.req(o, "schema_version", path, (v) => Number.isInteger(v), "integer")
  if (withUpdated) c.req(o, "updated_at", path, isStr, "string")
}

/** Each check returns whether the item is usable; issues go to the checker. */
type ItemCheck = (c: Checker, v: unknown, path: string) => void

const checkAuthor: ItemCheck = (c, v, p) => {
  if (!isObj(v)) return c.add(p, `expected object, got ${describe(v)}`)
  c.req(v, "id", p, (x) => isStr(x) && x.length > 0, "non-empty string")
  c.req(v, "name", p, isStr, "string")
  c.req(v, "tier", p, oneOf(...AUTHOR_TIERS), AUTHOR_TIERS.join("|"))
  c.req(v, "affinity", p, isNum, "number")
  c.req(v, "tags", p, isStrArr, "string[]")
  c.opt(v, "aliases", p, isStrArr, "string[]")
  c.opt(v, "notable_works", p, isStrArr, "string[]")
  c.opt(v, "similar_to", p, isStrArr, "string[]")
}

const checkFeedback: ItemCheck = (c, v, p) => {
  if (!isObj(v)) return c.add(p, `expected object, got ${describe(v)}`)
  c.req(v, "date", p, isStr, "string")
  c.req(v, "action", p, isStr, "string")
  c.req(v, "target", p, isStr, "string")
  c.opt(v, "book_id", p, isStr, "string")
  c.opt(v, "note", p, isStr, "string")
  // Author moves log the tiers they moved between (plan I3/I4); the causal
  // evaluation reads them and falls back to parsing `note` when absent.
  c.opt(v, "from", p, oneOf(...AUTHOR_TIERS), AUTHOR_TIERS.join("|"))
  c.opt(v, "to", p, oneOf(...AUTHOR_TIERS), AUTHOR_TIERS.join("|"))
  c.opt(v, "deltas", p, (x) => isObj(x) && Object.values(x).every(isNum), "Record<string, number>")
  c.opt(
    v,
    "pair",
    p,
    (x) => isObj(x) && isObj(x.a) && isObj(x.b) && (x.winner === "a" || x.winner === "b"),
    "{a, b, winner: a|b}"
  )
  // Theme decisions (plan F4): replayed by lib/model/themes.ts resolveThemes.
  c.opt(
    v,
    "theme",
    p,
    (x) => isObj(x) && oneOf(...THEME_DECISIONS)(x.decision) && isStr(x.key),
    "{decision: accept|reject|rename|merge, key, label?, into?, parent?}"
  )
}

const THEME_DECISIONS = ["accept", "reject", "rename", "merge"]
const THEME_STATUSES = ["candidate", "active", "retired"]
const isNumArr = (x: unknown) => Array.isArray(x) && x.every(isNum)

const isLlmThemes = (x: unknown) =>
  x === undefined || (Array.isArray(x) && x.every((t) => isObj(t) && isStr(t.label) && isNum(t.confidence)))

/** One data/themes.json entry (plan F1). */
const checkTheme: ItemCheck = (c, v, p) => {
  if (!isObj(v)) return c.add(p, `expected object, got ${describe(v)}`)
  c.req(v, "key", p, (x) => isStr(x) && x.length > 0, "non-empty string")
  c.req(v, "label", p, isStr, "string")
  c.req(v, "status", p, oneOf(...THEME_STATUSES), THEME_STATUSES.join("|"))
  c.req(v, "added", p, isStr, "string")
  for (const k of ["parent", "description", "merged_into", "nearest", "centroid_basis_id"]) c.opt(v, k, p, isStr, "string")
  for (const k of ["aliases", "examples"]) c.opt(v, k, p, isStrArr, "string[]")
  for (const k of ["support", "cohesion", "nearest_cos"]) c.opt(v, k, p, isNum, "number")
  c.opt(v, "feature", p, oneOf("theme", "tag"), "theme|tag")
  c.opt(v, "source", p, oneOf("enrichment", "migration", "app"), "enrichment|migration|app")
  c.opt(v, "centroid", p, isNumArr, "number[]")
}

/**
 * Book fields the reader owns (merge.ts USER_BOOK_FIELDS minus
 * `is_cataloged`/`pages`). `null` in one of them means "cleared by the
 * reader" (plan A3): it is a defined value, so mergeBook keeps it over a
 * remote copy that still has the old value, and sync writes it to GitHub.
 * The validator accepts null for every optional key (`Checker.opt`); this
 * list documents which nulls carry meaning and is mirrored in schema.py.
 */
export const NULLABLE_USER_BOOK_FIELDS = [
  "rating",
  "dnf_date",
  "read_date",
  "started_date",
  "current_page",
  "user_signal",
  "queue_rank",
  "user_note",
  "reading_status",
] as const

const checkBook: ItemCheck = (c, v, p) => {
  if (!isObj(v)) return c.add(p, `expected object, got ${describe(v)}`)
  c.req(v, "id", p, (x) => isStr(x) && x.length > 0, "non-empty string")
  c.req(v, "author", p, isStr, "string")
  c.req(v, "title", p, isStr, "string")
  c.req(v, "release_date", p, isStr, "string")
  for (const k of ["tags", "awards"]) c.opt(v, k, p, isStrArr, "string[]")
  for (const k of ["status", "imprint", "synopsis", "cover_url", "series", "isbn13", "isbn", "ol_work", "wikidata", "read_date", "started_date", "dnf_date", "user_note"])
    c.opt(v, k, p, isStr, "string")
  c.opt(v, "tier", p, oneOf(...BOOK_TIERS), BOOK_TIERS.join("|"))
  c.opt(v, "origin", p, oneOf(...ORIGINS), ORIGINS.join("|"))
  c.opt(v, "user_signal", p, oneOf(...SIGNALS), SIGNALS.join("|"))
  c.opt(v, "reading_status", p, oneOf(...READING), READING.join("|"))
  c.opt(v, "rating", p, isRating, "number 0–5")
  for (const k of ["pages", "current_page", "queue_rank", "series_number"]) c.opt(v, k, p, isNonNeg, "number ≥ 0")
  c.opt(v, "honors", p, (x) => Array.isArray(x) && x.every((h) => isObj(h) && isStr(h.award) && oneOf("won", "nominated")(h.result)), "{award, result: won|nominated}[]")
  c.opt(v, "release_history", p, (x) => Array.isArray(x) && x.every((h) => isObj(h) && isStr(h.date) && isStr(h.changed_on)), "{date, changed_on}[]")
  c.opt(v, "tag_probs", p, (x) => isObj(x) && Object.values(x).every(isNum), "Record<string, number>")
  c.opt(v, "theme_probs", p, (x) => isObj(x) && Object.values(x).every(isNum), "Record<string, number>")
  c.opt(v, "embedding", p, (x) => Array.isArray(x) && x.every(isNum), "number[]")
  c.opt(
    v,
    "llm_profile",
    p,
    (x) =>
      isObj(x) &&
      isStr(x.description) &&
      isNum(x.confidence) &&
      isObj(x.series) &&
      isNum(x.series.confidence) &&
      isStr(x.model) &&
      isStr(x.prompt_version) &&
      isStr(x.input_hash) &&
      isLlmThemes(x.themes),
    "{description, confidence, series {name, number, confidence}, model, prompt_version, input_hash}"
  )
}

const checkRun: ItemCheck = (c, v, p) => {
  if (!isObj(v)) return c.add(p, `expected object, got ${describe(v)}`)
  c.req(v, "date", p, isStr, "string")
  c.req(v, "updates_found", p, isNum, "number")
  c.req(v, "email_sent", p, (x) => typeof x === "boolean", "boolean")
  c.opt(v, "notes", p, isStr, "string")
}

function checkList(c: Checker, o: Obj, key: string, path: string, item: ItemCheck) {
  if (!Array.isArray(o[key])) return c.add(`${path}.${key}`, `expected array, got ${describe(o[key])}`)
  ;(o[key] as unknown[]).forEach((v, i) => item(c, v, `${path}.${key}[${i}]`))
}

function checkDuplicateIds(c: Checker, list: unknown, path: string) {
  if (!Array.isArray(list)) return
  const seen = new Map<string, number>()
  list.forEach((x, i) => {
    if (!isObj(x) || !isStr(x.id)) return
    if (seen.has(x.id)) c.add(`${path}[${i}].id`, `duplicate id "${x.id}" (also at [${seen.get(x.id)}])`)
    else seen.set(x.id, i)
  })
}

const checkTasteBody = (c: Checker, v: Obj, p: string) => {
  c.req(v, "email_threshold", p, isNum, "number")
  c.req(v, "tier_base_scores", p, (x) => isObj(x) && Object.values(x).every(isNum), "Record<string, number>")
  c.req(
    v,
    "tag_weights",
    p,
    (x) => isObj(x) && Object.values(x).every((w) => isObj(w) && isStr(w.label) && isNum(w.weight)),
    "Record<string, {label, weight}>"
  )
  c.req(v, "award_boosts", p, (x) => isObj(x) && Object.values(x).every(isNum), "Record<string, number>")
  c.req(v, "imprint_boosts", p, (x) => isObj(x) && Object.values(x).every(isNum), "Record<string, number>")
  c.req(v, "launch_week_boost", p, isNum, "number")
  c.opt(v, "discovery_focus", p, isStrArr, "string[]")
  c.opt(
    v,
    "model",
    p,
    (x) =>
      isObj(x) &&
      isStrArr(x.features) &&
      Array.isArray(x.mean) &&
      Array.isArray(x.cov) &&
      // fingerprint (plan A2/I4): hash of the event set the posterior was
      // built from, so the Python scan can tell a stale saved posterior.
      (x.fingerprint === undefined || isStr(x.fingerprint)),
    "{features, mean, cov, fingerprint?: string, …}"
  )
}

const VALIDATORS: Record<FileKind, (c: Checker, v: unknown, p: string) => void> = {
  authors: (c, v, p) => {
    if (!isObj(v)) return c.add(p, `expected object, got ${describe(v)}`)
    checkHeader(c, v, p)
    checkList(c, v, "authors", p, checkAuthor)
    checkDuplicateIds(c, v.authors, `${p}.authors`)
  },
  taste: (c, v, p) => {
    if (!isObj(v)) return c.add(p, `expected object, got ${describe(v)}`)
    checkHeader(c, v, p)
    checkTasteBody(c, v, p)
    checkList(c, v, "feedback_history", p, checkFeedback)
  },
  books: (c, v, p) => {
    if (!isObj(v)) return c.add(p, `expected object, got ${describe(v)}`)
    checkHeader(c, v, p)
    checkList(c, v, "books", p, checkBook)
    checkDuplicateIds(c, v.books, `${p}.books`)
  },
  runs: (c, v, p) => {
    if (!isObj(v)) return c.add(p, `expected object, got ${describe(v)}`)
    checkHeader(c, v, p, false)
    checkList(c, v, "runs", p, checkRun)
  },
  themes: (c, v, p) => {
    if (!isObj(v)) return c.add(p, `expected object, got ${describe(v)}`)
    checkHeader(c, v, p)
    checkList(c, v, "themes", p, checkTheme)
    if (!Array.isArray(v.themes)) return
    const seen = new Map<string, number>()
    v.themes.forEach((t, i) => {
      if (!isObj(t) || !isStr(t.key)) return
      if (seen.has(t.key)) c.add(`${p}.themes[${i}].key`, `duplicate key "${t.key}" (also at [${seen.get(t.key)}])`)
      else seen.set(t.key, i)
    })
  },
}

/** All problems with `data` as a `kind` file ([] when valid). Does not migrate. */
export function validate(kind: FileKind, data: unknown): string[] {
  const c = new Checker()
  VALIDATORS[kind](c, data, kind)
  return c.issues
}

// ---------------------------------------------------------------- migrations

/** Upgrades a file from version v to v + 1. Must be pure. */
export type Migration = (data: Obj) => Obj
export type MigrationTable = Partial<Record<FileKind, Record<number, Migration>>>

/**
 * The P(≥4★)·100 threshold a v1 taste is moved to. Equal to
 * DEFAULT_EMAIL_THRESHOLD in lib/scoring.ts (100·Φ(0.5/0.8) ≈ 73; the
 * reasoning lives there). Copied rather than imported so this module stays
 * dependency-free; schema.test.ts asserts the two are equal.
 */
export const MIGRATED_EMAIL_THRESHOLD = 73

/**
 * Date stamped on the `threshold-migrated` log entry. Fixed (the day schema
 * v2 shipped) instead of "today" because migrations must be pure and the
 * same v1 file migrated on two devices must produce the same entry, so the
 * feedback-log union (merge.ts feedbackKey = date|action|target|…) keeps one
 * copy instead of two.
 */
export const SCHEMA_V2_DATE = "2026-12-12"

export const THRESHOLD_MIGRATED_ACTION = "threshold-migrated"

/**
 * taste v1 → v2 (plan A4). In v1, `email_threshold` was compared with the
 * old 0–100 points score (85 by default). Since the Bayesian model,
 * match_score is 100·P(rating ≥ 4★), whose spread on today's data is 53–85
 * (see DEFAULT_EMAIL_THRESHOLD), so an old 85 would never email a non-core
 * book. A v1 file cannot say which scale its number is on (since the model shipped the slider has
 * written P-scale values into v1 files), so every v1 value other
 * than 73 is reset to 73 and the old value is kept in the log note, where
 * the reader can see it and set the slider again. A v1 taste already at 73
 * is left as is (no log entry): it is the repo default, and logging a no-op
 * on every fresh load would be noise. The entry carries no `deltas`, so the
 * model ignores it (posterior.ts only replays observations and slider deltas).
 */
function tasteV1toV2(d: Obj): Obj {
  const old = d.email_threshold
  if (!isNum(old) || old === MIGRATED_EMAIL_THRESHOLD) return d
  const entry = {
    date: SCHEMA_V2_DATE,
    action: THRESHOLD_MIGRATED_ACTION,
    target: "email_threshold",
    note:
      `email_threshold ${old} (old points scale) reset to ${MIGRATED_EMAIL_THRESHOLD} ` +
      `(match_score is now 100·P(≥4★)); set the slider again if you want another cut-off`,
  }
  const log = Array.isArray(d.feedback_history) ? d.feedback_history : []
  // Prepend in date order (the log is newest first): entries dated after the
  // migration date stay above it, so "the head is the last action" (undo,
  // same-day rate collapsing in signals.ts) still holds.
  const at = log.findIndex((f) => !(isObj(f) && isStr(f.date) && f.date.slice(0, 10) > SCHEMA_V2_DATE))
  const i = at === -1 ? log.length : at
  return {
    ...d,
    email_threshold: MIGRATED_EMAIL_THRESHOLD,
    feedback_history: [...log.slice(0, i), entry, ...log.slice(i)],
  }
}

/**
 * MIGRATIONS[kind][v] upgrades a `kind` file from v to v+1. Kinds without a
 * step for v (books, authors, runs at v1) only get their version bumped.
 * To add v3: bump CURRENT_SCHEMA_VERSION, add `2: (d) => ({ ...upgraded })`
 * under each affected kind, mirror it in scripts/perihelion/schema.py, and
 * add a case to data/fixtures/schema_cases.json (run by Vitest and pytest).
 */
export const MIGRATIONS: MigrationTable = {
  taste: { 1: tasteV1toV2 },
}

/**
 * Bring `data` up to `target`, one version at a time. A missing
 * schema_version is read as 1 (files predating the field). A version newer
 * than the app understands throws: an old cached page must not rewrite
 * newer data it cannot read.
 */
export function migrate(
  kind: FileKind,
  data: unknown,
  migrations: MigrationTable = MIGRATIONS,
  target: number = CURRENT_SCHEMA_VERSION
): unknown {
  if (!isObj(data)) return data
  const raw = data.schema_version
  let v = raw === undefined ? 1 : raw
  if (!Number.isInteger(v) || (v as number) < 1) return data // validate() reports it
  if ((v as number) > target)
    throw new SchemaError(kind, [`${kind}.schema_version: ${v} is newer than this app supports (${target}); reload the latest app`])
  let out: Obj = raw === undefined ? { ...data, schema_version: 1 } : data
  while ((v as number) < target) {
    const step = migrations[kind]?.[v as number]
    out = { ...(step ? step(out) : out), schema_version: (v as number) + 1 }
    v = (v as number) + 1
  }
  return out
}

/** Migrate + validate; throws SchemaError naming `source` with every issue. */
export function parseFile<K extends FileKind>(
  kind: K,
  data: unknown,
  source: string = `${kind}.json`,
  migrations: MigrationTable = MIGRATIONS
): FileTypes[K] {
  let migrated: unknown
  try {
    migrated = migrate(kind, data, migrations)
  } catch (err) {
    if (err instanceof SchemaError) throw new SchemaError(source, err.issues)
    throw err
  }
  const issues = validate(kind, migrated)
  if (issues.length) throw new SchemaError(source, issues)
  return migrated as FileTypes[K]
}

/** Non-throwing parseFile. */
export function safeParseFile<K extends FileKind>(
  kind: K,
  data: unknown
): { ok: true; data: FileTypes[K] } | { ok: false; error: SchemaError } {
  try {
    return { ok: true, data: parseFile(kind, data) }
  } catch (err) {
    if (err instanceof SchemaError) return { ok: false, error: err }
    return { ok: false, error: new SchemaError(`${kind}.json`, [String(err)]) }
  }
}

// ---------------------------------------------------------------- snapshots

export interface SnapshotParse {
  snapshot: { authorsData: AuthorsData; tasteData: TasteData; booksData: BooksData } | null
  /** What was dropped or why the snapshot was rejected. */
  issues: string[]
}

/** Keep the items of a list that pass `item`; report the dropped ones. */
function keepValid(list: unknown, path: string, item: ItemCheck, issues: string[]): unknown[] {
  if (!Array.isArray(list)) {
    issues.push(`${path}: expected array, got ${describe(list)}; treated as empty`)
    return []
  }
  return list.filter((v, i) => {
    const c = new Checker()
    item(c, v, `${path}[${i}]`)
    if (c.issues.length) issues.push(`dropped ${path}[${i}]: ${c.issues.join("; ")}`)
    return c.issues.length === 0
  })
}

/**
 * Lenient parse of a localStorage profile snapshot
 * `{authorsData, tasteData, booksData}`. Invalid books, authors and log
 * entries are dropped (and listed in `issues`); headers are repaired.
 * Returns snapshot null when a part is missing, the taste prior is broken,
 * or a file is from a newer schema; the caller should then use the build
 * data and keep the raw string (it may hold the only copy of user state).
 */
export function parseSnapshot(raw: unknown): SnapshotParse {
  const issues: string[] = []
  if (!isObj(raw) || !isObj(raw.authorsData) || !isObj(raw.tasteData) || !isObj(raw.booksData))
    return { snapshot: null, issues: ["snapshot: missing authorsData, tasteData or booksData"] }
  try {
    const a = migrate("authors", raw.authorsData) as Obj
    const t = migrate("taste", raw.tasteData) as Obj
    const b = migrate("books", raw.booksData) as Obj
    const header = (o: Obj) => ({
      schema_version: Number.isInteger(o.schema_version) ? (o.schema_version as number) : CURRENT_SCHEMA_VERSION,
      updated_at: isStr(o.updated_at) ? o.updated_at : "",
    })
    const tc = new Checker()
    checkTasteBody(tc, t, "tasteData")
    if (tc.issues.length) return { snapshot: null, issues: tc.issues }
    const authors = keepValid(a.authors, "authorsData.authors", checkAuthor, issues)
    const books = keepValid(b.books, "booksData.books", checkBook, issues)
    const history = keepValid(t.feedback_history ?? [], "tasteData.feedback_history", checkFeedback, issues)
    return {
      snapshot: {
        authorsData: { ...a, ...header(a), authors } as unknown as AuthorsData,
        tasteData: { ...t, ...header(t), feedback_history: history } as unknown as TasteData,
        booksData: { ...b, ...header(b), books } as unknown as BooksData,
      },
      issues,
    }
  } catch (err) {
    return { snapshot: null, issues: err instanceof SchemaError ? err.issues : [String(err)] }
  }
}
