import { describe, expect, it } from "vitest"
import fs from "node:fs"
import path from "node:path"
import type { AuthorsData, BooksData, TasteData } from "./types"
import { awardInfo } from "./honors"
import { mergeBook } from "./merge"
import { TAG_SCALE, authorsAsOf, buildModel, predict, tagWeightView, unreplayableTierMoves } from "./model"
import {
  type SignalState,
  recordAddAuthor,
  recordAlreadyRead,
  recordBoost,
  recordDismiss,
  recordDnf,
  recordLog,
  logRating,
  recordMatchup,
  recordMoveAuthor,
  recordRating,
  recordRemoveAuthor,
  recordTriage,
  ratingPull,
  recordThemeDecision,
} from "./signals"
import type { ThemesData } from "./types"

// Fixed dates: nothing here depends on the clock.
const TODAY = "2026-12-12"
const read = <T,>(f: string): T =>
  JSON.parse(fs.readFileSync(path.join(__dirname, "../../data/fixtures/snapshot", f), "utf-8")) as T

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

function modelOf(s: SignalState) {
  return buildModel({
    books: s.booksData.books,
    authors: s.authorsData.authors,
    taste: s.tasteData,
    awardBoostOf: (k) => awardInfo(k).boost,
    today: TODAY,
  })
}

/** Rating observations the model derives for one book. */
function ratingObs(s: SignalState, bookId: string) {
  return modelOf(s).observations.filter((o) => o.kind === "rating" && "bookId" in o && o.bookId === bookId)
}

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
    // A3: the reset is an explicit null (survives JSON and mergeBook), not a dropped key.
    expect(bb.dnf_date).toBeNull()
    expect("dnf_date" in bb).toBe(true)
    expect(JSON.parse(JSON.stringify(bb)).dnf_date).toBeNull()
    const remoteDnf = r.state.booksData.books.find((x) => x.id === target.id)!
    expect(mergeBook(bb, remoteDnf).dnf_date).toBeNull()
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

  it("A3: clearing a rating writes null; the model treats null as no rating", () => {
    const s = fresh()
    const rated = recordRating(s, { bookId: target.id, rating: 5 }, TODAY)
    const cleared = recordRating(rated.state, { bookId: target.id, rating: 0 }, "2026-12-13")
    expect(cleared.undo).toBe(rated.state)
    const b = cleared.state.booksData.books.find((x) => x.id === target.id)!
    expect(b.rating).toBeNull()
    expect(JSON.parse(JSON.stringify(b)).rating).toBeNull()
    expect(cleared.entry).toMatchObject({ action: "unrate", book_id: target.id })
    expect(ratingObs(cleared.state, target.id)).toHaveLength(0)
    // Same prediction as never rating it (null is absent, not 0★).
    const never = recordAlreadyRead(s, { bookId: target.id }, TODAY).state
    expect(pLikeOf(cleared.state, sibling.id)).toBeCloseTo(pLikeOf(never, sibling.id), 12)
    // Clearing again (null) and negative ratings are no-ops.
    expect(recordRating(cleared.state, { bookId: target.id, rating: 0 }, TODAY).entry).toBeNull()
    expect(recordRating(cleared.state, { bookId: target.id, rating: -1 }, TODAY).entry).toBeNull()
    // The point of null: a merge against a remote copy still holding 5★ keeps it cleared,
    // also after a JSON round trip (undefined would be dropped and the remote would win).
    const remote = rated.state.booksData.books.find((x) => x.id === target.id)!
    const local = JSON.parse(JSON.stringify(b)) as typeof b
    expect(mergeBook(local, remote).rating).toBeNull()
    // A book carrying rating: null from storage gives no observation either.
    const fromDisk: SignalState = {
      ...s,
      booksData: { ...s.booksData, books: s.booksData.books.map((x) => (x.id === target.id ? { ...x, rating: null, reading_status: "read" as const } : x)) },
    }
    expect(ratingObs(fromDisk, target.id)).toHaveLength(0)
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

  it("A1: logging a to-read or reading book records no rating, and the model sees none", () => {
    const s = fresh()
    for (const status of ["want", "reading"] as const) {
      const r = recordLog(
        s,
        { title: "Children of Time", author: "Adrian Tchaikovsky", reading_status: status, rating: 4.5, tags: [], user_note: "" },
        TODAY
      )
      expectCommon(s, r)
      const added = r.state.booksData.books[0]
      expect(added.id).toBe("adrian-tchaikovsky-children-of-time")
      expect("rating" in added).toBe(false)
      expect("read_date" in added).toBe(false)
      expect(added.tags).toEqual([])
      expect(r.entry!.note).toBe('Logged "Children of Time"')
      expect(ratingObs(r.state, added.id)).toHaveLength(0)
      // No observation at all from a to-read/reading log. Predictions move only
      // through the catalogue-wide tag kernel (J14 prior), by far less than a
      // rating would: a hundredth of a percentage point here.
      expect(Math.abs(pLikeOf(r.state, sibling.id) - pLikeOf(s, sibling.id))).toBeLessThan(1e-3)
    }
  })

  it("A1: a read book's rating snaps to half stars; ≤ 0 or NaN is no rating; tags are never invented", () => {
    const s = fresh()
    const base = { title: "Blindsight", author: "Peter Watts", reading_status: "read" as const, tags: [], user_note: "" }
    const r = recordLog(s, { ...base, rating: 4.3 }, TODAY)
    const added = r.state.booksData.books[0]
    expect(added).toMatchObject({ rating: 4.5, reading_status: "read", read_date: TODAY, tags: [] })
    expect(r.entry!.note).toContain("4.5★")
    expect(ratingObs(r.state, added.id)).toMatchObject([{ kind: "rating", value: 4.5 }])
    for (const rating of [0, -2, Number.NaN]) {
      const none = recordLog(s, { ...base, rating }, TODAY).state.booksData.books[0]
      expect("rating" in none).toBe(false)
    }
    expect(logRating({ reading_status: "read", rating: 0.1 })).toBe(0.5)
    expect(logRating({ reading_status: "read", rating: 7 })).toBe(5)
    expect(logRating({ reading_status: "dnf", rating: 4 })).toBeUndefined()
    // Duplicate picks collapse; nothing is added.
    const tagged = recordLog(s, { ...base, rating: 0, tags: ["hard-sf", "hard-sf"] }, TODAY)
    expect(tagged.state.booksData.books[0].tags).toEqual(["hard-sf"])
  })

  it("A1: re-logging an existing book as reading keeps its rating; an unrated re-log keeps it too", () => {
    const s = fresh()
    const base = { title: "Blindsight", author: "Peter Watts", tags: ["hard-sf"], user_note: "" }
    const first = recordLog(s, { ...base, reading_status: "read", rating: 4 }, TODAY).state
    const reread = recordLog(first, { ...base, reading_status: "reading", rating: 2 }, TODAY).state
    expect(reread.booksData.books[0]).toMatchObject({ reading_status: "reading", rating: 4 })
    const again = recordLog(first, { ...base, reading_status: "read", rating: 0 }, TODAY).state
    expect(again.booksData.books[0].rating).toBe(4)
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
    expect(r.entry).toMatchObject({ action: "author-add", target: "Aliette de Bodard", to: "watchlist" })
    expect(r.entry!.from).toBeUndefined()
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
    // I3: structured tiers, and the note format asof.ts falls back to is unchanged.
    expect(r.entry).toMatchObject({ action: "author-move", target: author.name, from: author.tier, to: "core" })
    expect(r.entry!.note).toBe(`Moved ${author.name} from ${author.tier} to core`)
    expect(unreplayableTierMoves([r.entry!])).toEqual([])
    // authorsAsOf undoes the move from the structured fields alone.
    const noNote = { ...r.entry!, note: undefined }
    expect(authorsAsOf(r.state.authorsData.authors, [noNote], "2026-12-11").find((a) => a.id === author.id)!.tier).toBe(author.tier)
    expect(recordMoveAuthor(r.state, { authorId: author.id, tier: "core" }, TODAY).entry).toBeNull()
    const muted = recordMoveAuthor(s, { authorId: author.id, tier: "muted" }, TODAY)
    expect(muted.state.authorsData.authors.find((a) => a.id === author.id)!.affinity).toBe(1)
  })

  it("removing an author drops them from the roster and records an author-remove signal", () => {
    const s = fresh()
    const added = recordAddAuthor(
      s,
      {
        id: "custom-voice",
        name: "Custom Voice",
        tier: "watchlist",
        tags: ["hard-sf"],
        notable_works: ["Debut Novel"],
        aliases: ["C. Voice"],
      },
      TODAY
    )
    expect(added.state.authorsData.authors.find((a) => a.id === "custom-voice")).toMatchObject({
      notable_works: ["Debut Novel"],
      aliases: ["C. Voice"],
    })
    const removed = recordRemoveAuthor(added.state, { authorId: "custom-voice" }, TODAY)
    expectCommon(added.state, removed)
    expect(removed.entry).toMatchObject({ action: "author-remove", target: "Custom Voice", from: "watchlist" })
    expect(removed.state.authorsData.authors.some((a) => a.id === "custom-voice")).toBe(false)
    expect(recordRemoveAuthor(removed.state, { authorId: "custom-voice" }, TODAY).entry).toBeNull()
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

describe("recordThemeDecision (F4)", () => {
  const themes: ThemesData = {
    schema_version: 2,
    updated_at: "",
    themes: [
      { key: "solarpunk", label: "Solarpunk", parent: "climate-sf", status: "candidate", added: "2026-12-01" },
      { key: "drowned", label: "Drowned worlds", parent: "climate-sf", status: "active", added: "2026-12-01" },
    ],
  }
  const withProbs = (s: SignalState): SignalState => ({
    ...s,
    booksData: {
      ...s.booksData,
      books: s.booksData.books.map((b, i) => (i < 3 ? { ...b, theme_probs: { solarpunk: 0.9 } } : b)),
    },
  })

  it("accept logs an entry, activates the theme, and moves no prediction mean", () => {
    const s = withProbs(fresh())
    const r = recordThemeDecision(s, { decision: "accept", theme: "Solarpunk" }, TODAY, themes)
    expect(r.entry).toMatchObject({ action: "theme-accept", target: "solarpunk", theme: { decision: "accept", key: "solarpunk" } })
    expectCommon(s, r)
    const before = buildModel({ books: s.booksData.books, authors: s.authorsData.authors, taste: s.tasteData, awardBoostOf: (k) => awardInfo(k).boost, today: TODAY, themes })
    const after = buildModel({ books: r.state.booksData.books, authors: r.state.authorsData.authors, taste: r.state.tasteData, awardBoostOf: (k) => awardInfo(k).boost, today: TODAY, themes })
    expect(after.post.space.names).toContain("theme:solarpunk")
    expect(before.post.space.names).not.toContain("theme:solarpunk")
    for (const b of s.booksData.books) {
      const p0 = predict(before.post, before.vectors.get(b.id)!)
      const p1 = predict(after.post, after.vectors.get(b.id)!)
      expect(Math.abs(p0.rating - p1.rating)).toBeLessThan(1e-12)
    }
  })

  it("no-ops carry a reason; merges map keys", () => {
    const s = fresh()
    const again = recordThemeDecision(s, { decision: "accept", theme: "drowned worlds" }, TODAY, themes)
    expect(again.entry).toBeNull()
    expect(again.reason).toContain("already active")
    expect(again.state).toBe(s)
    const m = recordThemeDecision(s, { decision: "merge", theme: "solarpunk", into: "Drowned worlds" }, TODAY, themes)
    expect(m.entry?.theme).toEqual({ decision: "merge", key: "solarpunk", into: "drowned" })
    const after = recordThemeDecision(m.state, { decision: "reject", theme: "solarpunk" }, TODAY, themes)
    expect(after.reason).toContain("already retired")
  })
})
