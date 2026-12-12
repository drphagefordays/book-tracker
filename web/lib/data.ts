import fs from "node:fs/promises"
import path from "node:path"
import type { AuthorsData, BooksData, RunsData, TasteData } from "./types"
import { parseFile, type FileKind, type FileTypes } from "./schema"

const RAW_GITHUB_BASE =
  "https://raw.githubusercontent.com/drphagefordays/book-tracker/main/data"

export interface RadarData {
  authorsData: AuthorsData
  tasteData: TasteData
  booksData: BooksData
  runsData: RunsData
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

export async function loadInitialRadarData(): Promise<RadarData> {
  const [authorsData, tasteData, booksData, runsData] = await Promise.all([
    readDataFile("authors"),
    readDataFile("taste"),
    readDataFile("books"),
    readDataFile("runs"),
  ])

  return { authorsData, tasteData, booksData, runsData }
}
