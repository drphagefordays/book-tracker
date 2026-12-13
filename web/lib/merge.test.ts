import { describe, expect, it } from "vitest"
import fs from "node:fs"
import path from "node:path"
import type { Author, AuthorsData, BookRecord, BooksData, FeedbackEntry, TasteData } from "./types"
import {
  BOOK_FIELD_OWNER,
  bookMatchKeys,
  dedupeBooks,
  feedbackKey,
  mergeAuthorList,
  mergeBook,
  mergeBookList,
  mergeFeedbackHistory,
  mergeProfileData,
  mergeTaste,
  normalizeIsbn13,
  rebaseAfterSync,
  sameBook,
  sameContent,
} from "./merge"

const data = (f: string) => JSON.parse(fs.readFileSync(path.join(__dirname, "../../data/fixtures/snapshot", f), "utf-8"))

const book = (o: Partial<BookRecord>): BookRecord => ({
  id: "ann-leckie-x",
  author: "Ann Leckie",
  title: "X",
  release_date: "2027-01-01",
  ...o,
})

describe("ids", () => {
  it("normalizes ISBN-10 and ISBN-13", () => {
    expect(normalizeIsbn13("978-0-316-57533-1")).toBe("9780316575331")
    // Dune ISBN-10 0441013597 → 9780441013593
    expect(normalizeIsbn13("0441013597")).toBe("9780441013593")
    expect(normalizeIsbn13("123")).toBeUndefined()
  })
  it("orders keys isbn13 → ol_work → wikidata → slug → id", () => {
    const keys = bookMatchKeys(book({ isbn13: "9780316575331", ol_work: "ol1w", wikidata: "q5" }))
    expect(keys).toEqual(["isbn:9780316575331", "ol:OL1W", "wd:Q5", "slug:ann-leckie-x", "id:ann-leckie-x"])
  })
  it("reads the legacy isbn field", () => {
    expect(bookMatchKeys({ ...book({}), isbn: "9780316575331" } as BookRecord)[0]).toBe("isbn:9780316575331")
  })
  it("matches across differently spelled ids", () => {
    const a = book({ id: "local-1", title: "Translation State", isbn13: "9780316289719" })
    const b = book({ id: "remote-9", title: "Translation State (UK)", isbn13: "978-0316289719" })
    expect(sameBook(a, b)).toBe(true)
    expect(sameBook(book({ title: "A" }), book({ id: "z", title: "a!" }))).toBe(true) // same slug
    expect(sameBook(book({ id: "a", title: "A" }), book({ id: "b", title: "B" }))).toBe(false)
  })
  it("dedupes within a list, first wins and gaps are filled", () => {
    const out = dedupeBooks([book({ id: "a", ol_work: "OL1W" }), book({ id: "b", title: "Other", ol_work: "OL1W", cover_url: "c" })])
    expect(out).toHaveLength(1)
    expect(out[0].id).toBe("a")
    expect(out[0].cover_url).toBe("c")
  })
})

describe("book merge (B2)", () => {
  it("classifies every BookRecord field", () => {
    expect(BOOK_FIELD_OWNER.release_date).toBe("catalog")
    expect(BOOK_FIELD_OWNER.rating).toBe("user")
    expect(BOOK_FIELD_OWNER.pages).toBe("user")
  })
  it("remote catalog fields win, local user fields win", () => {
    const local = book({ release_date: "2027-01-01", tags: ["old"], cover_url: "bad.jpg", rating: 5, user_signal: "liked", pages: 412 })
    const remote = book({
      release_date: "2027-03-01",
      release_history: [{ date: "2027-01-01", changed_on: "2026-12-10" }],
      tags: ["space-opera"],
      pages: 400,
      rating: 2,
    })
    const m = mergeBook(local, remote)
    expect(m.release_date).toBe("2027-03-01")
    expect(m.release_history).toHaveLength(1)
    expect(m.tags).toEqual(["space-opera"])
    expect(m.cover_url).toBeUndefined() // scan removed it
    expect(m.rating).toBe(5)
    expect(m.user_signal).toBe("liked")
    expect(m.pages).toBe(412)
  })
  it("takes remote user fields the local copy lacks, and keeps the local id", () => {
    const m = mergeBook(book({ id: "mine" }), book({ id: "theirs", rating: 4, pages: 300 }))
    expect(m).toMatchObject({ id: "mine", rating: 4, pages: 300 })
  })
  it("a hand-logged book keeps its own metadata where the catalog is silent", () => {
    const m = mergeBook(book({ is_cataloged: true, synopsis: "mine", tags: ["a"] }), book({ tags: ["b"] }))
    expect(m).toMatchObject({ is_cataloged: true, synopsis: "mine", tags: ["b"] })
  })
  it("adds scanner books, keeps logged or touched local-only books, drops pruned ones", () => {
    const local = [
      book({ id: "stale", title: "Stale" }),
      book({ id: "logged", title: "Logged", is_cataloged: true }),
      book({ id: "rated", title: "Rated", rating: 3 }),
      book({ id: "shared", title: "Shared", rating: 4 }),
    ]
    const remote = [book({ id: "shared", title: "Shared", status: "Date Updated" }), book({ id: "new", title: "New" })]
    const out = mergeBookList(local, remote)
    expect(out.map((b) => b.id)).toEqual(["shared", "new", "logged", "rated"])
    expect(out[0]).toMatchObject({ rating: 4, status: "Date Updated" })
    expect(mergeBookList(local, remote, { addNew: false }).map((b) => b.id)).toEqual(["shared", "logged", "rated"])
  })
  it("never maps two remote books onto one local book", () => {
    const out = mergeBookList([book({ id: "a", ol_work: "OL1W" })], [book({ id: "a1", title: "P", ol_work: "OL1W" }), book({ id: "a", title: "Q" })])
    expect(out.map((b) => b.id)).toEqual(["a1", "a"])
    expect(out[0].title).toBe("P")
  })
  it("is idempotent", () => {
    const local = [book({ id: "s", title: "S", rating: 4 })]
    const remote = [book({ id: "s", title: "S", release_date: "2027-05-05" }), book({ id: "n", title: "N" })]
    const once = mergeBookList(local, remote)
    expect(mergeBookList(once, remote)).toEqual(once)
  })
})

describe("author merge", () => {
  const a = (o: Partial<Author>): Author => ({ id: "ann-leckie", name: "Ann Leckie", tier: "watchlist", affinity: 3, tags: ["x"], ...o })
  it("remote catalog fields + local tier/affinity/aliases", () => {
    const out = mergeAuthorList(
      [a({ tier: "core", affinity: 5, aliases: ["A. Leckie"], tags: ["stale"] }), a({ id: "mine", name: "Mine" })],
      [a({ tags: ["space-opera"], wikidata: "Q1", aliases: ["Leckie"] }), a({ id: "new", name: "New" })]
    )
    expect(out[0]).toMatchObject({ tier: "core", affinity: 5, tags: ["space-opera"], wikidata: "Q1" })
    expect(out[0].aliases).toEqual(["A. Leckie", "Leckie"])
    expect(out.map((x) => x.id)).toEqual(["ann-leckie", "new", "mine"])
  })
  it("matches by alias", () => {
    const out = mergeAuthorList([a({ id: "cixin-liu", name: "Cixin Liu", aliases: ["Liu Cixin"] })], [a({ id: "liu-cixin", name: "Liu Cixin" })])
    expect(out).toHaveLength(1)
    expect(out[0].id).toBe("cixin-liu")
  })
})

describe("taste merge", () => {
  const taste = data("taste.json") as TasteData
  const fb = (o: Partial<FeedbackEntry>): FeedbackEntry => ({ date: "2026-12-10", action: "boost", target: "X", ...o })
  it("keys feedback stably", () => {
    expect(feedbackKey(fb({ book_id: "x" }))).toBe("2026-12-10|boost|X|x|")
    expect(feedbackKey(fb({ action: "matchup", pair: { a: { title: "A" }, b: { title: "B", book_id: "b" }, winner: "a" } }))).toBe(
      "2026-12-10|matchup|X||A~b~a"
    )
    // Theme decisions (F4): two same-day renames to different labels stay two events.
    const ren = (label: string) => fb({ action: "theme-rename", target: "s", theme: { decision: "rename", key: "s", label } })
    expect(feedbackKey(ren("A"))).toBe("2026-12-10|theme-rename|s|||rename~A~~")
    expect(feedbackKey(ren("A"))).not.toBe(feedbackKey(ren("B")))
  })
  it("unions the log as a multiset, newest first", () => {
    const m = fb({ action: "matchup", target: "A" })
    const local = [fb({ date: "2026-12-11" }), m, m]
    const remote = [m, fb({ date: "2026-12-09", action: "scan" }), fb({ date: "2026-12-12", action: "rate" })]
    const out = mergeFeedbackHistory(local, remote)
    expect(out.map((f) => `${f.date}:${f.action}`)).toEqual([
      "2026-12-12:rate",
      "2026-12-11:boost",
      "2026-12-10:matchup",
      "2026-12-10:matchup",
      "2026-12-09:scan",
    ])
    expect(mergeFeedbackHistory(out, remote)).toEqual(out)
  })
  it("keeps the local prior and adds remote-only keys", () => {
    const local: TasteData = {
      ...taste,
      email_threshold: 70,
      tag_weights: { "hard-sf": { label: "Hard", weight: 2 } },
      discovery_focus: ["cosmology"],
    }
    const remote: TasteData = { ...taste, tag_weights: { ...taste.tag_weights, "new-tag": { label: "New", weight: 1 } } }
    const out = mergeTaste(local, remote)
    expect(out.email_threshold).toBe(70)
    expect(out.tag_weights["hard-sf"].weight).toBe(2)
    expect(out.tag_weights["new-tag"]).toBeDefined()
    expect(out.discovery_focus).toEqual(["cosmology"])
  })
})

describe("profile merge on the real data", () => {
  const authorsData = data("authors.json") as AuthorsData
  const tasteData = data("taste.json") as TasteData
  const booksData = data("books.json") as BooksData
  it("merging the build data with itself changes nothing", () => {
    const snap = { authorsData, tasteData, booksData }
    expect(sameContent(mergeProfileData(snap, snap), snap)).toBe(true)
  })
  it("a stale local snapshot sees the scanner's date change and keeps its rating", () => {
    const target = booksData.books[1]
    const stale: BooksData = {
      ...booksData,
      books: booksData.books.map((b) => (b.id === target.id ? { ...b, release_date: "2026-01-01", rating: 5 } : b)),
    }
    const out = mergeProfileData({ authorsData, tasteData, booksData: stale }, { authorsData, tasteData, booksData })
    const m = out.booksData.books.find((b) => b.id === target.id)!
    expect(m.release_date).toBe(target.release_date)
    expect(m.rating).toBe(5)
  })
})

/** A reader-cleared field. `null` until types.ts makes user fields nullable (plan I2). */
const CLEARED = null as unknown as undefined

describe("cleared user fields stay cleared (A3)", () => {
  const authorsData = data("authors.json") as AuthorsData
  const tasteData = data("taste.json") as TasteData
  const booksData = data("books.json") as BooksData
  it("mergeBook keeps a local null over a remote value", () => {
    const m = mergeBook(book({ rating: CLEARED, dnf_date: CLEARED, user_signal: null }), book({ rating: 4, dnf_date: "2026-01-01", user_signal: "liked" }))
    expect(m.rating).toBeNull()
    expect(m.dnf_date).toBeNull()
    expect(m.user_signal).toBeNull()
  })
  it("clear → save to localStorage → load with a remote rating → still cleared", async () => {
    const { parseSnapshot } = await import("./schema")
    const target = booksData.books[0]
    const remote = { ...booksData, books: booksData.books.map((b) => (b.id === target.id ? { ...b, rating: 4, read_date: "2026-11-01" } : b)) }
    const local = { ...booksData, books: booksData.books.map((b) => (b.id === target.id ? { ...b, rating: CLEARED, read_date: CLEARED } : b)) }
    const saved = JSON.stringify({ authorsData, tasteData, booksData: local })
    const { snapshot } = parseSnapshot(JSON.parse(saved))
    const out = mergeProfileData(snapshot!, { authorsData, tasteData, booksData: remote }, { addNew: true })
    const m = out.booksData.books.find((b) => b.id === target.id)!
    expect(m.rating).toBeNull()
    expect(m.read_date).toBeNull()
    // and stays so on the next merge (idempotent)
    expect(mergeProfileData(out, { authorsData, tasteData, booksData: remote }).booksData.books.find((b) => b.id === target.id)!.rating).toBeNull()
  })
  it("an undefined (not null) clear still loses to the remote: why signals must write null", () => {
    expect(mergeBook(book({ rating: undefined }), book({ rating: 4 })).rating).toBe(4)
  })
})

describe("rebaseAfterSync (A6)", () => {
  const authorsData = data("authors.json") as AuthorsData
  const tasteData = data("taste.json") as TasteData
  const booksData = data("books.json") as BooksData
  const model = { features: ["bias"], mean: [0.2], cov: [[1]], rating_mean: 3.8, as_of: "2026-12-12", events: 1 }
  it("an action taken between the snapshot and the sync result survives", () => {
    const [b0, b1] = booksData.books
    // Snapshot sent to sync: b0 rated.
    const snapshot = {
      authorsData,
      tasteData: { ...tasteData, feedback_history: [{ date: "2026-12-12", action: "rate", target: b0.title, book_id: b0.id }, ...tasteData.feedback_history] },
      booksData: { ...booksData, books: booksData.books.map((b) => (b.id === b0.id ? { ...b, rating: 4 } : b)) },
    }
    // What GitHub now holds: the snapshot + a scanner change to b1's date + the fresh model.
    const merged = {
      authorsData,
      tasteData: { ...snapshot.tasteData, model },
      booksData: { ...snapshot.booksData, books: snapshot.booksData.books.map((b) => (b.id === b1.id ? { ...b, release_date: "2027-09-09" } : b)) },
    }
    // Meanwhile the reader dismissed b1, cleared b0's rating, and moved an author.
    const latest = {
      authorsData: { ...authorsData, authors: authorsData.authors.map((a, i) => (i === 0 ? { ...a, tier: "muted" as const } : a)) },
      tasteData: { ...snapshot.tasteData, feedback_history: [{ date: "2026-12-12", action: "dismiss", target: b1.title, book_id: b1.id }, ...snapshot.tasteData.feedback_history] },
      booksData: {
        ...snapshot.booksData,
        books: snapshot.booksData.books.map((b) => (b.id === b1.id ? { ...b, user_signal: "dismissed" as const } : b.id === b0.id ? { ...b, rating: CLEARED } : b)),
      },
    }
    const out = rebaseAfterSync(latest, merged)
    const get = (id: string) => out.booksData.books.find((b) => b.id === id)!
    expect(get(b1.id).user_signal).toBe("dismissed") // action during sync kept
    expect(get(b1.id).release_date).toBe("2027-09-09") // catalog from the sync result
    expect(get(b0.id).rating).toBeNull() // clear during sync kept
    expect(out.authorsData.authors[0].tier).toBe("muted")
    expect(out.tasteData.feedback_history.filter((f) => f.action === "rate")).toHaveLength(1) // not doubled
    expect(out.tasteData.feedback_history[0]).toMatchObject({ action: "dismiss" })
    expect(out.tasteData.model).toEqual(model) // the posterior this sync wrote
    expect(sameContent(out, merged)).toBe(false) // so the app must not mark it synced
  })
  it("with no action during the sync it equals the sync result (can be stored as synced)", () => {
    const snap = { authorsData, tasteData, booksData }
    const merged = { ...snap, tasteData: { ...tasteData, model } }
    expect(sameContent(rebaseAfterSync(snap, merged), merged)).toBe(true)
  })
})
