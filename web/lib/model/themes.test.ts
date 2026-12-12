import { describe, expect, it } from "vitest"
import type { BookRecord, TasteData, ThemesData } from "../types"
import { awardInfo } from "../honors"
import { buildModel, predict, resolveThemes, themeDecisionEntry, themeView, normLabel, coOccurrenceParent } from "./index"
import { FIXTURE_AUTHORS, FIXTURE_BOOKS, FIXTURE_LEGACY_PAIRS, FIXTURE_TASTE, FIXTURE_TODAY } from "./golden.test"

const boostOf = (k: string) => awardInfo(k).boost
const strip = (bs: BookRecord[]) =>
  bs.map((b) => {
    const c = { ...b }
    delete c.theme_probs
    return c
  })
const themesFile = (themes: ThemesData["themes"]): ThemesData => ({ schema_version: 2, updated_at: "", themes })
const model = (books: BookRecord[], taste: TasteData, themes?: ThemesData) =>
  buildModel({ books, authors: FIXTURE_AUTHORS, taste, awardBoostOf: boostOf, legacyPairs: FIXTURE_LEGACY_PAIRS, today: FIXTURE_TODAY, themes })

describe("child-theme features (F2)", () => {
  const fresh = themesFile([{ key: "fresh", label: "Fresh", parent: "space-opera", status: "active", added: "2026-12-01" }])

  it("adding an active theme leaves every prediction mean unchanged until books with it are observed", () => {
    // orbit-rising and new-sky only meet each other in an A/B pair: equal theme values cancel in x_a − x_b.
    const books = strip(FIXTURE_BOOKS).map((b) => (["orbit-rising", "new-sky"].includes(b.id) ? { ...b, theme_probs: { fresh: 0.9 } } : b))
    const a = model(books, FIXTURE_TASTE)
    const b = model(books, FIXTURE_TASTE, fresh)
    expect(b.post.space.names).toContain("theme:fresh")
    expect(b.post.space.names.length).toBe(a.post.space.names.length + 1)
    for (const bk of books) {
      const pa = predict(a.post, a.vectors.get(bk.id)!)
      const pb = predict(b.post, b.vectors.get(bk.id)!)
      expect(Math.abs(pa.rating - pb.rating)).toBeLessThan(1e-12)
      expect(Math.abs(pa.utility - pb.utility)).toBeLessThan(1e-12)
      if (!bk.theme_probs) {
        expect(Math.abs(pa.sd - pb.sd)).toBeLessThan(1e-12)
        expect(Math.abs(pa.pLike - pb.pLike)).toBeLessThan(1e-12)
      } else expect(pb.sd).toBeGreaterThan(pa.sd)
    }
  })

  it("a candidate, a retired theme or a theme with no theme_probs anywhere changes nothing at all", () => {
    const books = strip(FIXTURE_BOOKS)
    const a = model(books, FIXTURE_TASTE)
    const cand = model(books, FIXTURE_TASTE, themesFile([{ key: "c", label: "C", parent: null, status: "candidate", added: "x" }]))
    expect(cand.post.space.names).toEqual(a.post.space.names)
    expect(cand.post.mean).toEqual(a.post.mean)
    const unused = model(books, FIXTURE_TASTE, fresh)
    for (const bk of books) {
      expect(predict(unused.post, unused.vectors.get(bk.id)!)).toEqual(predict(a.post, a.vectors.get(bk.id)!))
    }
  })

  it("learns a deviation from the parent once a rated book carries the theme", () => {
    const books = strip(FIXTURE_BOOKS).map((b) => (b.id === "orbit-down" ? { ...b, theme_probs: { fresh: 1 } } : b))
    const m = model(books, FIXTURE_TASTE, fresh)
    // orbit-down is rated 5★, well above r̄: the child's deviation moves up from 0, but only a little (sd 0.15).
    const v = themeView(m.post).fresh
    expect(v.delta).toBeGreaterThan(0)
    expect(v.delta).toBeLessThan(0.2)
  })

  it("theme_probs of a merged key count for the merge target", () => {
    const file = themesFile([
      { key: "a", label: "A", parent: "space-opera", status: "active", added: "x" },
      { key: "b", label: "B", parent: "space-opera", status: "candidate", added: "x" },
    ])
    const taste = {
      ...FIXTURE_TASTE,
      feedback_history: [
        { date: "2026-07-01", action: "theme-merge", target: "b", theme: { decision: "merge" as const, key: "b", into: "a" } },
        ...FIXTURE_TASTE.feedback_history,
      ],
    }
    const books = strip(FIXTURE_BOOKS).map((b) => (b.id === "new-sky" ? { ...b, theme_probs: { b: 0.7, a: 0.2 } } : b))
    const m = model(books, taste, file)
    expect(m.vectors.get("new-sky")![m.post.space.index["theme:a"]]).toBe(0.7)
    expect(m.post.space.names).not.toContain("theme:b")
  })
})

describe("custom theme migration (F1)", () => {
  it("keeps the tag feature and prior, so no prediction moves", () => {
    const taste = { ...FIXTURE_TASTE, tag_weights: { ...FIXTURE_TASTE.tag_weights, "solar-sails": { label: "Solar sails", weight: 1.25 } } }
    const books = FIXTURE_BOOKS.map((b) => (b.id === "half-gone" ? { ...b, tags: ["climate-sf", "solar-sails"] } : b))
    const before = model(books, taste)
    const after = model(books, taste, themesFile([]))
    expect(after.post.space.names).toEqual(before.post.space.names)
    expect(after.post.mean).toEqual(before.post.mean)
    const t = after.themes!.find((x) => x.key === "solar-sails")!
    expect(t).toMatchObject({ feature: "tag", status: "active", source: "migration", parent: "climate-sf", support: 1 })
  })

  it("parent = base tag with the largest co-occurrence; none → null", () => {
    const taste = { ...FIXTURE_TASTE, tag_weights: { ...FIXTURE_TASTE.tag_weights, x: { label: "X", weight: 1 } } }
    const bs: BookRecord[] = [
      { id: "1", title: "1", author: "Z", release_date: "", tags: ["x", "hard-sf"] },
      { id: "2", title: "2", author: "Z", release_date: "", tags: ["space-opera", "x"] },
      { id: "3", title: "3", author: "Z", release_date: "", tags: ["x", "space-opera"] },
    ]
    // hard-sf: 1·0.8 = 0.8; space-opera: 0.8·1 + 1·0.8 = 1.6
    expect(coOccurrenceParent("x", taste, bs, [])).toBe("space-opera")
    expect(coOccurrenceParent("x", taste, [], [])).toBeNull()
  })

  it("a themes.json entry wins over the migration (one entry per key, tag-backed)", () => {
    const taste = { ...FIXTURE_TASTE, tag_weights: { ...FIXTURE_TASTE.tag_weights, x: { label: "X", weight: 1 } } }
    const r = resolveThemes(themesFile([{ key: "x", label: "Ex", parent: "hard-sf", status: "active", added: "2026-01-01" }]), taste)
    expect(r).toHaveLength(1)
    expect(r[0]).toMatchObject({ key: "x", label: "Ex", feature: "tag", parent: "hard-sf" })
  })
})

describe("decisions replay (F4)", () => {
  const file = themesFile([{ key: "s", label: "Solarpunk", parent: null, status: "candidate", added: "x" }])
  const at = (date: string, decision: "accept" | "reject", key = "s") => ({
    date,
    action: `theme-${decision}`,
    target: key,
    theme: { decision, key },
  })
  it("never auto-activates; replays in date order regardless of log order", () => {
    expect(resolveThemes(file, FIXTURE_TASTE)[0].status).toBe("candidate")
    const t1 = { ...FIXTURE_TASTE, feedback_history: [at("2026-02-01", "reject"), at("2026-01-01", "accept")] }
    const t2 = { ...FIXTURE_TASTE, feedback_history: [at("2026-01-01", "accept"), at("2026-02-01", "reject")] }
    expect(resolveThemes(file, t1)[0].status).toBe("retired")
    expect(resolveThemes(file, t2)[0].status).toBe("retired")
  })
  it("same-day decisions: the newer (lower log index) wins", () => {
    const t = { ...FIXTURE_TASTE, feedback_history: [at("2026-01-01", "accept"), at("2026-01-01", "reject")] }
    expect(resolveThemes(file, t)[0].status).toBe("active")
  })
  it("entries name the theme by key and are found by label or alias", () => {
    const themes = resolveThemes(file, FIXTURE_TASTE)
    const { entry } = themeDecisionEntry(themes, FIXTURE_TASTE, { decision: "accept", theme: "SOLARPUNK" }, "2026-12-12")
    expect(entry).toMatchObject({ action: "theme-accept", target: "s", theme: { decision: "accept", key: "s" } })
    expect(normLabel("Éco-Futures!")).toBe("eco futures")
  })
})
