/*
 * Generates scripts/tests/fixtures/score_books_ts.json: scoreBooks() from
 * web/lib/scoring.ts on fixed inputs, so the Python scan (scripts/perihelion/feeds.py
 * score_books) can be checked against the TS code (test_feeds_scoring.py).
 *
 * Also dumps LEGACY_PAIRS (web/lib/calibration.ts, from lib/model/archetypes.ts)
 * so test_model_parity.py can check model.py's LEGACY_PAIRS equals it.
 *
 * Regenerate after any change to web/lib/scoring.ts or web/lib/model:
 *   cd web && npx vite-node ../scripts/tests/fixtures/gen_score_books_ts.ts
 */
import fs from "node:fs"
import path from "node:path"
import { LEGACY_PAIRS } from "../../../web/lib/calibration"
import { scoreBooks } from "../../../web/lib/scoring"
import { awardInfo } from "../../../web/lib/honors"
import { buildModel } from "../../../web/lib/model"
import type { Author, BookRecord, TasteData, ThemesData } from "../../../web/lib/types"

const root = path.resolve(__dirname, "../../..")
const read = (p: string) => JSON.parse(fs.readFileSync(path.join(root, p), "utf8"))
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x))

interface Case {
  name: string
  today: string
  books: BookRecord[]
  authors: Author[]
  taste: TasteData
  /** data/themes.json for the model (plan F); absent = none. */
  themes?: ThemesData
}

const golden = read("data/fixtures/model_golden.json").inputs
const cases: Case[] = []
cases.push({ name: "golden", today: golden.today, books: golden.books, authors: golden.authors, taste: golden.taste })

// Default threshold (taste without email_threshold), a fresh and a stale honor.
{
  const taste = clone(golden.taste)
  delete taste.email_threshold
  const books = clone(golden.books) as BookRecord[]
  for (const b of books) {
    if (b.id === "half-gone") b.honors = [{ award: "hugo", result: "nominated", stage: "finalist", detected: "2026-12-09" }]
    if (b.id === "new-sky") b.honors = [{ award: "nebula", result: "nominated", stage: "finalist", detected: "2026-12-01" }]
    if (b.id === "grey-machines") b.honors = [{ award: "clarke", result: "won", detected: "2026-12-10" }]
  }
  cases.push({ name: "golden_default_threshold", today: golden.today, books, authors: golden.authors, taste })
}

// The shipped catalogue (frozen into the fixture), with and without the stored threshold.
{
  const books = read("data/books.json").books
  const authors = read("data/authors.json").authors
  const taste = read("data/taste.json")
  cases.push({ name: "shipped", today: "2026-12-12", books, authors, taste })
  const t2 = clone(taste)
  delete t2.email_threshold
  cases.push({ name: "shipped_default_threshold", today: "2026-12-12", books, authors, taste: t2 })
}

// Child themes (plan F): the golden themed taste + themes.json, with a rating on a themed
// book so a theme weight is non-zero and lands in tagScore.
{
  const g = read("data/fixtures/model_golden.json").themed
  const books = clone(golden.books) as BookRecord[]
  for (const b of books) if (b.id === "orbit-rising") Object.assign(b, { reading_status: "read", rating: 4.5, read_date: "2026-07-01" })
  cases.push({ name: "golden_themed", today: golden.today, books, authors: golden.authors, taste: g.taste, themes: g.themes_file })
}

// Backlist books (plan B7): a fresh honor and a core author would trigger email, but
// origin "backlist" never does; the books still get a full prediction.
{
  const books = clone(golden.books) as BookRecord[]
  for (const b of books) {
    if (b.id === "orbit-down" || b.id === "new-sky") b.origin = "backlist"
    if (b.id === "new-sky") b.honors = [{ award: "clarke", result: "won", detected: "2026-12-10" }]
  }
  cases.push({ name: "golden_backlist", today: golden.today, books, authors: golden.authors, taste: golden.taste })
}

const modelFor = (c: Case) =>
  c.themes
    ? buildModel({ books: c.books, authors: c.authors, taste: c.taste, awardBoostOf: (k) => awardInfo(k).boost, today: c.today, themes: c.themes })
    : undefined

const out = cases.map((c) => ({
  ...c,
  scored: scoreBooks(c.books, c.authors, c.taste, c.today, modelFor(c)).map((s) => ({
    id: s.id,
    match_score: s.match_score,
    tier: s.tier,
    days_until_release: s.days_until_release,
    triggers_email: s.triggers_email,
    matched_tags: s.matched_tags,
    breakdown: s.breakdown,
    prediction: s.prediction,
  })),
}))

fs.writeFileSync(
  path.join(root, "scripts/tests/fixtures/score_books_ts.json"),
  JSON.stringify(
    {
      _about: "scoreBooks() output from web/lib/scoring.ts; regenerate with gen_score_books_ts.ts",
      legacy_pairs: LEGACY_PAIRS,
      cases: out,
    },
    null,
    1
  ) + "\n"
)
console.log(`wrote ${out.length} cases`)
