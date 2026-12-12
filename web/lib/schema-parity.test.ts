/**
 * data/fixtures/schema_cases.json is shared with scripts/tests/test_schema.py
 * (the Python mirror scripts/perihelion/schema.py). This side checks the TS
 * code still produces it; regenerate with
 *   cd web && npx vite-node ../scripts/tests/fixtures/gen_schema_cases.ts
 */
import { describe, expect, it } from "vitest"
import fs from "node:fs"
import path from "node:path"
import { CURRENT_SCHEMA_VERSION, migrate, SchemaError, validate, type FileKind } from "./schema"
import { bookMatchKeys, dedupeBooks, normalizeIsbn13 } from "./merge"
import type { BookRecord } from "./types"

const cases = JSON.parse(fs.readFileSync(path.join(__dirname, "../../data/fixtures/schema_cases.json"), "utf-8"))

describe("schema_cases.json parity (TS side)", () => {
  it("version", () => expect(cases.current_schema_version).toBe(CURRENT_SCHEMA_VERSION))

  for (const c of cases.validate as { name: string; kind: FileKind; data: unknown; problems: string[] }[])
    it(`validate: ${c.name}`, () => expect(validate(c.kind, c.data)).toEqual(c.problems))

  for (const c of cases.migrate as { name: string; kind: FileKind; input: unknown; output?: unknown; error?: string[] }[])
    it(`migrate: ${c.name}`, () => {
      const before = JSON.stringify(c.input)
      if (c.error) {
        let err: unknown
        try {
          migrate(c.kind, c.input)
        } catch (e) {
          err = e
        }
        expect(err).toBeInstanceOf(SchemaError)
        expect((err as SchemaError).issues).toEqual(c.error)
      } else expect(migrate(c.kind, c.input)).toEqual(c.output)
      expect(JSON.stringify(c.input)).toBe(before) // pure
    })

  it("normalizeIsbn13", () => {
    for (const c of cases.normalize_isbn) expect(normalizeIsbn13(c.input) ?? null).toEqual(c.output)
  })
  it("bookMatchKeys", () => {
    for (const c of cases.match_keys) expect(bookMatchKeys(c.book as BookRecord)).toEqual(c.keys)
  })
  it("dedupeBooks", () => {
    expect(dedupeBooks(cases.dedupe.input as BookRecord[])).toEqual(cases.dedupe.output)
  })
})
