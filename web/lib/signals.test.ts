import { describe, expect, it } from "vitest"
import fs from "node:fs"
import path from "node:path"
import type { AuthorsData, BooksData, TasteData } from "./types"
import { awardInfo } from "./honors"
import { TAG_SCALE, buildModel, predict, tagWeightView } from "./model"
import {
  type SignalState,
  recordAddAuthor,
  recordAlreadyRead,
  recordBoost,
  recordDismiss,
  recordDnf,
  recordLog,
  recordMatchup,
  recordMoveAuthor,
  recordRating,
  recordTriage,
  ratingPull,
} from "./signals"

// Fixed dates: nothing here depends on the clock.
const TODAY = "2026-12-12"
const read = <T,>(f: string): T =>
  JSON.parse(fs.readFileSync(path.join(__dirname, "../../data", f), "utf-8")) as T

function fresh(): SignalState {
  return {
    booksData: read<BooksData>("books.json"),
    authorsData: read<AuthorsData>("authors.json"),
    tasteData: read<TasteData>("taste.json"),
  }
}

const S0 = fresh()
const books = S0.booksData.books
// A target and a sibling by a different author sharing its most defining tag.
const target = books.find((b) => b.id === "alastair-reynolds-merlins-way")!
const sibling = books.find((b) => b.id === "stephen-baxter-galaxy-engines")!

function pLikeOf(s: SignalState, bookId: string): number {
  const m = buildModel({
    books: s.booksData.books,
    authors: s.authorsData.authors,
    taste: s.tasteData,
    awardBoostOf: (k) => awardInfo(k).boost,
    today: TODAY,
  })
  return predict(m.post, m.vectors.get(bookId)!).pLike
}

function expectCommon(s: SignalState, r: ReturnType<typeof recordBoost>) {
  // Never touches the slider prior, logs newest first, undo is the exact input.
  expect(r.state.tasteData.tag_weights).toEqual(s.tasteData.tag_weights)
  expect(r.state.tasteData.feedback_history[0]).toEqual(r.entry)
  expect(r.state.tasteData.feedback_history.slice(1)).toEqual(s.tasteData.feedback_history)
  expect(r.undo).toBe(s)
  expect(r.entry?.deltas).toBeUndefined()
  expect(r.entry?.date).toBe(TODAY)
}

describe("book signals: state, entry, undo", () => {
  it("boost toggles liked and logs boost / unboost with book_id", () => {
    const s = fresh()
    const on = recordBoost(s, { bookId: target.id }, TODAY)
    expectCommon(s, on)
    expect(on.state.booksData.books.find((b) => b.id === target.id)!.user_signal).toBe("liked")
    expect(on.entry).toMatchObject({ action: "boost", book_id: target.id, target: target.title })
    const off = recordBoost(on.state, { bookId: target.id }, TODAY)
    expect(off.state.booksData.books.find((b) => b.id === target.id)!.user_signal).toBeNull()
    expect(off.entry!.action).toBe("unboost")
    expect(off.undo).toBe(on.state)
  })

  it("dismiss sets dismissed; undo restores the exact state", () => {
    const s = fresh()
    const r = recordDismiss(s, { bookId: target.id }, TODAY)
    expectCommon(s, r)
    expect(r.state.booksData.books.find((b) => b.id === target.id)!.user_signal).toBe("dismissed")
    expect(r.entry).toMatchObject({ action: "dismiss", book_id: target.id })
    expect(r.undo).toEqual(fresh())
  })

  it("triage maps must/radar/pass to liked/seen/dismissed and logs every choice", () => {
    for (const [choice, signal] of [
      ["must", "liked"],
      ["radar", "seen"],
      ["pass", "dismissed"],
    ] as const) {
      const s = fresh()
      const r = recordTriage(s, { bookId: target.id, choice }, TODAY)
      expectCommon(s, r)
      expect(r.state.booksData.books.find((b) => b.id === target.id)!.user_signal).toBe(signal)
      expect(r.entry).toMatchObject({ action: `calibrate-${choice}`, book_id: target.id })
    }
  })

  it("already-read marks read, keeps an existing signal, logs mark-read", () => {
    const s = fresh()
    const r = recordAlreadyRead(s, { bookId: target.id }, TODAY)
    expectCommon(s, r)
    const b = r.state.booksData.books.find((x) => x.id === target.id)!
    expect(b).toMatchObject({ reading_status: "read", read_date: TODAY, user_signal: "seen" })
    expect(r.entry).toMatchObject({ action: "mark-read", book_id: target.id })
  })

  it("A/B pick records the pair (book_id or archetype tags) and changes no book", () => {
    const s = fresh()
    const r = recordMatchup(
      s,
      {
        a: { title: "Hard SF archetype", tags: ["hard-sf", "cosmology"] },
        b: { title: sibling.title, book_id: sibling.id },
        winner: "b",
      },
      TODAY
    )
    expectCommon(s, r)
    expect(r.state.booksData).toBe(s.booksData)
    expect(r.entry).toMatchObject({
      action: "matchup",
      target: sibling.title,
      pair: {
        a: { title: "Hard SF archetype", tags: ["hard-sf", "cosmology"] },
        b: { title: sibling.title, book_id: sibling.id },
        winner: "b",
      },
    })
  })

  it("DNF records page progress; leaving DNF clears the date; same status is a no-op", () => {
    const s = fresh()
    const withPages = {
      ...s,
      booksData: {
        ...s.booksData,
        books: s.booksData.books.map((b) => (b.id === target.id ? { ...b, pages: 400, reading_status: "reading" as const } : b)),
      },
    }
    const r = recordDnf(withPages, { bookId: target.id, status: "dnf", page: 100 }, TODAY)
    expectCommon(withPages, r)
    const b = r.state.booksData.books.find((x) => x.id === target.id)!
    expect(b).toMatchObject({ reading_status: "dnf", dnf_date: TODAY, current_page: 100 })
    expect(r.entry!.action).toBe("dnf")
    expect(r.entry!.note).toContain("p. 100 of 400 (25%)")
    // Page past the end is clamped to the page count.
    const over = recordDnf(withPages, { bookId: target.id, status: "dnf", page: 999 }, TODAY)
    expect(over.state.booksData.books.find((x) => x.id === target.id)!.current_page).toBe(400)

    const back = recordDnf(r.state, { bookId: target.id, status: "reading" }, "2026-12-13")
    const bb = back.state.booksData.books.find((x) => x.id === target.id)!
    expect(bb.reading_status).toBe("reading")
    expect(bb.dnf_date).toBeUndefined()
    expect(back.entry!.action).toBe("un-dnf")

    const same = recordDnf(r.state, { bookId: target.id, status: "dnf" }, TODAY)
    expect(same.entry).toBeNull()
    expect(same.state).toBe(r.state)
  })

  it("rating sets read state; re-rating replaces the rating and the same-day entry", () => {
    const s = fresh()
    const r1 = recordRating(s, { bookId: target.id, rating: 5 }, TODAY)
    expectCommon(s, r1)
    expect(r1.state.booksData.books.find((b) => b.id === target.id)).toMatchObject({
      rating: 5,
      reading_status: "read",
      read_date: TODAY,
    })
    const r2 = recordRating(r1.state, { bookId: target.id, rating: 2 }, TODAY)
    expect(r2.state.booksData.books.find((b) => b.id === target.id)!.rating).toBe(2)
    expect(r2.state.tasteData.feedback_history.filter((f) => f.book_id === target.id)).toHaveLength(1)
    expect(r2.state.tasteData.feedback_history[0].note).toContain("2.0★")
    expect(r2.undo).toBe(r1.state)
    // Ratings snap to half stars; repeating the same rating is a no-op.
    expect(recordRating(r2.state, { bookId: target.id, rating: 2 }, TODAY).entry).toBeNull()
    const r3 = recordRating(r2.state, { bookId: target.id, rating: 3.3 }, TODAY)
    expect(r3.state.booksData.books.find((b) => b.id === target.id)!.rating).toBe(3.5)
  })

  it("re-rating does not stack in the model: 5★ then 1★ equals 1★ alone", () => {
    const s = fresh()
    const via = recordRating(recordRating(s, { bookId: target.id, rating: 5 }, TODAY).state, { bookId: target.id, rating: 1 }, TODAY)
    const direct = recordRating(s, { bookId: target.id, rating: 1 }, TODAY)
    expect(pLikeOf(via.state, sibling.id)).toBeCloseTo(pLikeOf(direct.state, sibling.id), 12)
  })

  it("catalog log adds a new book or updates an existing one", () => {
    const s = fresh()
    const input = {
      title: "Blindsight",
      author: "Peter Watts",
      reading_status: "read" as const,
      rating: 4.5,
      tags: ["hard-sf", "first-contact"],
      user_note: "",
    }
    const r = recordLog(s, input, TODAY)
    expectCommon(s, r)
    const added = r.state.booksData.books[0]
    expect(added).toMatchObject({
      id: "peter-watts-blindsight",
      author_id: "peter-watts",
      rating: 4.5,
      tags: ["hard-sf", "first-contact"],
      read_date: TODAY,
      is_cataloged: true,
    })
    expect(r.entry).toMatchObject({ action: "catalog", book_id: "peter-watts-blindsight" })
    const again = recordLog(r.state, { ...input, rating: 3, tags: [] }, TODAY)
    expect(again.state.booksData.books).toHaveLength(r.state.booksData.books.length)
    expect(again.state.booksData.books[0]).toMatchObject({ rating: 3, tags: ["hard-sf", "first-contact"] })
  })

  it("unknown book ids are no-ops", () => {
    const s = fresh()
    for (const r of [
      recordBoost(s, { bookId: "nope" }, TODAY),
      recordDismiss(s, { bookId: "nope" }, TODAY),
      recordRating(s, { bookId: "nope", rating: 4 }, TODAY),
    ]) {
      expect(r.entry).toBeNull()
      expect(r.state).toBe(s)
      expect(r.undo).toBeUndefined()
    }
  })
})

describe("author signals", () => {
  it("B7: adding an author never invents tags", () => {
    const s = fresh()
    const r = recordAddAuthor(s, { name: "Aliette de Bodard", tier: "watchlist" }, TODAY)
    expectCommon(s, r)
    const a = r.state.authorsData.authors.at(-1)!
    expect(a).toMatchObject({ id: "aliette-de-bodard", tier: "watchlist", affinity: 4, tags: [] })
    expect(r.entry).toMatchObject({ action: "author-add", target: "Aliette de Bodard" })
    const tagged = recordAddAuthor(s, { name: "Aliette de Bodard", tier: "core", tags: ["post-human-ai"] }, TODAY)
    expect(tagged.state.authorsData.authors.at(-1)!.tags).toEqual(["post-human-ai"])
    // Already in the roster.
    expect(recordAddAuthor(r.state, { name: "Aliette de Bodard", tier: "core" }, TODAY).entry).toBeNull()
  })

  it("moving an author changes tier and affinity only, never tag weights", () => {
    const s = fresh()
    const author = s.authorsData.authors.find((a) => a.id === "peter-watts")!
    const r = recordMoveAuthor(s, { authorId: author.id, tier: "core" }, TODAY)
    expectCommon(s, r)
    expect(r.state.authorsData.authors.find((a) => a.id === author.id)).toMatchObject({ tier: "core", affinity: 5 })
    expect(r.entry).toMatchObject({ action: "author-move", target: author.name })
    expect(recordMoveAuthor(r.state, { authorId: author.id, tier: "core" }, TODAY).entry).toBeNull()
    const muted = recordMoveAuthor(s, { authorId: author.id, tier: "muted" }, TODAY)
    expect(muted.state.authorsData.authors.find((a) => a.id === author.id)!.affinity).toBe(1)
  })
})

describe("model predictions move the expected way after each signal", () => {
  const base = pLikeOf(S0, sibling.id)
  const after = (r: { state: SignalState }) => pLikeOf(r.state, sibling.id)
  const reading = {
    ...S0,
    booksData: {
      ...S0.booksData,
      books: S0.booksData.books.map((b) => (b.id === target.id ? { ...b, pages: 400, reading_status: "reading" as const } : b)),
    },
  }

  it("5★ raises a sibling, 1★ lowers it", () => {
    expect(after(recordRating(S0, { bookId: target.id, rating: 5 }, TODAY))).toBeGreaterThan(base)
    expect(after(recordRating(S0, { bookId: target.id, rating: 1 }, TODAY))).toBeLessThan(base)
  })

  it("boost and must raise it; dismiss and pass lower it", () => {
    expect(after(recordBoost(S0, { bookId: target.id }, TODAY))).toBeGreaterThan(base)
    expect(after(recordTriage(S0, { bookId: target.id, choice: "must" }, TODAY))).toBeGreaterThan(base)
    expect(after(recordDismiss(S0, { bookId: target.id }, TODAY))).toBeLessThan(base)
    expect(after(recordTriage(S0, { bookId: target.id, choice: "pass" }, TODAY))).toBeLessThan(base)
  })

  it("DNF lowers it, less than 1★, and less the later you quit", () => {
    const oneStar = after(recordRating(S0, { bookId: target.id, rating: 1 }, TODAY))
    const early = after(recordDnf(reading, { bookId: target.id, status: "dnf", page: 40 }, TODAY))
    const late = after(recordDnf(reading, { bookId: target.id, status: "dnf", page: 360 }, TODAY))
    expect(early).toBeLessThan(base)
    expect(early).toBeGreaterThan(oneStar)
    expect(late).toBeGreaterThan(early)
    expect(late).toBeLessThan(base)
  })

  it("an A/B win for the sibling raises it", () => {
    const r = recordMatchup(
      S0,
      { a: { title: sibling.title, book_id: sibling.id }, b: { title: "Cozy", tags: ["cozy-humanist-sf"] }, winner: "a" },
      TODAY
    )
    expect(after(r)).toBeGreaterThan(base)
  })

  it("undo restores the model exactly", () => {
    const r = recordDismiss(S0, { bookId: target.id }, TODAY)
    expect(pLikeOf(r.undo!, sibling.id)).toBe(base)
  })
})

describe("ratingPull", () => {
  const build = (s: SignalState) =>
    buildModel({
      books: s.booksData.books,
      authors: s.authorsData.authors,
      taste: s.tasteData,
      awardBoostOf: (k) => awardInfo(k).boost,
      today: TODAY,
    })

  it("previews exactly the posterior change that saving the rating makes", () => {
    const s = fresh()
    const m0 = build(s)
    const pull = ratingPull(m0, m0.vectors.get(target.id)!, 5)
    const m1 = build(recordRating(s, { bookId: target.id, rating: 5 }, TODAY).state)
    for (const t of m0.post.space.tags) {
      const i = m0.post.space.index[`tag:${t}`]
      expect(pull[t]).toBeCloseTo((m1.post.mean[i] - m0.post.mean[i]) / TAG_SCALE, 3)
    }
  })

  it("pulls the book's own tags up for 5 stars and down for 1, without touching the model", () => {
    const m0 = build(fresh())
    const before = tagWeightView(m0.post, fresh().tasteData)
    const x = m0.vectors.get(target.id)!
    const own = target.tags![0]
    expect(ratingPull(m0, x, 5)[own]).toBeGreaterThan(0)
    expect(ratingPull(m0, x, 1)[own]).toBeLessThan(0)
    expect(tagWeightView(m0.post, fresh().tasteData)).toEqual(before)
  })
})
