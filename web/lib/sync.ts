/**
 * GitHub Sync with optimistic concurrency (fixes B3).
 *
 * For each of data/{books,authors,taste}.json:
 *   1. GET the file through the contents API → its content and blob sha;
 *   2. merge that remote copy with the reader's local snapshot (lib/merge.ts:
 *      catalog fields from the remote, user fields from local);
 *   3. PUT the merge with the sha from step 1;
 *   4. if GitHub answers 409/422 (the file moved on since step 1, e.g. the
 *      weekly scan committed), start again from step 1, at most
 *      `maxAttempts` times.
 * This is the read–modify–write loop of optimistic concurrency control
 * (Kung & Robinson 1981, "On optimistic methods for concurrency control",
 * ACM TODS 6(2)), with GitHub's blob sha as the version check. Because every
 * retry re-merges from the untouched local snapshot, the scanner's commit
 * and the reader's edits both survive. Unchanged files are not written.
 *
 * `fetch` is injected so tests can run against a fake GitHub.
 */
import type { AuthorsData, BooksData, SavedPosterior, TasteData } from "./types"
import {
  mergeAuthorsData,
  mergeBooksData,
  mergeTaste,
  sameContent,
  type ProfileSnapshot,
} from "./merge"
import { parseFile, SchemaError, type FileKind } from "./schema"

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

export interface SyncOptions {
  fetch: FetchLike
  /** "owner/name". */
  repo: string
  branch: string
  token: string
  local: ProfileSnapshot
  /** Fresh posterior (savePosterior) written into taste.json for the Python scan. */
  model?: SavedPosterior
  /** ISO timestamp for `updated_at` of written files (injected for determinism). */
  now: string
  /**
   * Total tries per file. 3: a conflict needs a commit to land inside the
   * ~1 s GET→PUT window; two in a row is already unlikely for a weekly
   * scanner, three means something else is wrong and the reader should know.
   */
  maxAttempts?: number
}

export type FileStatus = "created" | "updated" | "unchanged"

export interface SyncFileResult {
  path: string
  status: FileStatus
  attempts: number
}

export interface SyncResult {
  /** What GitHub now holds (= what the app should show and persist). */
  merged: ProfileSnapshot
  files: SyncFileResult[]
}

export class SyncError extends Error {
  constructor(
    message: string,
    readonly path: string,
    readonly status?: number
  ) {
    super(message)
    this.name = "SyncError"
  }
}

export const SYNC_PATHS: Record<"authors" | "taste" | "books", string> = {
  books: "data/books.json",
  authors: "data/authors.json",
  taste: "data/taste.json",
}

// ---------------------------------------------------------------- base64

/** UTF-8 safe base64 (btoa alone fails on non-Latin-1 text such as "Liu Cixin 刘慈欣"). */
export function encodeBase64Utf8(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let bin = ""
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}

export function decodeBase64Utf8(b64: string): string {
  const bin = atob(b64.replace(/\s/g, ""))
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return new TextDecoder().decode(bytes)
}

export function serializeDataFile(obj: unknown): string {
  return JSON.stringify(obj, null, 2) + "\n"
}

// ---------------------------------------------------------------- one file

interface Remote<T> {
  data: T | null
  sha?: string
}

async function errorMessage(res: Response): Promise<string> {
  const body = (await res.json().catch(() => ({}))) as { message?: string }
  return body.message || `HTTP ${res.status}`
}

/**
 * Read–merge–write one file with retry on sha conflict.
 * `merge(remote)` returns what should be on GitHub given the current remote
 * (null when the file does not exist yet).
 */
async function syncFile<T>(
  opts: SyncOptions,
  kind: FileKind,
  path: string,
  message: string,
  merge: (remote: T | null) => T
): Promise<{ result: SyncFileResult; data: T }> {
  const { fetch: f, repo, branch, token } = opts
  const maxAttempts = Math.max(1, opts.maxAttempts ?? 3)
  const apiUrl = `https://api.github.com/repos/${repo}/contents/${path}`
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "Content-Type": "application/json",
    "X-GitHub-Api-Version": "2022-11-28",
  }

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    // 1. GET (no-store: a cached body would carry a stale sha forever).
    const getRes = await f(`${apiUrl}?ref=${encodeURIComponent(branch)}`, { headers, cache: "no-store" })
    let remote: Remote<T>
    if (getRes.status === 404) remote = { data: null }
    else if (!getRes.ok) throw new SyncError(`GET ${path}: ${await errorMessage(getRes)}`, path, getRes.status)
    else {
      const body = (await getRes.json()) as { sha?: string; content?: string; encoding?: string }
      if (!body.sha || typeof body.content !== "string" || (body.encoding && body.encoding !== "base64"))
        throw new SyncError(
          `GET ${path}: no inline content (files over 1 MB need the raw media type); not overwriting`,
          path
        )
      let json: unknown
      try {
        json = JSON.parse(decodeBase64Utf8(body.content))
      } catch {
        throw new SyncError(`GET ${path}: remote file is not valid JSON; not overwriting`, path)
      }
      try {
        remote = { data: parseFile(kind, json, `GitHub ${path}`) as T, sha: body.sha }
      } catch (err) {
        if (err instanceof SchemaError) throw new SyncError(err.message, path)
        throw err
      }
    }

    // 2. merge
    const merged = merge(remote.data)
    if (remote.data !== null && sameContent(merged, remote.data)) {
      return { result: { path, status: "unchanged", attempts: attempt }, data: remote.data }
    }
    const toWrite = { ...merged, updated_at: opts.now } as T

    // 3. PUT with the sha we merged against
    const putRes = await f(apiUrl, {
      method: "PUT",
      headers,
      body: JSON.stringify({
        message,
        content: encodeBase64Utf8(serializeDataFile(toWrite)),
        branch,
        ...(remote.sha ? { sha: remote.sha } : {}),
      }),
    })
    if (putRes.ok) {
      return { result: { path, status: remote.sha ? "updated" : "created", attempts: attempt }, data: toWrite }
    }
    // 4. 409 = sha no longer the head; 422 = sha missing/mismatched (file appeared meanwhile).
    if (putRes.status === 409 || putRes.status === 422) {
      if (attempt < maxAttempts) continue
      throw new SyncError(
        `PUT ${path}: still conflicting after ${maxAttempts} attempts (${await errorMessage(putRes)})`,
        path,
        putRes.status
      )
    }
    throw new SyncError(`PUT ${path}: ${await errorMessage(putRes)}`, path, putRes.status)
  }
  throw new SyncError(`PUT ${path}: gave up`, path) // unreachable
}

// ---------------------------------------------------------------- all files

/**
 * Sync the reader's snapshot to GitHub. Files go books → authors → taste
 * (taste last, so the saved posterior lands after the books it describes).
 * Throws SyncError on the first failing file; files before it are already
 * committed, which is safe because each commit is a merge, not an overwrite.
 */
export async function syncToGitHub(opts: SyncOptions): Promise<SyncResult> {
  const { local } = opts
  const files: SyncFileResult[] = []

  const books = await syncFile<BooksData>(opts, "books", SYNC_PATHS.books, "Perihelion: update book signals", (r) =>
    r ? mergeBooksData(local.booksData, r) : local.booksData
  )
  files.push(books.result)

  const authors = await syncFile<AuthorsData>(opts, "authors", SYNC_PATHS.authors, "Perihelion: update authors", (r) =>
    r ? mergeAuthorsData(local.authorsData, r) : local.authorsData
  )
  files.push(authors.result)

  const localTaste: TasteData = opts.model ? { ...local.tasteData, model: opts.model } : local.tasteData
  const taste = await syncFile<TasteData>(opts, "taste", SYNC_PATHS.taste, "Perihelion: update taste & discovery focus", (r) =>
    r ? mergeTaste(localTaste, r) : localTaste
  )
  files.push(taste.result)

  return {
    merged: { authorsData: authors.data, tasteData: taste.data, booksData: books.data },
    files,
  }
}
