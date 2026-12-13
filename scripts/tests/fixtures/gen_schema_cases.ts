/*
 * Generates data/fixtures/schema_cases.json: shared golden cases for the data
 * layer, computed by the TypeScript code (web/lib/schema.ts, web/lib/merge.ts)
 * and replayed by both sides:
 *   - web/lib/schema-parity.test.ts  (TS still produces these outputs)
 *   - scripts/tests/test_schema.py   (scripts/perihelion/schema.py matches them)
 *
 * Regenerate after any change to validation, migrations or book ids:
 *   cd web && npx vite-node ../scripts/tests/fixtures/gen_schema_cases.ts
 */
import fs from "node:fs"
import path from "node:path"
import { CURRENT_SCHEMA_VERSION, migrate, SchemaError, validate, type FileKind } from "../../../web/lib/schema"
import { bookMatchKeys, dedupeBooks, normalizeIsbn13 } from "../../../web/lib/merge"
import type { BookRecord } from "../../../web/lib/types"

const root = path.resolve(__dirname, "../../..")
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x))

const tastePrior = {
  email_threshold: 73,
  tier_base_scores: { core: 62, watchlist: 46, discovered: 34 },
  tag_weights: { "hard-sf": { label: "Hard SF", weight: 1.4 } },
  award_boosts: { hugo: 8 },
  imprint_boosts: { Tor: 2 },
  launch_week_boost: 5,
}
const book = (o: Record<string, unknown>) => ({ id: "x", author: "Ann Leckie", title: "X", release_date: "2027-01-01", ...o })

const validateCases: { name: string; kind: FileKind; data: unknown }[] = [
  {
    name: "cleared user fields are null and valid (A3)",
    kind: "books",
    data: {
      schema_version: 2,
      updated_at: "2026-12-12",
      books: [
        book({
          rating: null,
          dnf_date: null,
          read_date: null,
          started_date: null,
          current_page: null,
          user_signal: null,
          queue_rank: null,
          user_note: null,
          reading_status: null,
        }),
      ],
    },
  },
  {
    name: "book problems",
    kind: "books",
    data: {
      schema_version: "1",
      books: [
        book({ id: "a", rating: 9, pages: -1, tags: "hard-sf" }),
        { id: "b", author: "A", release_date: "2027" },
        book({ id: "c", user_signal: "an extremely long made-up signal value of more than forty characters" }),
        book({ id: "a", honors: [{ award: "hugo", result: "lost" }], embedding: [1, "a"], llm_profile: { description: "d" } }),
        7,
        book({ id: "", reading_status: "finished", rating: true, isbn13: 9780316575331 }),
      ],
    },
  },
  { name: "books is an array", kind: "books", data: [] },
  { name: "books list missing", kind: "books", data: { schema_version: 2, updated_at: "" } },
  {
    name: "taste with fingerprint and author-move tiers (I4)",
    kind: "taste",
    data: {
      schema_version: 2,
      updated_at: "2026-12-12",
      ...tastePrior,
      model: { features: ["bias"], mean: [0], cov: [[1]], rating_mean: 3.8, as_of: "2026-12-12", events: 0, fingerprint: "abc123" },
      feedback_history: [
        { date: "2026-12-12", action: "move-author", target: "Ann Leckie", from: "watchlist", to: "core", note: "watchlist → core" },
      ],
    },
  },
  {
    name: "taste problems",
    kind: "taste",
    data: {
      schema_version: 2,
      updated_at: "2026-12-12",
      ...tastePrior,
      email_threshold: null,
      tag_weights: { x: { label: "X" } },
      model: { features: ["bias"], mean: [0], cov: [[1]], fingerprint: 5 },
      feedback_history: [
        { date: "2026-12-12", action: "move-author", target: "A", from: "elite", to: "core", note: 3 },
        { date: "2026-12-12", action: "matchup", target: "A vs B", pair: { a: {}, b: {}, winner: "c" }, deltas: { a: "1" } },
        "x",
      ],
    },
  },
  {
    name: "author problems",
    kind: "authors",
    data: {
      schema_version: 2,
      updated_at: "2026-12-12",
      authors: [
        { id: "a", name: "A", tier: "fav", affinity: "5" },
        { id: "a", name: "B", tier: "core", affinity: 1, tags: [], aliases: [1] },
        null,
      ],
    },
  },
  { name: "runs problems", kind: "runs", data: { schema_version: 2, runs: null } },
  {
    name: "themes ok (plan F1)",
    kind: "themes",
    data: {
      schema_version: 2,
      updated_at: "2026-12-12",
      themes: [
        { key: "solarpunk", label: "Solarpunk", parent: "climate-sf", status: "candidate", added: "2026-12-12", support: 3,
          aliases: ["hopeful eco futures"], source: "enrichment", cohesion: 0.71, nearest: "climate-sf", nearest_cos: 0.52,
          examples: ["a", "b", "c"], centroid: [0.1, -0.2], centroid_basis_id: "abc" },
        { key: "space-pirates", label: "Space pirates", parent: null, status: "active", added: "2026-12-12", feature: "tag", source: "migration" },
      ],
    },
  },
  {
    name: "themes problems",
    kind: "themes",
    data: {
      schema_version: 2,
      themes: [
        { key: "", label: 3, status: "live", parent: 5 },
        { key: "x", label: "X", status: "active", added: "2026", feature: "slider", aliases: "y", centroid: [1, "a"] },
        { key: "x", label: "X2", status: "retired", added: "2026", source: "magic", support: "3" },
        null,
      ],
    },
  },
  {
    name: "theme decisions, theme_probs and llm themes",
    kind: "taste",
    data: {
      schema_version: 2,
      updated_at: "2026-12-12",
      ...tastePrior,
      feedback_history: [
        { date: "2026-12-12", action: "theme-accept", target: "solarpunk", theme: { decision: "accept", key: "solarpunk" } },
        { date: "2026-12-12", action: "theme-merge", target: "x", theme: { decision: "fold", key: "x" } },
      ],
    },
  },
  {
    name: "book theme_probs and llm_profile themes",
    kind: "books",
    data: {
      schema_version: 2,
      updated_at: "2026-12-12",
      books: [
        book({ id: "ok", theme_probs: { solarpunk: 0.8 },
          llm_profile: { description: "d", confidence: 0.5, series: { name: null, number: null, confidence: 0.1 }, model: "m",
            prompt_version: "v", input_hash: "h", themes: [{ label: "solarpunk", description: "hopeful", confidence: 0.8 }] } }),
        book({ id: "bad", theme_probs: { solarpunk: "high" },
          llm_profile: { description: "d", confidence: 0.5, series: { confidence: 0.1 }, model: "m",
            prompt_version: "v", input_hash: "h", themes: [{ label: 3 }] } }),
      ],
    },
  },
  {
    name: "book origin (plan B7)",
    kind: "books",
    data: {
      schema_version: 2,
      updated_at: "2026-12-13",
      books: [book({ id: "bl", origin: "backlist" }), book({ id: "bad", origin: "scanner" }), book({ id: "null", origin: null })],
    },
  },
  { name: "runs ok", kind: "runs", data: { schema_version: 1, runs: [{ date: "2026-12-07", updates_found: 1, email_sent: false }] } },
]

const v1Taste = (threshold: unknown, history?: unknown[]) => ({
  schema_version: 1,
  updated_at: "2026-12-01",
  ...tastePrior,
  email_threshold: threshold,
  ...(history ? { feedback_history: history } : {}),
})

const migrateCases: { name: string; kind: FileKind; input: unknown }[] = [
  {
    name: "v1 taste on the points scale moves to 73, entry in date order (A4)",
    kind: "taste",
    input: v1Taste(85, [
      { date: "2026-12-20T10:00:00Z", action: "rate", target: "Later" },
      { date: "2026-12-12", action: "boost", target: "Same day" },
      { date: "2026-11-01", action: "dismiss", target: "Earlier" },
    ]),
  },
  { name: "v1 taste already at 73 is left as is", kind: "taste", input: v1Taste(73, []) },
  { name: "v2 taste is never re-migrated", kind: "taste", input: { ...v1Taste(85, []), schema_version: 2 } },
  { name: "missing version is v1; fractional threshold", kind: "taste", input: (({ schema_version: _, ...t }) => t)(v1Taste(85.5)) },
  { name: "books v1 → v2 only bumps the version", kind: "books", input: { schema_version: 1, updated_at: "", books: [book({ rating: null })] } },
  { name: "authors without version", kind: "authors", input: { updated_at: "", authors: [] } },
  { name: "runs v1", kind: "runs", input: { schema_version: 1, runs: [] } },
  { name: "themes v1 only bumps the version", kind: "themes", input: { schema_version: 1, updated_at: "", themes: [] } },
  { name: "newer than supported", kind: "books", input: { schema_version: CURRENT_SCHEMA_VERSION + 1, books: [] } },
  { name: "malformed version is left for validate", kind: "books", input: { schema_version: "2", books: [] } },
]

const isbnInputs: unknown[] = ["978-0-316-57533-1", "0441013597", "0-8044-2957-X", "080442957x", "123", 9780316575331, null, true, ""]

const keyBooks: Record<string, unknown>[] = [
  book({ id: "a", isbn13: "978-0-316-57533-1", ol_work: " ol1w ", wikidata: "q5" }),
  book({ id: "b", isbn13: null, isbn: "0441013597" }),
  { id: "c", author: "Liu Cixin 刘慈欣", title: "The Three-Body Problem!", release_date: "2008" },
  { id: "d", author: "Ann Leckie", title: "", release_date: "2027" },
  { id: "e", author: "---", title: "Ünïcode Títle", release_date: "2027" },
]

const dedupeInput: Record<string, unknown>[] = [
  book({ id: "a", title: "Ancillary", isbn13: "9780441013593" }),
  book({ id: "b", title: "Other title", isbn: "0441013597", cover_url: "https://c/b.jpg", rating: 4 }),
  book({ id: "c", title: "Gamma", ol_work: "OL1W" }),
  book({ id: "d", title: "Delta", ol_work: " ol1w", rating: null }),
  book({ id: "e", title: "Ancillary", synopsis: "slug match" }),
  book({ id: "f", title: "Foxtrot" }),
  book({ id: "f", title: "Foxtrot two", tags: ["x"] }),
  book({ id: "h", title: "Hotel", isbn13: "9780316575331" }),
  book({ id: "i", title: "India", isbn13: "9780316575331", ol_work: "OL9W" }),
  book({ id: "j", title: "Juliet", ol_work: "OL9W", wikidata: "Q9" }),
  book({ id: "k", title: "Kilo" }),
]

const out = {
  _comment:
    "Generated by scripts/tests/fixtures/gen_schema_cases.ts from web/lib/schema.ts + merge.ts. " +
    "Replayed by web/lib/schema-parity.test.ts and scripts/tests/test_schema.py. Do not edit by hand.",
  current_schema_version: CURRENT_SCHEMA_VERSION,
  validate: validateCases.map((c) => ({ ...c, problems: validate(c.kind, clone(c.data)) })),
  migrate: migrateCases.map((c) => {
    try {
      return { ...c, output: migrate(c.kind, clone(c.input)) }
    } catch (err) {
      if (err instanceof SchemaError) return { ...c, error: err.issues }
      throw err
    }
  }),
  normalize_isbn: isbnInputs.map((input) => ({ input, output: normalizeIsbn13(input) ?? null })),
  match_keys: keyBooks.map((b) => ({ book: b, keys: bookMatchKeys(b as unknown as BookRecord) })),
  dedupe: { input: dedupeInput, output: dedupeBooks(clone(dedupeInput) as unknown as BookRecord[]) },
}

fs.writeFileSync(path.join(root, "data/fixtures/schema_cases.json"), JSON.stringify(out, null, 2) + "\n")
console.log("wrote data/fixtures/schema_cases.json")
