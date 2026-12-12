import fs from "node:fs/promises"
import path from "node:path"
import type { AuthorsData, BooksData, RunsData, TasteData, ThemesData } from "./types"
import { parseFile, type FileKind, type FileTypes } from "./schema"
import { parseDiscoveryHints, type DiscoveryHints } from "./discovery-hints"

const RAW_GITHUB_BASE =
  "https://raw.githubusercontent.com/drphagefordays/book-tracker/main/data"

export interface RadarData {
  authorsData: AuthorsData
  tasteData: TasteData
  booksData: BooksData
  runsData: RunsData
  /** Weekly-enrichment tie-breakers (empty when the scan hasn't written them). */
  discoveryHints: DiscoveryHints
  /**
   * data/themes.json (plan F1): child and candidate themes. Undefined when the
   * file is absent or not JSON; a file that fails the schema throws.
   * Pass it to buildModel as `themes` (resolved with the taste log there).
   */
  themesData?: ThemesData
}

/**
 * Read data/<kind>.json from disk (repo root or cwd), else from GitHub raw.
 * Only "file not found" falls through to the next source: a file that exists
 * but is not valid JSON, or fails the schema, throws so the build fails
 * loudly instead of quietly shipping other data.
 */
async function readDataFile<K extends FileKind>(kind: K): Promise<FileTypes[K]> {
  const filename = `${kind}.json`
  const candidates = [
    path.join(/*turbopackIgnore: true*/ process.cwd(), "..", "data", filename),
    path.join(/*turbopackIgnore: true*/ process.cwd(), "data", filename),
  ]

  for (const candidate of candidates) {
    let text: string
    try {
      text = await fs.readFile(/*turbopackIgnore: true*/ candidate, "utf-8")
    } catch {
      continue // not here; try the next candidate or GitHub raw
    }
    return parseJsonFile(kind, text, candidate)
  }

  const res = await fetch(`${RAW_GITHUB_BASE}/${filename}`)
  if (!res.ok) {
    throw new Error(`Unable to load ${filename} from disk or GitHub (HTTP ${res.status})`)
  }
  return parseJsonFile(kind, await res.text(), `${RAW_GITHUB_BASE}/${filename}`)
}

/** JSON.parse + migrate + validate; throws with the source named. */
export function parseJsonFile<K extends FileKind>(kind: K, text: string, source: string): FileTypes[K] {
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch (err) {
    throw new Error(`Invalid JSON in ${source}: ${err instanceof Error ? err.message : String(err)}`)
  }
  return parseFile(kind, json, source)
}

/**
 * Optional data/<filename> (weekly-enrichment outputs): same sources as
 * readDataFile, but a missing, unreachable or unparsable file is undefined,
 * because the app works without them. No schema: callers validate.
 */
async function readOptionalJson(filename: string): Promise<unknown> {
  const candidates = [
    path.join(/*turbopackIgnore: true*/ process.cwd(), "..", "data", filename),
    path.join(/*turbopackIgnore: true*/ process.cwd(), "data", filename),
  ]
  for (const candidate of candidates) {
    let text: string
    try {
      text = await fs.readFile(/*turbopackIgnore: true*/ candidate, "utf-8")
    } catch {
      continue
    }
    try {
      return JSON.parse(text)
    } catch {
      return undefined
    }
  }
  try {
    const res = await fetch(`${RAW_GITHUB_BASE}/${filename}`, { signal: AbortSignal.timeout(10_000) })
    return res.ok ? await res.json() : undefined
  } catch {
    return undefined
  }
}

export async function loadInitialRadarData(): Promise<RadarData> {
  const [authorsData, tasteData, booksData, runsData, candidates, tasteQuery, basis, themesRaw] = await Promise.all([
    readDataFile("authors"),
    readDataFile("taste"),
    readDataFile("books"),
    readDataFile("runs"),
    readOptionalJson("candidates.json"),
    readOptionalJson("taste_query.json"),
    readOptionalJson("embedding_basis.json"),
    readOptionalJson("themes.json"),
  ])
  // Only the basis id is needed (to check the taste query is comparable).
  const basisId =
    basis && typeof basis === "object" && typeof (basis as { id?: unknown }).id === "string"
      ? (basis as { id: string }).id
      : undefined
  const discoveryHints = parseDiscoveryHints(candidates, tasteQuery, basisId)

  const themesData = themesRaw === undefined ? undefined : parseFile("themes", themesRaw, "themes.json")

  return { authorsData, tasteData, booksData, runsData, discoveryHints, ...(themesData ? { themesData } : {}) }
}
