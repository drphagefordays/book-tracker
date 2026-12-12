import { describe, expect, it } from "vitest"
import fs from "node:fs"
import path from "node:path"
import { CURRENT_SCHEMA_VERSION, migrate, parseFile, parseSnapshot, safeParseFile, SchemaError, validate } from "./schema"
import { parseJsonFile, loadInitialRadarData } from "./data"

const raw = (f: string) => JSON.parse(fs.readFileSync(path.join(__dirname, "../../data", f), "utf-8"))

describe("validate", () => {
  it("accepts every real data file", () => {
    for (const k of ["authors", "taste", "books", "runs"] as const) expect(validate(k, raw(`${k}.json`))).toEqual([])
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
  it("v1 is a no-op", () => {
    const t = raw("taste.json")
    expect(migrate("taste", t)).toBe(t)
  })
  it("treats a missing version as v1", () => {
    expect(migrate("runs", { runs: [] })).toEqual({ runs: [], schema_version: 1 })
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
