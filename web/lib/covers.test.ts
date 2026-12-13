import { afterEach, describe, expect, it, vi } from "vitest"
import fs from "node:fs"
import path from "node:path"
import {
  authorMatches,
  bookIsbns,
  cachedCoverUrls,
  COVER_CACHE_KEY,
  coverChain,
  looksLikeCover,
  normalize,
  parseYear,
  hitMatches,
  isbnCoverUrl,
  lookupCoverCandidates,
  splitAuthorName,
  stripSeriesSuffix,
  surnameOf,
  titleVariants,
  toIsbn13,
  validIsbns,
  yearOk,
} from "./covers"

interface MatchCase {
  why: string
  book: { title: string; author: string; release_date?: string }
  hit: { title: string; authors: string[]; year: unknown }
  expect: "accept" | "reject"
}
const fixture = JSON.parse(
  fs.readFileSync(path.join(__dirname, "../../data/fixtures/cover_cases.json"), "utf-8")
) as {
  match_cases: MatchCase[]
  isbn_cases: { input: string; isbn13: string | null }[]
  normalize_cases: { input: string; want: string }[]
  variant_cases: { title: string; variants: string[] }[]
  year_cases: { input: unknown; year: number | null }[]
}

describe("shared cover cases (same table as pytest)", () => {
  it.each(fixture.match_cases.map((c) => [c.why, c] as const))("%s", (_why, c) => {
    const q = { title: c.book.title, author: c.book.author, releaseDate: c.book.release_date }
    const got = hitMatches(q, c.hit.title, c.hit.authors, c.hit.year) ? "accept" : "reject"
    expect(got).toBe(c.expect)
  })
  it.each(fixture.isbn_cases.map((c) => [c.input, c.isbn13] as const))("isbn %s", (input, want) => {
    expect(toIsbn13(input)).toBe(want)
  })
  it.each(fixture.normalize_cases.map((c) => [c.want, c] as const))("normalize -> %s", (_w, c) => {
    expect(normalize(c.input)).toBe(c.want)
  })
  it.each(fixture.variant_cases.map((c) => [c.title, c] as const))("variants of %s", (_t, c) => {
    expect(titleVariants(c.title)).toEqual(c.variants)
  })
  it.each(fixture.year_cases.map((c) => [String(c.input), c] as const))("year %s", (_i, c) => {
    expect(parseYear(c.input)).toBe(c.year)
  })
})

describe("ISBN lists (mirror book_isbns)", () => {
  it("reads isbn13 then isbn, drops invalid and duplicate values", () => {
    expect(bookIsbns({ isbn13: "9781616964771", isbn: "978-1-61696-477-1" })).toEqual(["9781616964771"])
    expect(bookIsbns({ isbn13: "9781616964772", isbn: "0306406152" })).toEqual(["9780306406157"])
    expect(bookIsbns({})).toEqual([])
    expect(validIsbns([null, undefined, "bad", "0306406152", "9780306406157"])).toEqual(["9780306406157"])
  })
  it("yearOk passes unparseable years and allows one year early", () => {
    expect(yearOk("2027-06-15", "20a7")).toBe(true)
    expect(yearOk("2027-06-15", 2026)).toBe(true)
    expect(yearOk("2027-06-15", 2025)).toBe(false)
    expect(yearOk(undefined, 1950)).toBe(true)
  })
})

describe("looksLikeCover", () => {
  const img = (naturalWidth: number, naturalHeight: number) => ({ naturalWidth, naturalHeight })
  it.each([
    [300, 450, true, "trade paperback 1.5"],
    [400, 720, true, "mass-market 1.8"],
    [40, 60, true, "minimum size, ratio 1.5"],
    [1, 1, false, "OL 1x1 pixel"],
    [300, 300, false, "square placeholder"],
    [300, 330, false, "ratio 1.1 < 1.15"],
    [300, 650, false, "ratio 2.17 > 2.0"],
    [39, 70, false, "narrower than 40 px"],
    [0, 0, false, "not decoded"],
  ] as const)("%i x %i -> %s (%s)", (w, h, want, label) => {
    void label
    expect(looksLikeCover(img(w, h))).toBe(want)
  })
})

describe("cover cache helpers (orbit thumbnail)", () => {
  it("keeps the v4 key until accepted URLs change", () => {
    expect(COVER_CACHE_KEY).toBe("perihelion_cover_cache_v4")
  })
  it("reads one book's cached urls and tolerates bad input", () => {
    const raw = JSON.stringify({ b1: { urls: ["a", 3, "", "b"], at: 1 }, b2: { urls: "x" } })
    expect(cachedCoverUrls(raw, "b1")).toEqual(["a", "b"])
    expect(cachedCoverUrls(raw, "b2")).toEqual([])
    expect(cachedCoverUrls(raw, "missing")).toEqual([])
    expect(cachedCoverUrls("{not json", "b1")).toEqual([])
    expect(cachedCoverUrls("null", "b1")).toEqual([])
    expect(cachedCoverUrls(null, "b1")).toEqual([])
  })
  it("puts the stored cover first, then cached lookups, deduped", () => {
    expect(coverChain("s", ["a", "s", "b"])).toEqual(["s", "a", "b"])
    expect(coverChain(undefined, ["a", "a"])).toEqual(["a"])
    expect(coverChain(null, [])).toEqual([])
  })
})

describe("name and title helpers", () => {
  it("splits particles, hyphens and inverted names", () => {
    expect(splitAuthorName("Ursula K. Le Guin")).toEqual({ given: ["ursula", "k"], surname: ["le", "guin"] })
    expect(splitAuthorName("Van Vogt, A. E.")).toEqual({ given: ["a", "e"], surname: ["van", "vogt"] })
    expect(splitAuthorName("Moebius")).toEqual({ given: [], surname: ["moebius"] })
    expect(surnameOf("Silvia Moreno-Garcia")).toBe("moreno garcia")
    expect(authorMatches("", ["Anyone"])).toBe(false)
  })
  it("strips series suffixes before splitting the title", () => {
    expect(stripSeriesSuffix("Silence (The Captive's War #2)")).toBe("Silence")
    expect(stripSeriesSuffix("(Untitled)")).toBe("(Untitled)")
    expect(titleVariants("D: Heavy Water (Bomb Light #1)")).toEqual(["D: Heavy Water", "Heavy Water"])
  })
})

describe("lookupCoverCandidates", () => {
  afterEach(() => vi.unstubAllGlobals())

  function stubFetch(seen: string[]) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        seen.push(url)
        if (url.startsWith("https://openlibrary.org/search.json"))
          return new Response(
            JSON.stringify({
              docs: [
                { title: "Gremlin", author_name: ["Peter Watts"], cover_i: 42, first_publish_year: 2027 },
                { title: "Gremlin", author_name: ["Peter Watts"], cover_i: 7, first_publish_year: 2003 },
              ],
            })
          )
        return new Response(JSON.stringify({}))
      })
    )
  }

  it("puts the exact-edition ISBN cover first, then verified search hits", async () => {
    const seen: string[] = []
    stubFetch(seen)
    const urls = await lookupCoverCandidates(
      { title: "Gremlin", author: "Peter Watts", releaseDate: "2027-06-15", isbn13: "978-1-61696-477-1" },
      new AbortController().signal
    )
    expect(urls).toEqual([
      isbnCoverUrl("9781616964771"),
      "https://covers.openlibrary.org/b/id/42-L.jpg",
    ])
    expect(seen.some((u) => u.includes("/b/isbn/"))).toBe(false) // the image URL is not fetched here
  })

  it("converts ISBN-10 and ignores a bad check digit", async () => {
    stubFetch([])
    const sig = new AbortController().signal
    const ten = await lookupCoverCandidates({ title: "Gremlin", author: "Peter Watts", isbn13: "0306406152" }, sig)
    expect(ten[0]).toBe(isbnCoverUrl("9780306406157"))
    const bad = await lookupCoverCandidates({ title: "Gremlin", author: "Peter Watts", isbn13: "9781616964772" }, sig)
    expect(bad.some((u) => u.includes("/b/isbn/"))).toBe(false)
  })

  it("tries every valid ISBN in isbns (as Python does), deduped, before search hits", async () => {
    stubFetch([])
    const urls = await lookupCoverCandidates(
      {
        title: "Gremlin",
        author: "Peter Watts",
        releaseDate: "2027-06-15",
        isbn13: "9781616964772", // bad check digit
        isbns: ["9781616964771", "0306406152", "978-1-61696-477-1"],
      },
      new AbortController().signal
    )
    expect(urls).toEqual([
      isbnCoverUrl("9781616964771"),
      isbnCoverUrl("9780306406157"),
      "https://covers.openlibrary.org/b/id/42-L.jpg",
    ])
  })
})
