import { describe, expect, it } from "vitest"
import fs from "node:fs"
import path from "node:path"
import type { Author, BookRecord, TasteData } from "./types"
import { buildModel } from "./model"
import {
  AUTHOR_GOAL_MIN,
  bookEngagementPrompt,
  computeAuthorEngagement,
  expandAuthorFromBook,
  pickExpansionTargetTags,
  seedTasteFromRoster,
  suggestExpansionAuthors,
} from "./expansion"

const readTaste = (): TasteData =>
  JSON.parse(fs.readFileSync(path.join(__dirname, "../../data/taste.json"), "utf-8")) as TasteData

describe("expansion engine & roster prior seeding", () => {
  it("exports a soft minimum goal of 20 authors", () => {
    expect(AUTHOR_GOAL_MIN).toBe(20)
  })

  it("seedTasteFromRoster gently shifts tag weights toward chosen roster without mutating input", () => {
    const baseTaste = readTaste()
    const tagKeys = Object.keys(baseTaste.tag_weights)
    const favTag = tagKeys[0]
    const otherTag = tagKeys[1]

    // Reset weights to neutral 1.0 to test direction cleanly
    const neutralTaste: TasteData = {
      ...baseTaste,
      tag_weights: Object.fromEntries(
        tagKeys.map((k) => [k, { ...baseTaste.tag_weights[k], weight: 1.0 }])
      ),
      feedback_history: [],
    }
    const picked: Author[] = Array.from({ length: 6 }, (_, i) => ({
      id: `picked-${i}`,
      name: `Picked Author ${i}`,
      tier: "core",
      affinity: 5,
      tags: [favTag],
    }))

    const seeded = seedTasteFromRoster(neutralTaste, picked)
    expect(neutralTaste.tag_weights[favTag].weight).toBe(1.0)
    expect(seeded.tag_weights[favTag].weight).toBeGreaterThan(1.0)
    expect(seeded.tag_weights[favTag].weight).toBeLessThanOrEqual(1.85)
    expect(seeded.tag_weights[otherTag].weight).toBeLessThan(seeded.tag_weights[favTag].weight)
  })

  it("suggestExpansionAuthors returns opt-in bridge + frontier suggestions and excludes tracked, muted, and dismissed authors", () => {
    const baseTaste = readTaste()
    const tagKeys = Object.keys(baseTaste.tag_weights)
    const [t0, t1, t2, t3] = tagKeys

    const roster: Author[] = [
      { id: "anchor-a", name: "Anchor Alpha", tier: "core", affinity: 5, tags: [t0, t1], similar_to: ["bridge-one"] },
      { id: "anchor-b", name: "Anchor Beta", tier: "core", affinity: 5, tags: [t0] },
      { id: "muted-one", name: "Muted Voice", tier: "muted", affinity: 1, tags: [t0, t2] },
    ]

    const model = buildModel({
      books: [],
      authors: roster,
      taste: baseTaste,
      awardBoostOf: () => "",
      today: "2026-12-13",
    })

    const targetTags = pickExpansionTargetTags({ model, authors: roster, taste: baseTaste })
    expect(targetTags.length).toBeGreaterThan(0)

    const suggestions = suggestExpansionAuthors({
      model,
      authors: roster,
      books: [],
      taste: baseTaste,
      candidatePool: [
        { id: "anchor-a", name: "Anchor Alpha", tags: [t0, t1] },
        { id: "muted-one", name: "Muted Voice", tags: [t0, t2] },
        { id: "dismissed-one", name: "Dismissed Voice", tags: [t0, t1] },
        { id: "bridge-one", name: "Bridge Author", tags: [t0, t1], notableWork: "Bridge Novel" },
        { id: "frontier-one", name: "Frontier Author", tags: [t2, t3], notableWork: "Frontier Novel" },
        { id: "frontier-two", name: "Second Frontier", tags: [t1, t3], notableWork: "Another Novel" },
      ],
      dismissedIds: new Set(["dismissed-one"]),
      limit: 4,
    })

    const ids = suggestions.map((s) => s.id)
    expect(ids).not.toContain("anchor-a")
    expect(ids).not.toContain("muted-one")
    expect(ids).not.toContain("dismissed-one")
    expect(ids).toContain("bridge-one")
    expect(ids).toContain("frontier-one")
    expect(suggestions.every((s) => s.reason.length > 0)).toBe(true)
    const bridge = suggestions.find((s) => s.id === "bridge-one")!
    expect(bridge.kind).toBe("bridge")
    expect(bridge.reason).toContain("Anchor Alpha")
  })

  it("scores suggestions by the model (Bayes-UCB): a genre you've rated down ranks below one you've rated up (plan J4)", () => {
    const baseTaste = readTaste()
    const [up, down] = Object.keys(baseTaste.tag_weights)
    const rated = (id: string, tag: string, rating: number) => ({
      id,
      title: id,
      author: `Rated ${id}`,
      release_date: "2026-01-01",
      tags: [tag],
      reading_status: "read" as const,
      rating,
    })
    const books = [rated("u1", up, 5), rated("u2", up, 5), rated("d1", down, 1.5), rated("d2", down, 1.5)]
    const model = buildModel({ books, authors: [], taste: baseTaste, awardBoostOf: () => "", today: "2026-12-13" })
    const out = suggestExpansionAuthors({
      model,
      authors: [],
      books,
      taste: baseTaste,
      candidatePool: [
        { id: "likes-down", name: "Down Genre", tags: [down] },
        { id: "likes-up", name: "Up Genre", tags: [up] },
      ],
      limit: 2,
    })
    const score = (id: string) => out.find((s) => s.id === id)!.score
    expect(score("likes-up")).toBeGreaterThan(score("likes-down"))
  })

  it("labels bridges from the model: a well-rated tag plus a tag with < 3 ratings (plan J9)", () => {
    const baseTaste = readTaste()
    const [liked, fresh, other] = Object.keys(baseTaste.tag_weights)
    const rated = (id: string, rating: number) => ({
      id,
      title: id,
      author: `Rated ${id}`,
      release_date: "2026-01-01",
      tags: [liked],
      reading_status: "read" as const,
      rating,
    })
    const books = [rated("a", 5), rated("b", 5), rated("c", 4.5), rated("d", 5)]
    const model = buildModel({ books, authors: [], taste: baseTaste, awardBoostOf: () => "", today: "2026-12-13" })
    const out = suggestExpansionAuthors({
      model,
      authors: [],
      books,
      taste: baseTaste,
      candidatePool: [
        { id: "span", name: "Span Author", tags: [liked, fresh] },
        { id: "only-new", name: "New Author", tags: [other] },
      ],
      limit: 2,
    })
    const span = out.find((s) => s.id === "span")!
    expect(span.kind).toBe("bridge")
    expect(span.frontierTag).toBe(fresh)
    const lone = out.find((s) => s.id === "only-new")!
    expect(lone.kind).toBe("frontier")
    expect(lone.frontierTag).toBe(other)
  })

  it("expandAuthorFromBook auto-adds new authors when electing books, promotes watchlist->core on 4.5★ or 2nd read, and respects muted authors", () => {
    const taste = readTaste()
    const baseState = {
      authorsData: {
        schema_version: 1,
        updated_at: "2026-12-13T00:00:00.000Z",
        authors: [
          { id: "muted-author", name: "Muted Writer", tier: "muted" as const, affinity: 1, tags: [] },
        ],
      },
      booksData: {
        schema_version: 1,
        updated_at: "2026-12-13T00:00:00.000Z",
        books: [] as BookRecord[],
      },
      tasteData: taste,
    }

    const book1: BookRecord = {
      id: "new-book-1",
      title: "Orbital Gardens",
      author: "Susanna Clarke",
      author_id: "susanna-clarke",
      release_date: "2026-06-01",
      tags: [Object.keys(taste.tag_weights)[0]],
      reading_status: "want",
    }

    // 1. Electing a new author's book -> Want to Read adds them to Watchlist
    const r1 = expandAuthorFromBook(
      { ...baseState, booksData: { ...baseState.booksData, books: [book1] } },
      { book: book1, reason: "want", todayIso: "2026-12-13" }
    )
    expect(r1.action).toBe("added")
    expect(r1.author?.name).toBe("Susanna Clarke")
    expect(r1.author?.tier).toBe("watchlist")

    // 2. Rating >= 4.5★ promotes Watchlist -> Core automatically
    const r2 = expandAuthorFromBook(r1.state, {
      book: { ...book1, rating: 5, reading_status: "read" },
      reason: "rate",
      rating: 5,
      todayIso: "2026-12-13",
    })
    expect(r2.action).toBe("promoted")
    expect(r2.author?.tier).toBe("core")

    // 3. Low rating (< 3.5★) for an unknown author does NOT auto-add them
    const lowBook: BookRecord = {
      id: "low-book",
      title: "Dull Nebula",
      author: "Forgettable Writer",
      release_date: "2026-01-01",
      tags: [],
      rating: 2,
    }
    const rLow = expandAuthorFromBook(r2.state, {
      book: lowBook,
      reason: "rate",
      rating: 2,
      todayIso: "2026-12-13",
    })
    expect(rLow.action).toBe("none")

    // 4. Explicitly muted author is never auto-unmuted
    const mutedBook: BookRecord = {
      id: "muted-book",
      title: "Silent Orbit",
      author: "Muted Writer",
      author_id: "muted-author",
      release_date: "2026-01-01",
      tags: [],
    }
    const rMuted = expandAuthorFromBook(r2.state, {
      book: mutedBook,
      reason: "want",
      todayIso: "2026-12-13",
    })
    expect(rMuted.action).toBe("none")
    expect(rMuted.state.authorsData.authors.find((a) => a.id === "muted-author")?.tier).toBe("muted")
  })

  it("computeAuthorEngagement and bookEngagementPrompt track bond depth and next engagement steps", () => {
    const authors: Author[] = [
      { id: "a1", name: "Patron Author", tier: "core", affinity: 5, tags: [] },
      { id: "a2", name: "Fresh Voice", tier: "watchlist", affinity: 4, tags: [] },
    ]
    const books: BookRecord[] = [
      {
        id: "b1",
        title: "Book One",
        author: "Patron Author",
        author_id: "a1",
        release_date: "2025-01-01",
        tags: [],
        reading_status: "read",
        rating: 5,
        user_note: "Remarkable worldbuilding and deeply moving character study.",
      },
      {
        id: "b2",
        title: "Book Two",
        author: "Patron Author",
        author_id: "a1",
        release_date: "2026-01-01",
        tags: [],
        reading_status: "read",
        rating: 4.5,
      },
      {
        id: "b3",
        title: "Book Three",
        author: "Fresh Voice",
        author_id: "a2",
        release_date: "2026-08-01",
        tags: [],
        reading_status: "want",
      },
    ]

    const map = computeAuthorEngagement(authors, books)
    expect(map.get("a1")?.bond).toBe("patron")
    expect(map.get("a1")?.devoted).toBe(true)
    expect(map.get("a1")?.avgRating).toBe(4.8)
    expect(map.get("a2")?.bond).toBe("queued")
    expect(map.get("a2")?.engaged).toBe(true)

    expect(bookEngagementPrompt(books[0], undefined, "TP").kind).toBe("complete")
    expect(bookEngagementPrompt(books[1], undefined, "TP").kind).toBe("review")
    expect(bookEngagementPrompt(books[2], undefined, "TP").kind).toBe("start")
  })
})
