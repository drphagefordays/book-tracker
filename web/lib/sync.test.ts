import { describe, expect, it } from "vitest"
import fs from "node:fs"
import path from "node:path"
import type { AuthorsData, BooksData, SavedPosterior, TasteData } from "./types"
import { decodeBase64Utf8, encodeBase64Utf8, serializeDataFile, syncToGitHub, SyncError, type FetchLike } from "./sync"

const raw = <T,>(f: string): T => JSON.parse(fs.readFileSync(path.join(__dirname, "../../data/fixtures/snapshot", f), "utf-8"))
const NOW = "2026-12-12T10:00:00.000Z"

/** In-memory GitHub contents API with sha checks and a hook between GET and PUT. */
class FakeGitHub {
  files = new Map<string, { text: string; sha: string }>()
  private n = 0
  puts: string[] = []
  conflicts = 0
  /** Called after each PUT request arrives, before the sha check (simulates a concurrent commit). */
  beforePut?: (path: string, gh: FakeGitHub) => void

  set(p: string, obj: unknown) {
    this.files.set(p, { text: serializeDataFile(obj), sha: `sha${++this.n}` })
  }
  get<T>(p: string): T {
    return JSON.parse(this.files.get(p)!.text) as T
  }
  fetch: FetchLike = async (input, init) => {
    const url = new URL(input)
    const p = decodeURIComponent(url.pathname.replace(/^\/repos\/me\/repo\/contents\//, ""))
    expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer tok")
    if (!init?.method || init.method === "GET") {
      expect(url.searchParams.get("ref")).toBe("main")
      const f = this.files.get(p)
      if (!f) return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 })
      // GitHub wraps base64 at 60 columns.
      const content = encodeBase64Utf8(f.text).replace(/(.{60})/g, "$1\n")
      return Response.json({ sha: f.sha, content, encoding: "base64" })
    }
    const body = JSON.parse(String(init.body)) as { content: string; sha?: string; branch: string; message: string }
    this.beforePut?.(p, this)
    const cur = this.files.get(p)
    if (cur && body.sha !== cur.sha) {
      this.conflicts++
      return new Response(JSON.stringify({ message: `${p} does not match ${body.sha}` }), { status: 409 })
    }
    if (!cur && body.sha) return new Response(JSON.stringify({ message: "sha for missing file" }), { status: 422 })
    this.files.set(p, { text: decodeBase64Utf8(body.content), sha: `sha${++this.n}` })
    this.puts.push(p)
    return Response.json({ content: { sha: `sha${this.n}` } }, { status: cur ? 200 : 201 })
  }
}

function setup() {
  const authorsData = raw<AuthorsData>("authors.json")
  const tasteData = raw<TasteData>("taste.json")
  const booksData = raw<BooksData>("books.json")
  const gh = new FakeGitHub()
  gh.set("data/authors.json", authorsData)
  gh.set("data/taste.json", tasteData)
  gh.set("data/books.json", booksData)
  return { gh, authorsData, tasteData, booksData }
}

const model: SavedPosterior = { features: ["bias"], mean: [0.1], cov: [[1]], rating_mean: 3.8, as_of: "2026-12-11", events: 4 }

describe("syncToGitHub (B3)", () => {
  it("survives a scanner commit landing between GET and PUT: no lost update", async () => {
    const { gh, authorsData, tasteData, booksData } = setup()
    const rated = booksData.books[0]
    const moved = booksData.books[1]
    // The reader rated a book and logged it; their copy of another book is stale.
    const local = {
      authorsData: {
        ...authorsData,
        authors: authorsData.authors.map((a, i) => (i === 0 ? { ...a, tier: "watchlist" as const, affinity: 2 } : a)),
      },
      tasteData: {
        ...tasteData,
        feedback_history: [{ date: "2026-12-11", action: "rate", target: rated.title, book_id: rated.id }, ...tasteData.feedback_history],
      },
      booksData: { ...booksData, books: booksData.books.map((b) => (b.id === rated.id ? { ...b, rating: 4, reading_status: "read" as const } : b)) },
    }
    // The weekly scan commits while the app is between GET and PUT of books.json.
    let scanned = false
    gh.beforePut = (p, g) => {
      if (p !== "data/books.json" || scanned) return
      scanned = true
      const cur = g.get<BooksData>(p)
      g.set(p, {
        ...cur,
        books: [
          ...cur.books.map((b) =>
            b.id === moved.id
              ? { ...b, release_date: "2027-06-30", release_history: [{ date: b.release_date, changed_on: "2026-12-12" }] }
              : b
          ),
          { id: "new-author-new-book", author: "New Author", title: "New Book", release_date: "2027-04-01", tags: ["first-contact"] },
        ],
      })
    }

    const res = await syncToGitHub({ fetch: gh.fetch, repo: "me/repo", branch: "main", token: "tok", local, model, now: NOW })

    expect(gh.conflicts).toBe(1)
    expect(res.files.find((f) => f.path === "data/books.json")).toMatchObject({ status: "updated", attempts: 2 })
    const books = gh.get<BooksData>("data/books.json").books
    expect(books.find((b) => b.id === "new-author-new-book")).toBeDefined() // scanner-added book survives
    expect(books.find((b) => b.id === moved.id)!.release_date).toBe("2027-06-30") // changed date survives
    expect(books.find((b) => b.id === moved.id)!.release_history).toHaveLength(1)
    expect(books.find((b) => b.id === rated.id)).toMatchObject({ rating: 4, reading_status: "read" }) // local rating survives
    expect(res.merged.booksData.books).toEqual(books)

    const taste = gh.get<TasteData>("data/taste.json")
    expect(taste.model).toEqual(model)
    expect(taste.feedback_history[0]).toMatchObject({ action: "rate", book_id: rated.id })
    expect(taste.updated_at).toBe(NOW)
    expect(gh.get<AuthorsData>("data/authors.json").authors[0]).toMatchObject({ tier: "watchlist", affinity: 2 })
  })

  it("skips files whose content would not change", async () => {
    const { gh, authorsData, tasteData, booksData } = setup()
    const res = await syncToGitHub({ fetch: gh.fetch, repo: "me/repo", branch: "main", token: "tok", local: { authorsData, tasteData, booksData }, now: NOW })
    expect(res.files.map((f) => f.status)).toEqual(["unchanged", "unchanged", "unchanged"])
    expect(gh.puts).toEqual([])
  })

  it("pushes a cleared (null) rating over the remote value and writes schema v2 (A3, A4)", async () => {
    const { gh, authorsData, tasteData, booksData } = setup()
    const target = booksData.books[0]
    gh.set("data/books.json", { ...booksData, books: booksData.books.map((b) => (b.id === target.id ? { ...b, rating: 4, dnf_date: "2026-11-02" } : b)) })
    const cleared = null as unknown as undefined
    const local = {
      authorsData,
      tasteData,
      booksData: { ...booksData, books: booksData.books.map((b) => (b.id === target.id ? { ...b, rating: cleared, dnf_date: cleared } : b)) },
    }
    const res = await syncToGitHub({ fetch: gh.fetch, repo: "me/repo", branch: "main", token: "tok", local, now: NOW })
    const pushed = gh.get<BooksData>("data/books.json")
    expect(pushed.books.find((b) => b.id === target.id)).toMatchObject({ rating: null, dnf_date: null })
    expect(pushed.schema_version).toBe(2)
    expect(res.merged.booksData.books.find((b) => b.id === target.id)!.rating).toBeNull()
  })

  it("migrates a v1 remote taste with an old threshold, but the local v2 prior wins", async () => {
    const { gh, authorsData, tasteData, booksData } = setup()
    gh.set("data/taste.json", { ...tasteData, schema_version: 1, email_threshold: 85 })
    const local = { authorsData, booksData, tasteData: { ...tasteData, schema_version: 2, email_threshold: 70 } }
    await syncToGitHub({ fetch: gh.fetch, repo: "me/repo", branch: "main", token: "tok", local, now: NOW })
    const t = gh.get<TasteData>("data/taste.json")
    expect(t.schema_version).toBe(2)
    expect(t.email_threshold).toBe(70)
    expect(t.feedback_history.filter((f) => f.action === "threshold-migrated")).toHaveLength(1)
  })

  it("creates missing files without a sha", async () => {
    const { authorsData, tasteData, booksData } = setup()
    const gh = new FakeGitHub()
    const res = await syncToGitHub({ fetch: gh.fetch, repo: "me/repo", branch: "main", token: "tok", local: { authorsData, tasteData, booksData }, now: NOW })
    expect(res.files.map((f) => f.status)).toEqual(["created", "created", "created"])
  })

  it("gives up after maxAttempts conflicts", async () => {
    const { gh, authorsData, tasteData, booksData } = setup()
    gh.beforePut = (p, g) => g.set(p, g.get(p)) // every PUT races a new commit
    const local = { authorsData, tasteData, booksData: { ...booksData, books: booksData.books.map((b, i) => (i === 0 ? { ...b, rating: 5 } : b)) } }
    await expect(syncToGitHub({ fetch: gh.fetch, repo: "me/repo", branch: "main", token: "tok", local, now: NOW })).rejects.toThrow(
      /still conflicting after 3 attempts/
    )
    expect(gh.conflicts).toBe(3)
  })

  it("refuses to overwrite an invalid remote file", async () => {
    const { gh, authorsData, tasteData, booksData } = setup()
    gh.set("data/books.json", { schema_version: 1, books: "oops" })
    await expect(
      syncToGitHub({ fetch: gh.fetch, repo: "me/repo", branch: "main", token: "tok", local: { authorsData, tasteData, booksData }, now: NOW })
    ).rejects.toBeInstanceOf(SyncError)
  })

  it("surfaces auth errors", async () => {
    const { authorsData, tasteData, booksData } = setup()
    const f: FetchLike = async () => new Response(JSON.stringify({ message: "Bad credentials" }), { status: 401 })
    await expect(syncToGitHub({ fetch: f, repo: "me/repo", branch: "main", token: "tok", local: { authorsData, tasteData, booksData }, now: NOW })).rejects.toThrow(
      /Bad credentials/
    )
  })

  it("base64 round-trips non-Latin text", () => {
    const s = "Liu Cixin 刘慈欣 — “quotes” ✓"
    expect(decodeBase64Utf8(encodeBase64Utf8(s))).toBe(s)
  })
})
