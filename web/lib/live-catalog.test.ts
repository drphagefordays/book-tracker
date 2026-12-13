import { afterEach, describe, expect, it, vi } from "vitest"
import type { Author, BookRecord } from "./types"
import {
  DEFAULT_EDITION_LANGUAGE,
  EDITION_LANGUAGES,
  canonicalAuthorId,
  canonicalWorkTitle,
  dedupeLiveBooks,
  fetchBooksForAuthor,
  findCanonicalAuthor,
  isLikelyNonEnglishEdition,
  mergeFetchedBooks,
  normalizeEditionLanguage,
  olLanguageMatches,
  pruneUntouchedLiveBooks,
  searchAuthorsLive,
  stripEditionSuffix,
} from "./live-catalog"

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("canonicalAuthorId and findCanonicalAuthor", () => {
  it("folds accents and avoids 'item' collisions for non-Latin names", () => {
    expect(canonicalAuthorId("Derek Künsken")).toBe("derek-kunsken")
    expect(canonicalAuthorId("V. E. Schwab")).toBe("v-e-schwab")

    const liuId = canonicalAuthorId("刘慈欣")
    const murakamiId = canonicalAuthorId("村上春樹")
    expect(liuId).not.toBe("item")
    expect(liuId).toMatch(/^author-[0-9a-f]{8}$/)
    expect(liuId).toBe(canonicalAuthorId("刘慈欣"))
    expect(liuId).not.toBe(murakamiId)
  })

  it("links Open Library variants to curated catalog authors via accents, initials, and aliases", () => {
    const catalog: Author[] = [
      { id: "derek-kunsken", name: "Derek Künsken", tier: "watchlist", affinity: 4, tags: ["hard-sf"] },
      { id: "cixin-liu", name: "Cixin Liu", tier: "core", affinity: 5, tags: ["hard-sf"], aliases: ["Liu Cixin"] },
      { id: "adrian-tchaikovsky", name: "Adrian Tchaikovsky", tier: "core", affinity: 5, tags: ["alien-biology-uplift"] },
    ]
    expect(findCanonicalAuthor("Derek Kunsken", catalog)?.id).toBe("derek-kunsken")
    expect(findCanonicalAuthor("Liu Cixin", catalog)?.id).toBe("cixin-liu")
    expect(findCanonicalAuthor("A. Tchaikovsky", catalog)?.id).toBe("adrian-tchaikovsky")
    expect(findCanonicalAuthor("Cixin Liu", catalog, ["Liu Cixin"])?.id).toBe("cixin-liu")
  })
})

describe("searchAuthorsLive", () => {
  it("deduplicates variant spellings, ranks exact matches first, and preserves alternateNames", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          docs: [
            {
              key: "OL2A",
              name: "T Kingfisher",
              work_count: 14,
              top_work: "Nettle & Bone",
              top_subjects: ["Fantasy"],
              alternate_names: ["Ursula Vernon"],
            },
            {
              key: "OL1A",
              name: "T. Kingfisher",
              work_count: 42,
              top_work: "A Wizard's Guide to Defensive Baking",
              top_subjects: ["Fantasy", "Fiction"],
            },
            {
              key: "OL3A",
              name: "T. Kingfisher Smith",
              work_count: 200,
              top_work: "Unrelated",
              top_subjects: ["History"],
            },
          ],
        }),
      }))
    )

    const hits = await searchAuthorsLive("T. Kingfisher")
    expect(hits).toHaveLength(2)
    expect(hits[0].name).toBe("T. Kingfisher")
    expect(hits[0].workCount).toBe(42)
    expect(hits[0].alternateNames).toContain("Ursula Vernon")
    expect(hits[0].subjects).toEqual(["Fantasy"])
  })

  it("throws on non-OK HTTP responses so UI surfaces retry controls", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 503,
      }))
    )
    await expect(searchAuthorsLive("Brandon Sanderson")).rejects.toThrow("503")
  })
})

describe("edition languages and non-English filtering", () => {
  it("supports English default, all 5 Nordic languages, and aliases", () => {
    const codes = EDITION_LANGUAGES.map((l) => l.code)
    expect(DEFAULT_EDITION_LANGUAGE).toBe("eng")
    expect(codes).toEqual(expect.arrayContaining(["eng", "swe", "nor", "dan", "fin", "ice", "all"]))

    expect(normalizeEditionLanguage("nob")).toBe("nor")
    expect(normalizeEditionLanguage("nno")).toBe("nor")
    expect(normalizeEditionLanguage("isl")).toBe("ice")
    expect(normalizeEditionLanguage("fra")).toBe("fre")
    expect(normalizeEditionLanguage("deu")).toBe("ger")
    expect(normalizeEditionLanguage("invalid")).toBe("eng")

    expect(olLanguageMatches(["/languages/eng"], "eng")).toBe(true)
    expect(olLanguageMatches(["spa"], "eng")).toBe(false)
    expect(olLanguageMatches(["nob"], "nor")).toBe(true)
    expect(olLanguageMatches(["nno"], "nor")).toBe(true)
    expect(olLanguageMatches(["isl"], "ice")).toBe(true)
    expect(olLanguageMatches(["ice"], "ice")).toBe(true)
    expect(olLanguageMatches(["swe"], "swe")).toBe(true)
    expect(olLanguageMatches(["tur"], "all")).toBe(true)
  })

  it("flags translated, bilingual-slash, and foreign-edition titles while keeping English titles", () => {
    const foreign = [
      "El día de la Trilla",
      "Rüzgar ve Hakikat",
      "Bosque Oscuro / the Dark Forest",
      "Fourth Wing – Flammengeküsst",
      "Elantris (Edition anniversaire)",
      "Elantris (edición ilustrada)",
      "Den mörka skogen",
      "Gestrandet in der Realzeit",
      "Der Friedenskrieg",
      "Pustkowie zwane pokojem",
      "Posledná šanca",
      "Výdech",
      "Die Verwandlung",
      "Kilégzés és más novellák",
      "A méregpohár",
      "Pohár skazy",
      "三体",
    ]
    for (const t of foreign) {
      expect(isLikelyNonEnglishEdition(t), `expected foreign: ${t}`).toBe(true)
    }

    const english = [
      "The Dark Forest",
      "Fourth Wing",
      "Wind and Truth",
      "Elantris",
      "La Belle Sauvage",
      "A Memory Called Empire",
      "The Tainted Cup",
      "Children of Time",
    ]
    for (const t of english) {
      expect(isLikelyNonEnglishEdition(t), `expected English: ${t}`).toBe(false)
    }

    expect(
      isLikelyNonEnglishEdition(
        "Elantris",
        "Eine spannende Geschichte über eine vergessene Stadt und ihre dunklen Geheimnisse für alle Fans."
      )
    ).toBe(true)
  })

  it("canonicalizes edition suffixes and leading articles for deduplication", () => {
    expect(stripEditionSuffix("Elantris (Illustrated Edition)")).toBe("Elantris")
    expect(stripEditionSuffix("Fourth Wing (Large Print)")).toBe("Fourth Wing")
    expect(stripEditionSuffix("Wind and Truth: A Novel")).toBe("Wind and Truth")
    expect(stripEditionSuffix("The Burning God Collector's Edition")).toBe("The Burning God")
    expect(stripEditionSuffix("A Natural History of Dragons: Folio Edition")).toBe("A Natural History of Dragons")
    expect(canonicalWorkTitle("The Dark Forest")).toBe(canonicalWorkTitle("Dark Forest"))
    expect(canonicalWorkTitle("Elantris (10th Anniversary Edition)")).toBe(canonicalWorkTitle("Elantris"))
  })
})

describe("fetchBooksForAuthor language queries, dedupe, and fallback", () => {
  it("queries English by default, strips foreign/duplicate editions, and collapses identical works", async () => {
    const seenUrls: string[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        seenUrls.push(url)
        if (url.includes("openlibrary.org")) {
          return {
            ok: true,
            json: async () => ({
              docs: [
                {
                  key: "/works/OL100W",
                  title: "The Dark Forest",
                  author_name: ["Cixin Liu"],
                  first_publish_year: 2015,
                  cover_i: 111,
                  edition_count: 35,
                  language: ["eng"],
                  isbn: ["9780765377081"],
                },
                {
                  key: "/works/OL101W",
                  title: "Dark Forest",
                  author_name: ["Cixin Liu"],
                  first_publish_year: 2015,
                  edition_count: 3,
                  language: ["eng"],
                },
                {
                  key: "/works/OL102W",
                  title: "Bosque Oscuro / the Dark Forest",
                  author_name: ["Cixin Liu"],
                  first_publish_year: 2016,
                  edition_count: 10,
                  language: ["eng", "spa"],
                },
                {
                  key: "/works/OL103W",
                  title: "The Dark Forest (Large Print)",
                  author_name: ["Cixin Liu"],
                  first_publish_year: 2016,
                  edition_count: 2,
                  language: ["eng"],
                },
                {
                  key: "/works/OL104W",
                  title: "El bosque oscuro",
                  author_name: ["Cixin Liu"],
                  first_publish_year: 2016,
                  edition_count: 12,
                  language: ["spa"],
                },
              ],
            }),
          }
        }
        return {
          ok: true,
          json: async () => ({
            results: [
              {
                trackName: "The Dark Forest: A Novel",
                artistName: "Cixin Liu",
                releaseDate: "2015-08-11T07:00:00Z",
                artworkUrl100: "https://example.com/100x100bb.jpg",
                description: "The second novel in the Remembrance of Earth's Past trilogy, when humanity prepares for contact.",
              },
            ],
          }),
        }
      })
    )

    const books = await fetchBooksForAuthor("Cixin Liu", {
      knownTagKeys: ["hard-sf", "first-contact"],
      authorId: "cixin-liu",
      maxBooks: 4,
    })

    expect(seenUrls.some((u) => u.includes("openlibrary.org") && u.includes("language=eng"))).toBe(true)
    expect(seenUrls.some((u) => u.includes("itunes.apple.com") && u.includes("country=US") && u.includes("lang=en_us"))).toBe(true)
    expect(books).toHaveLength(1)
    expect(books[0].title).toBe("The Dark Forest")
    expect(books[0].cover_url).toBeTruthy()
  })

  it("queries Swedish storefronts when language='swe' and falls back to English when a language yields zero hits", async () => {
    const seenUrls: string[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        seenUrls.push(url)
        if (url.includes("language=swe") || url.includes("country=SE")) {
          return { ok: true, json: async () => ({ docs: [], results: [] }) }
        }
        if (url.includes("openlibrary.org") && url.includes("language=eng")) {
          return {
            ok: true,
            json: async () => ({
              docs: [
                {
                  key: "/works/OL200W",
                  title: "Children of Time",
                  author_name: ["Adrian Tchaikovsky"],
                  first_publish_year: 2015,
                  cover_i: 222,
                  edition_count: 40,
                  language: ["eng"],
                },
              ],
            }),
          }
        }
        return { ok: true, json: async () => ({ results: [] }) }
      })
    )

    const books = await fetchBooksForAuthor("Adrian Tchaikovsky", {
      knownTagKeys: ["alien-biology-uplift"],
      authorId: "adrian-tchaikovsky",
      language: "swe",
    })

    expect(seenUrls.some((u) => u.includes("language=swe"))).toBe(true)
    expect(seenUrls.some((u) => u.includes("country=SE") && u.includes("lang=sv_se"))).toBe(true)
    expect(seenUrls.some((u) => u.includes("language=eng"))).toBe(true)
    expect(books).toHaveLength(1)
    expect(books[0].title).toBe("Children of Time")
  })
})

describe("mergeFetchedBooks, dedupeLiveBooks, and pruneUntouchedLiveBooks", () => {
  const mk = (p: Partial<BookRecord> & { id: string; title: string }): BookRecord => ({
    author: "Brandon Sanderson",
    author_id: "brandon-sanderson",
    release_date: "2024-12-06",
    source_name: "Open Library · Live",
    ...p,
  })

  it("cleans untouched duplicate and foreign live books while preserving curated and user-touched books", () => {
    const curated = mk({ id: "curated-1", title: "Wind and Truth", source_name: "Tor" })
    const dupLive = mk({ id: "live-dup", title: "Wind and Truth (Illustrated Edition)" })
    const foreignLive = mk({ id: "live-tur", title: "Rüzgar ve Hakikat" })
    const foreignRated = mk({ id: "live-rated", title: "El día de la Trilla", rating: 5, reading_status: "read" })

    const { books, removedCount } = dedupeLiveBooks([curated, dupLive, foreignLive, foreignRated], "eng")
    expect(removedCount).toBe(2)
    expect(books.map((b) => b.id)).toEqual(["curated-1", "live-rated"])

    const pruned = pruneUntouchedLiveBooks([curated, dupLive, foreignRated])
    expect(pruned.map((b) => b.id)).toEqual(["curated-1", "live-rated"])
  })

  it("prevents duplicate inserts across edition-suffix variants and shared ol_work", () => {
    const existing = [mk({ id: "b1", title: "The Dark Forest", author: "Cixin Liu", author_id: "cixin-liu", ol_work: "OL1W" })]
    const incoming = [
      mk({ id: "b2", title: "Dark Forest", author: "Cixin Liu", author_id: "cixin-liu" }),
      mk({ id: "b3", title: "Another Title", author: "Cixin Liu", author_id: "cixin-liu", ol_work: "OL1W" }),
      mk({ id: "b4", title: "Death's End", author: "Cixin Liu", author_id: "cixin-liu", ol_work: "OL2W" }),
    ]
    const { books, addedCount } = mergeFetchedBooks(existing, incoming)
    expect(addedCount).toBe(1)
    expect(books.map((b) => b.title)).toEqual(["Death's End", "The Dark Forest"])
  })
})
