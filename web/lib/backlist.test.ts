/*
 * Backlist books (plan B7): labels and filters (lib/backlist.ts), the
 * "have you read it?" information in the calibration deck, and the consumers
 * that must not treat a backlist book as an upcoming release (email triggers,
 * award alerts, follow alerts). Parity with the Python mirror through
 * data/fixtures/backlist_cases.json (gen_backlist_cases.ts).
 */
import { describe, expect, it } from "vitest"
import fs from "node:fs"
import path from "node:path"
import type { AuthorsData, BookRecord, BooksData, FeedbackEntry, TasteData } from "./types"
import { awardInfo, collectHonorAlerts } from "./honors"
import { buildModel } from "./model"
import { BACKLIST_ORIGIN, backlistLabel, couldHaveRead, isBacklist, onReleaseRadar, releaseLabel } from "./backlist"
import {
  LEGACY_PAIRS,
  READ_PRIOR,
  alreadyReadChance,
  ordinalInfoBits,
  pickMatchups,
  pickTriageRound,
  ratingInfoBits,
  readChanceOf,
  shouldStop,
  triageCardBits,
  triageProbe,
} from "./calibration"
import { NOISE, TRIAGE_CUTS } from "./model"
import { scoreBooks } from "./scoring"
import { collectFollowAlerts } from "./follows"

const data = (f: string) => JSON.parse(fs.readFileSync(path.join(__dirname, "../../data/fixtures/snapshot", f), "utf-8"))
const authors = (data("authors.json") as AuthorsData).authors
const taste = { ...(data("taste.json") as TasteData), feedback_history: [] }
const books = (data("books.json") as BooksData).books
const cases = JSON.parse(fs.readFileSync(path.join(__dirname, "../../data/fixtures/backlist_cases.json"), "utf-8"))
const TODAY = "2026-12-13"
const boostOf = (k: string) => awardInfo(k).boost

const core = authors.find((a) => a.tier === "core")!
const backlist = (id: string, extra: Partial<BookRecord> = {}): BookRecord => ({
  id,
  author: core.name,
  author_id: core.id,
  title: `Backlist ${id}`,
  release_date: "2026-04-14",
  status: "Backlist",
  origin: BACKLIST_ORIGIN,
  tags: ["hard-sf", "space-opera"],
  ...extra,
})

function model(bs: BookRecord[], t: TasteData = taste) {
  return buildModel({ books: bs, authors, taste: t, awardBoostOf: boostOf, legacyPairs: LEGACY_PAIRS, today: TODAY })
}

describe("parity fixture (Python: test_backlist.py)", () => {
  it("isBacklist, couldHaveRead and labels", () => {
    for (const c of cases.books) {
      expect(isBacklist(c.book)).toBe(c.is_backlist)
      expect(couldHaveRead(c.book, cases.today)).toBe(c.could_have_read)
      expect(couldHaveRead(c.book, null)).toBe(c.could_have_read_no_today)
      expect(backlistLabel(c.book)).toBe(c.label)
    }
  })
  it("alreadyReadChance and triageCardBits", () => {
    const bs = cases.books.map((c: { book: BookRecord }) => c.book)
    for (const c of cases.read_chance) expect(alreadyReadChance(bs, c.history, cases.today)).toBeCloseTo(c.expected, 12)
    for (const c of cases.card_bits) expect(triageCardBits(c.m, c.v, c.rho)).toBeCloseTo(c.expected, 12)
  })
})

describe("labels and filters", () => {
  it("labels backlist rows by year and keeps the countdown for releases", () => {
    expect(releaseLabel({ ...backlist("a"), days_until_release: -243 })).toBe("Backlist · 2026")
    expect(releaseLabel({ ...books[0], days_until_release: 10 })).toMatch(/^In 10 days/)
    expect(backlistLabel({ release_date: "" })).toBe("Backlist")
  })
  it("a backlist book is on the release radar only once shelved or rated", () => {
    expect(onReleaseRadar(backlist("a"))).toBe(false)
    expect(onReleaseRadar(backlist("a", { reading_status: "want" }))).toBe(true)
    expect(onReleaseRadar(backlist("a", { rating: 4 }))).toBe(true)
    expect(onReleaseRadar(backlist("a", { rating: null }))).toBe(false)
    expect(books.every(onReleaseRadar)).toBe(true)
  })
})

describe("read chance (Beta–Bernoulli)", () => {
  const bs = [backlist("a"), backlist("b"), { ...books[0] }]
  const e = (action: string, book_id: string): FeedbackEntry => ({ date: TODAY, action, target: book_id, book_id })
  it("starts at the prior mean and follows the deck's answers on books that could have been read", () => {
    expect(alreadyReadChance(bs, [], TODAY)).toBe(READ_PRIOR.read / (READ_PRIOR.read + READ_PRIOR.unread))
    expect(alreadyReadChance(bs, [e("mark-read", "a"), e("mark-read", "b")], TODAY)).toBeCloseTo(3 / 6)
    // answers about upcoming books say nothing about what was read
    expect(alreadyReadChance(bs, [e("calibrate-pass", books[0].id)], TODAY)).toBe(0.25)
    const rho = readChanceOf(bs, [], TODAY)
    expect(rho(bs[0])).toBe(0.25)
    expect(rho(books[0])).toBe(0) // upcoming
  })
  it("a card that may come back as a rating is worth the mixture of both answers", () => {
    const v = 0.3
    const t = ordinalInfoBits(0, v, NOISE.triage, [TRIAGE_CUTS.passBelow, TRIAGE_CUTS.mustAbove])
    expect(triageCardBits(0, v, 0)).toBe(t)
    expect(ratingInfoBits(v)).toBeCloseTo(0.5 * Math.log2(1 + v / 0.64), 12)
    expect(triageCardBits(0, v, 0.25)).toBeCloseTo(0.25 * ratingInfoBits(v) + 0.75 * t, 12)
    expect(ratingInfoBits(v)).toBeGreaterThan(t) // a rating teaches more than triage
  })
})

describe("calibration with backlist books", () => {
  const twin = (b: BookRecord): BookRecord => ({
    ...b,
    id: `bl-${b.id}`,
    title: `${b.title} (backlist twin)`,
    release_date: "2026-03-10",
    origin: BACKLIST_ORIGIN,
    release_history: undefined,
  })
  // Same features as catalogue books, so only the read chance tells them apart.
  const pool = [...books, ...books.slice(0, 6).map(twin)]
  const m = model(pool)
  const readChance = readChanceOf(pool, [], TODAY)

  it("prefers backlist books for triage: they can come back as ratings", () => {
    const plain = pickTriageRound(m, pool, 3)
    const withRead = pickTriageRound(m, pool, 3, { readChance })
    expect(withRead.every((p) => couldHaveRead(p.item, TODAY))).toBe(true)
    expect(withRead[0].bits).toBeGreaterThan(plain[0].bits)
    expect(pickTriageRound(m, pool, 3, { readChance })).toEqual(withRead) // deterministic
  })
  it("frozen cards re-described with triageProbe report the same bits", () => {
    const [first] = pickTriageRound(m, pool, 1, { readChance })
    const x = m.vectors.get(first.item.id)!
    expect(triageProbe(m, x, readChance(first.item)).bits).toBeCloseTo(first.bits, 12)
    expect(triageProbe(m, x, 0).tags).toEqual(first.probe.tags)
  })
  it("fantasised updates still spread a round, and stopping still applies", () => {
    const round = pickTriageRound(m, pool, 3, { readChance })
    expect(round[1].bits).toBeLessThanOrEqual(round[0].bits + 1e-9)
    expect(shouldStop(round).stop).toBe(false)
    // a well-answered model: every backlist twin rated, the rest triaged
    const answered = pool.map((b, i) =>
      isBacklist(b)
        ? { ...b, reading_status: "read" as const, rating: 4, read_date: "2026-10-01" }
        : { ...b, user_signal: (i % 2 ? "liked" : "dismissed") as BookRecord["user_signal"] }
    )
    const many = Array.from({ length: 40 }, (_, k) =>
      answered.map((b) => ({ ...b, id: `${b.id}~${k}`, title: `${b.title} ${k}` }))
    ).flat()
    const rest = [...many, ...pool.filter(isBacklist).map((b) => ({ ...b, id: `${b.id}-fresh` }))]
    const late = model(rest)
    const r = pickTriageRound(late, rest, 3, { readChance: readChanceOf(rest, [], TODAY) })
    expect(r.length).toBeGreaterThan(0)
    expect(r[0].bits).toBeLessThan(round[0].bits)
  })
  it("matchups: unread backlist books join catalogue pairs, read ones join duels", () => {
    const read = pool.map((b) => (b.id === "bl-" + books[0].id ? { ...b, reading_status: "read" as const } : b))
    read.push({ ...twin(books[1]), id: "bl-read-2", reading_status: "read" })
    const mm = model(read)
    const round = pickMatchups(mm, read, [], new Set(), 30, { topN: 40 })
    const sides = (k: string) => round.filter((p) => p.item.kind === k).flatMap((p) => [p.item.a.book_id, p.item.b.book_id])
    expect(sides("catalogue").some((id) => id?.startsWith("bl-"))).toBe(true)
    expect(round.some((p) => p.item.kind === "duel" && p.item.a.book_id?.startsWith("bl-") && p.item.b.book_id?.startsWith("bl-"))).toBe(true)
    for (const p of round) expect(Number.isFinite(p.bits) && p.bits > 0).toBe(true)
  })
})

describe("never an upcoming release", () => {
  it("never triggers email, even for a core author with a fresh honor", () => {
    const b = backlist("x", { honors: [{ award: "hugo", result: "won", detected: "2026-12-12" }] })
    const [s] = scoreBooks([b], authors, taste, TODAY)
    expect(s.tier).toBe("core")
    expect(s.triggers_email).toBe(false)
    expect(s.prediction?.rating).toBeGreaterThan(0)
    const [r] = scoreBooks([{ ...b, origin: undefined }], authors, taste, TODAY)
    expect(r.triggers_email).toBe(true)
  })
  it("raises no award alerts", () => {
    const h = { award: "hugo", result: "won" as const, detected: "2026-12-12" }
    const alerts = collectHonorAlerts([backlist("x", { honors: [h] }), { ...books[0], honors: [h] }])
    expect(alerts.map((a) => a.book.id)).toEqual([books[0].id])
  })
  it("raises no follow alerts", () => {
    const follows = { authors: { [core.id]: "2026-01-01" }, series: {}, known: [], dates: {}, seen: [] }
    const alerts = collectFollowAlerts([backlist("x"), { ...books[0], id: "new-one", author: core.name, author_id: core.id }], follows, authors)
    expect(alerts.map((a) => a.book.id)).toEqual(["new-one"])
  })
})
