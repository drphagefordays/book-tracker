/*
 * Cover lookup for books that have no stored cover_url (or whose stored
 * cover fails to load).
 *
 * 1. ISBN first. When the book carries a valid ISBN (13, or 10 converted to
 *    13), Open Library's edition cover
 *    `https://covers.openlibrary.org/b/isbn/{isbn13}-L.jpg?default=false`
 *    is the first candidate: it is the exact edition, so no fuzzy matching is
 *    needed. `default=false` makes a missing cover a 404 instead of a 1x1
 *    pixel, so the <img> error handler moves on to the next candidate.
 * 2. Text search. Open Library, Google Books and Apple Books are queried in
 *    parallel; every hit must pass the same checks before it becomes a
 *    candidate:
 *   - title: series suffixes "(Series #2)" / "[Series, Book 2]" are stripped,
 *     then the normalised titles must be equal or share >= 75% of their words
 *     (Jaccard), comparing the full title and each side of a
 *     "Title: Subtitle" split.
 *   - author: the surname (last name plus any particles before it: "Le Guin",
 *     "de Bodard", "van Vogt"; hyphenated names kept whole) must appear as a
 *     contiguous run in a hit author, ignoring spaces ("LeGuin" matches), and
 *     when both sides give a first name or initial, the initials must agree
 *     ("Ken Liu" is not "Liu Cixin"). "Surname, Given" is reordered.
 *   - year: the hit must not predate the release year by more than a year.
 *
 * scripts/fetch_covers.py applies the same rules; both are run against the
 * shared table data/fixtures/cover_cases.json so they cannot drift.
 */

export interface CoverQuery {
  title: string
  author: string
  releaseDate?: string
  /** ISBN-13 (or ISBN-10) of the tracked edition; invalid values are ignored. */
  isbn13?: string
  /**
   * Every ISBN the book carries, best first (use `bookIsbns(book)`, i.e.
   * `[isbn13, isbn]`). Tried after `isbn13`; invalid ones and duplicates are
   * dropped. Mirrors `book_isbns` in scripts/fetch_covers.py, so a book whose
   * `isbn13` is malformed still gets its valid legacy `isbn` tried.
   */
  isbns?: (string | null | undefined)[]
}

const STOP = new Set(["the", "a", "an"])

/*
 * Combining marks are every code point of Unicode General Category M
 * (Mn, Mc, Me), not just the U+0300-U+036F block, so "e" + U+1AB0 folds like
 * "é" does. Python uses unicodedata.category(c)[0] == "M": the same set, up
 * to the Unicode version each runtime ships (fixture rows use old marks).
 */
export function normalize(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
}

function words(s: string): string[] {
  return normalize(s)
    .split(" ")
    .filter((w) => w && !STOP.has(w))
}

// --- ISBN -------------------------------------------------------------------

/**
 * A valid ISBN-13 for `raw` (ISBN-13 or ISBN-10, hyphens/spaces allowed), or
 * null. Check digits per ISO 2108: ISBN-13 weights 1,3,1,3...; sum ≡ 0 mod 10.
 * ISBN-10 weights 10..1, sum ≡ 0 mod 11, 'X' = 10 in the last place only.
 * ISBN-10 becomes 978 + first nine digits + a new ISBN-13 check digit.
 */
export function toIsbn13(raw: string | undefined | null): string | null {
  const s = String(raw ?? "").replace(/[\s-]/g, "").toUpperCase()
  if (/^97[89]\d{10}$/.test(s)) {
    const sum = [...s].reduce((acc, c, i) => acc + Number(c) * (i % 2 ? 3 : 1), 0)
    return sum % 10 === 0 ? s : null
  }
  if (/^\d{9}[\dX]$/.test(s)) {
    const sum = [...s].reduce((acc, c, i) => acc + (c === "X" ? 10 : Number(c)) * (10 - i), 0)
    if (sum % 11 !== 0) return null
    const body = "978" + s.slice(0, 9)
    const t = [...body].reduce((acc, c, i) => acc + Number(c) * (i % 2 ? 3 : 1), 0)
    return body + String((10 - (t % 10)) % 10)
  }
  return null
}

/**
 * The valid ISBN-13s among `raw` (13 or 10 digits, any punctuation), in
 * order, without duplicates. Same as Python `book_isbns`.
 */
export function validIsbns(raw: readonly (string | null | undefined)[]): string[] {
  const out: string[] = []
  for (const r of raw) {
    const v = toIsbn13(r)
    if (v && !out.includes(v)) out.push(v)
  }
  return out
}

/** The ISBN fields a book record carries, best first: `isbn13`, then legacy `isbn`. */
export function bookIsbns(book: { isbn13?: string; isbn?: string }): string[] {
  return validIsbns([book.isbn13, book.isbn])
}

/** Open Library's exact-edition cover URL (404 when it has none). */
export function isbnCoverUrl(isbn13: string): string {
  return `https://covers.openlibrary.org/b/isbn/${isbn13}-L.jpg?default=false`
}

// --- title ------------------------------------------------------------------

/** Drop trailing "(Series #2)" / "[Series, Book 2]" groups. */
export function stripSeriesSuffix(title: string): string {
  let t = title.trim()
  for (;;) {
    const next = t.replace(/\s*(\([^()]*\)|\[[^[\]]*\])\s*$/, "").trim()
    if (next === t || !next) return t
    t = next
  }
}

/**
 * Full title plus each side of a "Title: Subtitle" split (first colon, even
 * at position 0), when long enough. A variant whose word list equals an
 * earlier one is dropped (": Heavy Water" and "Heavy Water" are one query).
 * Matching is an any-over-variants test, so dropping duplicates never changes
 * a match; it only saves a network request. Python `title_variants` is identical.
 */
export function titleVariants(title: string): string[] {
  const base = stripSeriesSuffix(title)
  const out = [base]
  const i = base.indexOf(":")
  if (i >= 0) {
    const head = base.slice(0, i).trim()
    const tail = base.slice(i + 1).trim()
    if (words(head).length >= 2 || normalize(head).length >= 6) out.push(head)
    if (words(tail).length >= 2) out.push(tail)
  }
  const seen = new Set<string>()
  return out.filter((v) => {
    const k = words(v).join(" ")
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
}

function jaccard(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0
  const A = new Set(a)
  const B = new Set(b)
  let inter = 0
  for (const w of A) if (B.has(w)) inter++
  return inter / (A.size + B.size - inter)
}

export function titleMatches(bookTitle: string, hitTitle: string): boolean {
  const mine = titleVariants(bookTitle).map(words)
  const theirs = titleVariants(hitTitle).map(words)
  return mine.some((m) =>
    theirs.some((t) => m.join(" ") === t.join(" ") || jaccard(m, t) >= 0.75)
  )
}

// --- author -----------------------------------------------------------------

/** Lower-case particles that belong to the surname ("Le Guin", "van Vogt"). */
const PARTICLES = new Set([
  "de", "da", "di", "del", "della", "des", "du", "dos", "das", "do",
  "le", "la", "van", "von", "der", "den", "ter", "ten", "st", "saint",
  "al", "el", "bin", "ibn",
])
/** Generational suffixes, never a surname. */
const SUFFIXES = new Set(["jr", "sr", "ii", "iii", "iv"])

export interface NameParts {
  /** Given names / initials, normalised, one entry per word. */
  given: string[]
  /** Surname words, normalised; hyphenated parts are separate words. */
  surname: string[]
}

/**
 * Split an author name into given names and surname. Rules: "Surname, Given"
 * is reordered; generational suffixes are dropped; the surname is the last
 * name unit (a hyphenated unit stays whole) plus any particle units directly
 * before it, but the first unit is always kept as a given name, so "Da Chen"
 * has surname "chen". A single-name author ("Moebius") has no given name.
 */
export function splitAuthorName(name: string): NameParts {
  let raw = name.trim()
  const parts = raw
    .split(",")
    .map((p) => p.trim())
    .filter((p) => p && !SUFFIXES.has(normalize(p)))
  raw = parts.length === 2 ? `${parts[1]} ${parts[0]}` : parts.join(" ")
  // Units are whitespace/period separated; a hyphenated unit keeps its parts together.
  const units = raw
    .split(/[\s.]+/)
    .map((u) => normalize(u).split(" ").filter(Boolean))
    .filter((u) => u.length)
  while (units.length > 1 && units[units.length - 1].length === 1 && SUFFIXES.has(units[units.length - 1][0]))
    units.pop()
  if (!units.length) return { given: [], surname: [] }
  let start = units.length - 1
  while (start > 1 && units[start - 1].length === 1 && PARTICLES.has(units[start - 1][0])) start--
  return { given: units.slice(0, start).flat(), surname: units.slice(start).flat() }
}

/** Split a hit's author field that lists several people ("A & B", "A; B"). */
function splitAuthorList(authors: string[]): string[] {
  return authors.flatMap((a) => a.split(/\s*(?:&|;|\band\b)\s*/i)).filter((a) => a.trim())
}

export function authorMatches(bookAuthor: string, hitAuthors: string[]): boolean {
  const mine = splitAuthorName(bookAuthor)
  if (!mine.surname.length) return false
  const key = mine.surname.join("")
  return splitAuthorList(hitAuthors).some((a) => {
    const p = splitAuthorName(a)
    const toks = [...p.given, ...p.surname]
    for (let i = 0; i < toks.length; i++) {
      for (let j = i + 1; j <= toks.length && j - i <= 4; j++) {
        if (toks.slice(i, j).join("") !== key) continue
        const theirGiven = [...toks.slice(0, i), ...toks.slice(j)]
        if (!mine.given.length || !theirGiven.length) return true
        if (theirGiven.some((g) => g[0] === mine.given[0][0])) return true
      }
    }
    return false
  })
}

/** Surname as a search term, e.g. "Le Guin" → "le guin". */
export function surnameOf(author: string): string {
  return splitAuthorName(author).surname.join(" ") || author
}

// --- year -------------------------------------------------------------------

/**
 * The year a date-ish value starts with: exactly four ASCII digits at the
 * start ("2027", 2027, "2027-06-15"), else null. "20a7", " 2027", "27" and
 * missing values are unparseable. Python `parse_year` is identical (the old
 * parseInt/int() pair disagreed on prefixes like "20a7").
 */
export function parseYear(v: unknown): number | null {
  const m = /^[0-9]{4}/.exec(String(v ?? ""))
  return m ? Number(m[0]) : null
}

/** Hit year >= release year - 1; an unparseable year on either side passes. */
export function yearOk(releaseDate: string | undefined, hitYear: unknown): boolean {
  const mine = parseYear(releaseDate)
  const theirs = parseYear(hitYear)
  if (mine === null || theirs === null) return true
  return theirs >= mine - 1
}

/** Does a text-search hit describe this book? (title, author and year rules) */
export function hitMatches(
  q: Pick<CoverQuery, "title" | "author" | "releaseDate">,
  title: string,
  authors: string[],
  year: unknown
): boolean {
  return titleMatches(q.title, title) && authorMatches(q.author, authors) && yearOk(q.releaseDate, year)
}

const accept = hitMatches

async function getJson(url: string, signal: AbortSignal): Promise<unknown> {
  const res = await fetch(url, { signal })
  if (!res.ok) throw new Error(`${res.status}`)
  return res.json()
}

async function fromOpenLibrary(q: CoverQuery, signal: AbortSignal): Promise<string[]> {
  const out: string[] = []
  for (const t of titleVariants(q.title)) {
    const url =
      "https://openlibrary.org/search.json?" +
      new URLSearchParams({
        title: t,
        author: q.author,
        limit: "10",
        fields: "title,subtitle,author_name,cover_i,first_publish_year",
      })
    try {
      const data = (await getJson(url, signal)) as {
        docs?: {
          title?: string
          subtitle?: string
          author_name?: string[]
          cover_i?: number
          first_publish_year?: number
        }[]
      }
      for (const d of data.docs ?? []) {
        if (typeof d.cover_i !== "number" || d.cover_i <= 0) continue
        const full = d.subtitle ? `${d.title}: ${d.subtitle}` : d.title ?? ""
        if (!accept(q, full, d.author_name ?? [], d.first_publish_year)) continue
        out.push(`https://covers.openlibrary.org/b/id/${d.cover_i}-L.jpg`)
      }
    } catch {
      // try the next variant
    }
    if (out.length) break
  }
  return out
}

async function fromGoogleBooks(q: CoverQuery, signal: AbortSignal): Promise<string[]> {
  const out: string[] = []
  const surname = surnameOf(q.author)
  for (const t of titleVariants(q.title)) {
    const url =
      "https://www.googleapis.com/books/v1/volumes?" +
      new URLSearchParams({
        q: `intitle:"${t}" inauthor:"${surname}"`,
        maxResults: "10",
        printType: "books",
      })
    try {
      const data = (await getJson(url, signal)) as {
        items?: {
          volumeInfo?: {
            title?: string
            subtitle?: string
            authors?: string[]
            publishedDate?: string
            imageLinks?: { thumbnail?: string; smallThumbnail?: string }
          }
        }[]
      }
      for (const item of data.items ?? []) {
        const v = item.volumeInfo ?? {}
        const img = v.imageLinks?.thumbnail || v.imageLinks?.smallThumbnail
        if (!img) continue
        const full = v.subtitle ? `${v.title}: ${v.subtitle}` : v.title ?? ""
        if (!accept(q, full, v.authors ?? [], v.publishedDate)) continue
        out.push(img.replace(/^http:/, "https:").replace("&edge=curl", ""))
      }
    } catch {
      // try the next variant
    }
    if (out.length) break
  }
  return out
}

async function fromAppleBooks(q: CoverQuery, signal: AbortSignal): Promise<string[]> {
  const url =
    "https://itunes.apple.com/search?" +
    new URLSearchParams({ term: `${q.title} ${q.author}`, media: "ebook", limit: "10" })
  try {
    const data = (await getJson(url, signal)) as {
      results?: {
        trackName?: string
        artistName?: string
        releaseDate?: string
        artworkUrl100?: string
      }[]
    }
    return (data.results ?? [])
      .filter(
        (r) =>
          r.artworkUrl100 && accept(q, r.trackName ?? "", [r.artistName ?? ""], r.releaseDate)
      )
      .map((r) => r.artworkUrl100!.replace(/\/\d+x\d+bb\./, "/600x600bb."))
  } catch {
    return []
  }
}

/** Verified candidate cover URLs, best first, without duplicates. */
export async function lookupCoverCandidates(
  q: CoverQuery,
  signal: AbortSignal
): Promise<string[]> {
  const isbns = validIsbns([q.isbn13, ...(q.isbns ?? [])])
  const lists = await Promise.all([
    fromOpenLibrary(q, signal),
    fromAppleBooks(q, signal),
    fromGoogleBooks(q, signal),
  ])
  return [...new Set([...isbns.map(isbnCoverUrl), ...lists.flat()])]
}

/*
 * A loaded image is only a cover if it is a real, portrait-shaped picture.
 * This rejects Open Library's 1x1 "no cover" pixel and the square or wide
 * "image not available" placeholders some sources return.
 */
export function looksLikeCover(img: Pick<HTMLImageElement, "naturalWidth" | "naturalHeight">): boolean {
  const w = img.naturalWidth
  const h = img.naturalHeight
  if (w < 40 || h < 60) return false
  const ratio = h / w
  return ratio >= 1.15 && ratio <= 2.0
}

// --- browser cache (shared by book-cover.tsx and orbital-trajectory.tsx) ----

/**
 * localStorage key of the cover cache. v4: ISBN-first lookups. Bump it (here
 * only; both components import it) when a rule change could make a cached
 * list hold a cover that the new rules reject, or old wrong covers persist up
 * to the 30-day hit TTL.
 */
export const COVER_CACHE_KEY = "perihelion_cover_cache_v4"

/**
 * Cached candidate URLs for one book from the raw localStorage value
 * (`{[bookId]: {urls, at}}`), or [] for a missing/corrupt entry. Non-string
 * entries are dropped. No TTL check: callers that only display (the orbit)
 * may show a stale hit; BookCover re-looks-up on expiry.
 */
export function cachedCoverUrls(raw: string | null, bookId: string): string[] {
  if (!raw) return []
  try {
    const urls = (JSON.parse(raw) as Record<string, { urls?: unknown }> | null)?.[bookId]?.urls
    return Array.isArray(urls) ? urls.filter((u): u is string => typeof u === "string" && u !== "") : []
  } catch {
    return []
  }
}

/**
 * The order to try images in: the stored `cover_url` first (when present),
 * then cached lookups, without duplicates. The same order BookCover uses.
 * A display walks this list on <img> error or a failed `looksLikeCover`
 * and shows the placeholder when it runs out.
 */
export function coverChain(coverUrl: string | undefined | null, cached: readonly string[]): string[] {
  const out: string[] = coverUrl ? [coverUrl] : []
  for (const u of cached) if (!out.includes(u)) out.push(u)
  return out
}
