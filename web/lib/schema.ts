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
import type { AuthorsData, BooksData, RunsData, TasteData } from "./types"

export const CURRENT_SCHEMA_VERSION = 1

export type FileKind = "authors" | "taste" | "books" | "runs"

export interface FileTypes {
  authors: AuthorsData
  taste: TasteData
  books: BooksData
  runs: RunsData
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
  c.opt(v, "deltas", p, (x) => isObj(x) && Object.values(x).every(isNum), "Record<string, number>")
  c.opt(
    v,
    "pair",
    p,
    (x) => isObj(x) && isObj(x.a) && isObj(x.b) && (x.winner === "a" || x.winner === "b"),
    "{a, b, winner: a|b}"
  )
}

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
  c.opt(v, "user_signal", p, oneOf(...SIGNALS), SIGNALS.join("|"))
  c.opt(v, "reading_status", p, oneOf(...READING), READING.join("|"))
  c.opt(v, "rating", p, isRating, "number 0–5")
  for (const k of ["pages", "current_page", "queue_rank", "series_number"]) c.opt(v, k, p, isNonNeg, "number ≥ 0")
  c.opt(v, "honors", p, (x) => Array.isArray(x) && x.every((h) => isObj(h) && isStr(h.award) && oneOf("won", "nominated")(h.result)), "{award, result: won|nominated}[]")
  c.opt(v, "release_history", p, (x) => Array.isArray(x) && x.every((h) => isObj(h) && isStr(h.date) && isStr(h.changed_on)), "{date, changed_on}[]")
  c.opt(v, "tag_probs", p, (x) => isObj(x) && Object.values(x).every(isNum), "Record<string, number>")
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
      isStr(x.input_hash),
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
    (x) => isObj(x) && isStrArr(x.features) && Array.isArray(x.mean) && Array.isArray(x.cov),
    "{features, mean, cov, …}"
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
 * MIGRATIONS[kind][v] upgrades a `kind` file from v to v+1. v1 is current,
 * so there are none yet. The v2 hook: when a breaking change bumps
 * CURRENT_SCHEMA_VERSION to 2, add `1: (d) => ({ ...upgraded })` under each
 * affected kind (kinds without one only get their version bumped), mirror it
 * in scripts/build_feeds.py, and add a test with a v1 fixture.
 */
export const MIGRATIONS: MigrationTable = {}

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
