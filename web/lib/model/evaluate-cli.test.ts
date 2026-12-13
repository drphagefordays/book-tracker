/*
 * web/scripts/evaluate-model.ts on a synthetic exported profile (audit item 3):
 * loading the app's export format, both baselines, the text and JSON output.
 */
import { describe, expect, it } from "vitest"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import type { Author, BookRecord, TasteData } from "../types"
import { fnv1a, gaussian, mulberry32 } from "./math"
import { formatEvaluation, loadProfile, runEvaluation } from "../../scripts/evaluate-model"

const TAGS = ["hard-sf", "space-opera", "first-contact", "cozy-humanist-sf", "climate-sf", "post-human-ai"]
const TRUE_W: Record<string, number> = {
  "hard-sf": 1.0,
  "space-opera": 0.5,
  "first-contact": 0.2,
  "cozy-humanist-sf": -1.0,
  "climate-sf": -0.5,
  "post-human-ai": 0,
}

function isoDay(base: string, plus: number): string {
  return new Date(Date.parse(`${base}T00:00:00Z`) + plus * 86_400_000).toISOString().slice(0, 10)
}

/** An export like handleExportProfile writes: 60 rated books with a planted taste, 4 authors. */
function syntheticExport(n = 60) {
  const rand = mulberry32(fnv1a("cli-profile"))
  const authors: Author[] = Array.from({ length: 4 }, (_, i) => ({
    id: `author-${i}`,
    name: `Author ${i}`,
    tier: i === 0 ? "core" : "watchlist",
    affinity: 4,
    tags: [],
  }))
  const books: BookRecord[] = Array.from({ length: n }, (_, i) => {
    const pool = [...TAGS]
    const tags: string[] = []
    const count = 1 + Math.floor(rand() * 3)
    for (let j = 0; j < count; j++) tags.push(pool.splice(Math.floor(rand() * pool.length), 1)[0])
    const u = tags.reduce((s, t, j) => s + TRUE_W[t] * Math.pow(0.8, j), 0)
    const rating = Math.max(0.5, Math.min(5, Math.round((3.6 + u + 0.5 * gaussian(rand)) * 2) / 2))
    return {
      id: `b${i}`,
      title: `Book ${i}`,
      author: `Author ${i % 4}`,
      author_id: `author-${i % 4}`,
      release_date: "2024-01-01",
      tags,
      reading_status: "read",
      rating,
      read_date: isoDay("2025-01-01", 3 * i),
    }
  })
  const taste: TasteData = {
    schema_version: 1,
    updated_at: "2025-12-01T00:00:00Z",
    email_threshold: 73,
    tier_base_scores: { core: 62, watchlist: 46, discovered: 34 },
    tag_weights: Object.fromEntries(TAGS.map((t) => [t, { label: t, weight: 1 }])),
    award_boosts: { Hugo: 12 },
    imprint_boosts: {},
    launch_week_boost: 6,
    feedback_history: [{ date: "2025-01-01", action: "init", target: "taste-profile" }],
  }
  return {
    profile: { id: "default", name: "Reader" },
    exported_at: "2025-12-01T00:00:00Z",
    authorsData: { schema_version: 1, updated_at: "2025-12-01", authors },
    tasteData: taste,
    booksData: { schema_version: 1, updated_at: "2025-12-01", books },
  }
}

function writeExport(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "perihelion-eval-"))
  const file = path.join(dir, "perihelion-reader.json")
  fs.writeFileSync(file, JSON.stringify(syntheticExport()))
  return file
}

describe("evaluate-model CLI", () => {
  it("loads an exported profile and reports both baselines with intervals", () => {
    const { profile, issues } = loadProfile(writeExport())
    expect(issues).toEqual([])
    const e = runEvaluation(profile, { resamples: 200 })
    expect(e.legacy.n).toBe(60)
    for (const r of [e.legacy, e.constant]) {
      for (const k of ["logLoss", "brier", "rmse", "ndcg10"] as const) {
        expect(r.model[k]).toBeDefined()
        expect(r.baseline![k]).toBeDefined()
        expect(r.diff![k]!.lo).toBeLessThanOrEqual(r.diff![k]!.hi)
      }
    }
    // The planted taste is learnable: the model beats the constant predictor on RMSE.
    expect(e.constant.diff!.rmse!.value).toBeLessThan(0)
    const text = formatEvaluation(e)
    expect(text).toMatch(/vs legacy additive score/)
    expect(text).toMatch(/model − baseline/)
  })

  it("reads a data directory, and rejects a file that is not a profile", () => {
    const { profile } = loadProfile(path.join(__dirname, "../../../data/fixtures/snapshot"))
    expect(profile.booksData.books.length).toBeGreaterThan(0)
    const bad = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "perihelion-bad-")), "x.json")
    fs.writeFileSync(bad, "{}")
    expect(() => loadProfile(bad)).toThrow(/Not a Perihelion profile/)
  })

  it("runs as a command (npm run evaluate -- file --json)", () => {
    const file = writeExport()
    const web = path.join(__dirname, "../..")
    const out = execFileSync(
      path.join(web, "node_modules/.bin/vite-node"),
      ["scripts/evaluate-model.ts", "--", file, "--json", "--resamples", "50"],
      { cwd: web, encoding: "utf-8", env: { ...process.env, VITEST: "" } }
    )
    const json = JSON.parse(out)
    expect(json.legacy.n).toBe(60)
    expect(json.constant.diff.rmse.value).toBeLessThan(0)
  }, 30_000)
})
