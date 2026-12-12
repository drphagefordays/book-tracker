import { afterEach, describe, expect, it, vi } from "vitest"
import fs from "node:fs"
import path from "node:path"
import {
  authorMatches,
  hitMatches,
  isbnCoverUrl,
  lookupCoverCandidates,
  splitAuthorName,
  stripSeriesSuffix,
  surnameOf,
  titleVariants,
  toIsbn13,
} from "./covers"

interface MatchCase {
  why: string
  book: { title: string; author: string; release_date?: string }
  hit: { title: string; authors: string[]; year: unknown }
  expect: "accept" | "reject"
}
const fixture = JSON.parse(
  fs.readFileSync(path.join(__dirname, "../../data/fixtures/cover_cases.json"), "utf-8")
) as { match_cases: MatchCase[]; isbn_cases: { input: string; isbn13: string | null }[] }

describe("shared cover cases (same table as pytest)", () => {
  it.each(fixture.match_cases.map((c) => [c.why, c] as const))("%s", (_why, c) => {
    const q = { title: c.book.title, author: c.book.author, releaseDate: c.book.release_date }
    const got = hitMatches(q, c.hit.title, c.hit.authors, c.hit.year) ? "accept" : "reject"
    expect(got).toBe(c.expect)
  })
  it.each(fixture.isbn_cases.map((c) => [c.input, c.isbn13] as const))("isbn %s", (input, want) => {
    expect(toIsbn13(input)).toBe(want)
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
})
