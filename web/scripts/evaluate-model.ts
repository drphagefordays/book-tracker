/*
 * Prequential evaluation of the preference model on a reader's real data.
 *
 *   cd web && npm run evaluate -- [profile.json | data-dir] [--json] [--resamples N] [--seed S] [--non-causal]
 *
 * Input: a profile export from the app (Settings → Export: {profile,
 * exported_at, authorsData, tasteData, booksData}, validated with the same
 * parseSnapshot the import uses) or a directory holding books.json,
 * authors.json and taste.json (default: the repo's data/).
 *
 * Replays every event in date order and scores each rating before it is
 * applied (lib/model/evaluate.ts prequential, causal features and prior),
 * against two baselines:
 *   legacy    the pre-model additive points score (lib/scoring.ts
 *             legacyScoreBook) on the data as of the rating's date, ranked
 *             as is for nDCG and recalibrated online to stars / P(≥4★)
 *             (calibratedScoreBaseline) for RMSE, log-loss and Brier;
 *   constant  shrunk mean rating and add-½ like rate (the floor to beat).
 * Prints each metric with a 95% bootstrap interval and the paired
 * model − baseline interval. Read-only: writes nothing.
 */
import fs from "node:fs"
import path from "node:path"
import { awardInfo } from "../lib/honors"
import { parseSnapshot } from "../lib/schema"
import { legacyScoreBook } from "../lib/scoring"
import type { AuthorsData, BooksData, TasteData } from "../lib/types"
import {
  type EvalReport,
  type ModelInputs,
  calibratedScoreBaseline,
  constantBaseline,
  formatReliability,
  formatReport,
  prequential,
  unreplayableTierMoves,
} from "../lib/model"

export interface Profile {
  authorsData: AuthorsData
  tasteData: TasteData
  booksData: BooksData
}

export interface LoadedProfile {
  profile: Profile
  /** Entries parseSnapshot skipped as invalid. */
  issues: string[]
}

const readJson = (p: string) => JSON.parse(fs.readFileSync(p, "utf-8"))

/** Loads an exported profile JSON, or a data directory with books/authors/taste.json. */
export function loadProfile(source: string): LoadedProfile {
  const raw = fs.statSync(source).isDirectory()
    ? {
        authorsData: readJson(path.join(source, "authors.json")),
        tasteData: readJson(path.join(source, "taste.json")),
        booksData: readJson(path.join(source, "books.json")),
      }
    : readJson(source)
  const { snapshot, issues } = parseSnapshot(raw)
  if (!snapshot) throw new Error(`Not a Perihelion profile: ${issues[0] ?? "invalid"}`)
  return { profile: snapshot, issues }
}

export interface EvaluationOptions {
  resamples?: number
  seed?: string
  causal?: boolean
}

export interface Evaluation {
  legacy: EvalReport
  constant: EvalReport
  /** Tier moves the causal replay could not undo (see asof.ts). */
  unreplayableTierMoves: number
}

export function runEvaluation(profile: Profile, opts: EvaluationOptions = {}): Evaluation {
  const inputs: ModelInputs = {
    books: profile.booksData.books,
    authors: profile.authorsData.authors,
    taste: profile.tasteData,
    awardBoostOf: (k) => awardInfo(k).boost,
  }
  const common = { resamples: opts.resamples ?? 1000, seed: opts.seed ?? "evaluate-model", causal: opts.causal ?? true }
  const legacy = prequential(inputs, {
    ...common,
    baseline: calibratedScoreBaseline((book, ctx) => legacyScoreBook(book, ctx.authors, ctx.taste, ctx.date).match_score),
  })
  const constant = prequential(inputs, { ...common, baseline: constantBaseline() })
  return { legacy, constant, unreplayableTierMoves: unreplayableTierMoves(profile.tasteData.feedback_history).length }
}

export function formatEvaluation(e: Evaluation): string {
  const out = [
    "Prequential evaluation (Dawid 1984): each rating predicted from earlier events only.",
    "Intervals: 95% percentile bootstrap over ratings; model − baseline is paired.",
    "",
    "vs legacy additive score (recalibrated online for stars and P(≥4★)):",
    formatReport(e.legacy, "legacy"),
    "",
    "vs constant (shrunk mean rating):",
    formatReport(e.constant, "constant"),
  ]
  if (e.legacy.n) {
    out.push("", formatReliability(e.legacy.reliability, "model"))
    if (e.legacy.baselineReliability) out.push("", formatReliability(e.legacy.baselineReliability, "legacy (recalibrated)"))
  }
  if (e.unreplayableTierMoves) {
    out.push("", `note: ${e.unreplayableTierMoves} tier move(s) in the log record no earlier tier; today's tier was used before them.`)
  }
  return out.join("\n")
}

function summary(r: EvalReport) {
  return {
    n: r.n,
    model: r.model,
    baseline: r.baseline,
    diff: r.diff,
    reliability: r.reliability,
    baseline_reliability: r.baselineReliability,
  }
}

export function main(argv: string[]): number {
  const args = argv.slice()
  const flag = (name: string) => {
    const i = args.indexOf(name)
    if (i < 0) return undefined
    const [, v] = args.splice(i, 2)
    return v
  }
  const bool = (name: string) => {
    const i = args.indexOf(name)
    if (i >= 0) args.splice(i, 1)
    return i >= 0
  }
  const json = bool("--json")
  const nonCausal = bool("--non-causal")
  const resamples = flag("--resamples")
  const seed = flag("--seed")
  const source = args[0] ?? path.resolve(__dirname, "../../data")
  const { profile, issues } = loadProfile(source)
  const e = runEvaluation(profile, { resamples: resamples ? Number(resamples) : undefined, seed, causal: !nonCausal })
  if (json) {
    console.log(JSON.stringify({ source, issues, legacy: summary(e.legacy), constant: summary(e.constant), unreplayable_tier_moves: e.unreplayableTierMoves }, null, 1))
  } else {
    if (issues.length) console.log(`skipped ${issues.length} invalid entr${issues.length === 1 ? "y" : "ies"}`)
    console.log(formatEvaluation(e))
  }
  return 0
}

// Run when executed (vite-node puts its own bin in argv[1]), not when imported by tests.
if (!process.env.VITEST && /vite-node|evaluate-model/.test(process.argv[1] ?? "")) {
  process.exitCode = main(process.argv.slice(2).filter((a) => a !== "--"))
}
