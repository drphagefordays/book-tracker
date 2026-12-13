import { describe, expect, it } from "vitest"
import fs from "node:fs"
import path from "node:path"
import {
  CURRENT_SCHEMA_VERSION,
  migrate,
  MIGRATED_EMAIL_THRESHOLD,
  NULLABLE_USER_BOOK_FIELDS,
  parseFile,
  parseSnapshot,
  safeParseFile,
  SCHEMA_V2_DATE,
  SchemaError,
  THRESHOLD_MIGRATED_ACTION,
  validate,
} from "./schema"
import { DEFAULT_EMAIL_THRESHOLD } from "./scoring"
import { USER_BOOK_FIELDS } from "./merge"
import { parseJsonFile, loadInitialRadarData } from "./data"

// Frozen catalogue for behaviour tests; the live files are only schema-checked.
const raw = (f: string) => JSON.parse(fs.readFileSync(path.join(__dirname, "../../data/fixtures/snapshot", f), "utf-8"))
const live = (f: string) => JSON.parse(fs.readFileSync(path.join(__dirname, "../../data", f), "utf-8"))

describe("validate", () => {
  it("accepts every real data file", () => {
    for (const k of ["authors", "taste", "books", "runs"] as const) {
      expect(validate(k, live(`${k}.json`))).toEqual([])
      expect(validate(k, raw(`${k}.json`))).toEqual([])
    }
  })
  it("reports every problem with its path", () => {
    const books = raw("books.json")
    books.books[0].rating = 9
    delete books.books[1].title
    books.books[2].user_signal = "loved"
    books.books[3].id = books.books[4].id
    const issues = validate("books", books)
    expect(issues).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^books\.books\[0\]\.rating: expected number 0–5/),
        expect.stringMatching(/^books\.books\[1\]\.title: missing/),
        expect.stringMatching(/^books\.books\[2\]\.user_signal: expected liked\|seen\|dismissed, got string "loved"/),
        expect.stringMatching(/^books\.books\[4\]\.id: duplicate id/),
      ])
    )
  })
  it("parseFile throws a SchemaError naming the source", () => {
    expect(() => parseFile("taste", { schema_version: 1 }, "data/taste.json")).toThrow(/Invalid data\/taste\.json:\n {2}taste\.updated_at: missing/)
    const r = safeParseFile("runs", { schema_version: 1, runs: [{ date: 1 }] })
    expect(r.ok).toBe(false)
  })
  it("parseJsonFile reports bad JSON", () => {
    expect(() => parseJsonFile("runs", "{", "x.json")).toThrow(/Invalid JSON in x\.json/)
  })
  it("loadInitialRadarData loads and validates the repo data", async () => {
    const d = await loadInitialRadarData()
    expect(d.booksData.books.length).toBeGreaterThan(0)
    expect(d.tasteData.schema_version).toBe(CURRENT_SCHEMA_VERSION)
  })
})

describe("migrate", () => {
  it("the current version is a no-op", () => {
    const t = { ...raw("taste.json"), schema_version: CURRENT_SCHEMA_VERSION }
    expect(migrate("taste", t)).toBe(t)
  })
  it("treats a missing version as v1", () => {
    expect(migrate("runs", { runs: [] }, {}, 1)).toEqual({ runs: [], schema_version: 1 })
    expect(migrate("runs", { runs: [] })).toEqual({ runs: [], schema_version: CURRENT_SCHEMA_VERSION })
  })
  it("refuses data from a newer schema", () => {
    expect(() => migrate("books", { schema_version: CURRENT_SCHEMA_VERSION + 1, books: [] })).toThrow(SchemaError)
  })
  it("runs the v2 hook step by step", () => {
    const v2 = { books: { 1: (d: Record<string, unknown>) => ({ ...d, books: (d.books as { id: string }[]).map((b) => ({ ...b, id: b.id.toUpperCase() })) }) } }
    const out = migrate("books", { schema_version: 1, books: [{ id: "a" }] }, v2, 2) as { schema_version: number; books: { id: string }[] }
    expect(out.schema_version).toBe(2)
    expect(out.books[0].id).toBe("A")
    // kinds without a step just get the version bumped
    expect((migrate("runs", { schema_version: 1, runs: [] }, v2, 2) as { schema_version: number }).schema_version).toBe(2)
  })
})

describe("schema v2: email threshold on the P(≥4★) scale (A4)", () => {
  const v1 = (threshold: number, history: unknown[] = []) => ({ ...raw("taste.json"), schema_version: 1, email_threshold: threshold, feedback_history: history })
  it("migrates to the scoring default", () => {
    expect(MIGRATED_EMAIL_THRESHOLD).toBe(DEFAULT_EMAIL_THRESHOLD)
    expect(CURRENT_SCHEMA_VERSION).toBe(2)
  })
  it("a v1 points-scale threshold becomes 73 with one log entry naming the old value", () => {
    const t = parseFile("taste", v1(85, [{ date: "2026-12-01", action: "rate", target: "A" }]))
    expect(t.schema_version).toBe(2)
    expect(t.email_threshold).toBe(73)
    expect(t.feedback_history[0]).toMatchObject({ date: SCHEMA_V2_DATE, action: THRESHOLD_MIGRATED_ACTION, target: "email_threshold" })
    expect(t.feedback_history[0].note).toMatch(/email_threshold 85 \(old points scale\) reset to 73/)
    expect(t.feedback_history[1].target).toBe("A")
  })
  it("leaves a v1 taste already at 73 alone, and never re-migrates v2", () => {
    const at73 = migrate("taste", v1(73)) as { email_threshold: number; feedback_history: unknown[] }
    expect(at73.email_threshold).toBe(73)
    expect(at73.feedback_history).toEqual([])
    const v2 = { ...v1(85), schema_version: 2 }
    expect(migrate("taste", v2)).toBe(v2)
  })
  it("the repo taste (v1, 73) loads as v2 without a log entry", () => {
    const t = parseFile("taste", raw("taste.json"))
    expect(t.schema_version).toBe(2)
    expect(t.feedback_history.some((f) => f.action === THRESHOLD_MIGRATED_ACTION)).toBe(false)
  })
  it("both devices migrating the same v1 file produce one log entry after the merge", async () => {
    const { mergeTaste } = await import("./merge")
    const a = parseFile("taste", v1(85))
    const b = parseFile("taste", { ...v1(85), updated_at: "2026-12-30T00:00:00Z" })
    const m = mergeTaste(a, b)
    expect(m.feedback_history.filter((f) => f.action === THRESHOLD_MIGRATED_ACTION)).toHaveLength(1)
  })
  it("a browser snapshot at v1 is migrated by parseSnapshot", () => {
    const r = parseSnapshot({ authorsData: raw("authors.json"), tasteData: v1(85), booksData: raw("books.json") })
    expect(r.snapshot!.tasteData.email_threshold).toBe(73)
    expect(r.snapshot!.tasteData.schema_version).toBe(2)
    expect(r.snapshot!.booksData.schema_version).toBe(2)
  })
})

describe("nullable user fields (A3)", () => {
  it("lists exactly the reader-owned fields except pages and is_cataloged", () => {
    expect([...NULLABLE_USER_BOOK_FIELDS].sort()).toEqual(USER_BOOK_FIELDS.filter((k) => k !== "pages" && k !== "is_cataloged").sort())
  })
  it("validate and parseSnapshot keep nulls", () => {
    const s = { authorsData: raw("authors.json"), tasteData: raw("taste.json"), booksData: raw("books.json") }
    for (const k of NULLABLE_USER_BOOK_FIELDS) s.booksData.books[0][k] = null
    expect(validate("books", s.booksData)).toEqual([])
    const r = parseSnapshot(s)
    expect(r.issues).toEqual([])
    const b = r.snapshot!.booksData.books[0] as unknown as Record<string, unknown>
    for (const k of NULLABLE_USER_BOOK_FIELDS) {
      expect(k in b).toBe(true)
      expect(b[k]).toBeNull()
    }
  })
})

describe("I4: fingerprint and author-move tiers survive", () => {
  it("parseSnapshot keeps model.fingerprint and feedback from/to", () => {
    const t = raw("taste.json")
    t.model = { features: ["bias"], mean: [0], cov: [[1]], rating_mean: 3.8, as_of: "2026-12-12", events: 0, fingerprint: "f1" }
    t.feedback_history = [{ date: "2026-12-12", action: "move-author", target: "A", from: "watchlist", to: "core" }]
    const r = parseSnapshot({ authorsData: raw("authors.json"), tasteData: t, booksData: raw("books.json") })
    expect((r.snapshot!.tasteData.model as unknown as { fingerprint: string }).fingerprint).toBe("f1")
    expect(r.snapshot!.tasteData.feedback_history[0]).toMatchObject({ from: "watchlist", to: "core" })
    expect(parseFile("taste", t).model).toMatchObject({ fingerprint: "f1" })
  })
  it("rejects a bad tier or fingerprint type", () => {
    const t = { ...raw("taste.json"), feedback_history: [{ date: "d", action: "move-author", target: "A", to: "boss" }] }
    expect(validate("taste", t)).toEqual([expect.stringMatching(/feedback_history\[0\]\.to: expected core\|watchlist\|muted/)])
  })
})

describe("parseSnapshot (browser, lenient)", () => {
  const snap = () => ({ authorsData: raw("authors.json"), tasteData: raw("taste.json"), booksData: raw("books.json") })
  it("passes a good snapshot through", () => {
    const r = parseSnapshot(snap())
    expect(r.issues).toEqual([])
    expect(r.snapshot!.booksData.books).toHaveLength(raw("books.json").books.length)
  })
  it("drops bad items instead of rejecting everything", () => {
    const s = snap()
    s.booksData.books[0].rating = "five"
    s.tasteData.feedback_history.push({ nope: true })
    const r = parseSnapshot(s)
    expect(r.snapshot!.booksData.books).toHaveLength(raw("books.json").books.length - 1)
    expect(r.issues.some((i) => i.startsWith("dropped booksData.books[0]"))).toBe(true)
    expect(r.issues.some((i) => i.startsWith("dropped tasteData.feedback_history"))).toBe(true)
  })
  it("returns null for unusable snapshots", () => {
    expect(parseSnapshot(null).snapshot).toBeNull()
    expect(parseSnapshot({ authorsData: {}, tasteData: {}, booksData: {} }).snapshot).toBeNull()
    const s = snap()
    s.booksData.schema_version = 99
    expect(parseSnapshot(s).snapshot).toBeNull()
  })
})
