import fs from "node:fs/promises"
import path from "node:path"
import type { AuthorsData, BooksData, RunsData, TasteData } from "./types"

const RAW_GITHUB_BASE =
  "https://raw.githubusercontent.com/drphagefordays/book-tracker/main/data"

async function readJsonFile<T>(filename: string): Promise<T> {
  const candidates = [
    path.join(/*turbopackIgnore: true*/ process.cwd(), "..", "data", filename),
    path.join(/*turbopackIgnore: true*/ process.cwd(), "data", filename),
  ]

  for (const candidate of candidates) {
    try {
      const text = await fs.readFile(/*turbopackIgnore: true*/ candidate, "utf-8")
      return JSON.parse(text) as T
    } catch {
      // Fall back to next candidate or GitHub raw
    }
  }

  const res = await fetch(`${RAW_GITHUB_BASE}/${filename}`)
  if (!res.ok) {
    throw new Error(`Unable to load ${filename} from disk or GitHub`)
  }
  return (await res.json()) as T
}

export async function loadInitialRadarData(): Promise<{
  authorsData: AuthorsData
  tasteData: TasteData
  booksData: BooksData
  runsData: RunsData
}> {
  "use cache"
  const [authorsData, tasteData, booksData, runsData] = await Promise.all([
    readJsonFile<AuthorsData>("authors.json"),
    readJsonFile<TasteData>("taste.json"),
    readJsonFile<BooksData>("books.json"),
    readJsonFile<RunsData>("runs.json"),
  ])

  return { authorsData, tasteData, booksData, runsData }
}
