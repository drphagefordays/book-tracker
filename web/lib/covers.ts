/*
 * Cover lookup for books that have no stored cover_url (or whose stored
 * cover fails to load). Three sources are queried in parallel: Open Library,
 * Google Books and Apple Books. Every hit must pass the same checks before it
 * becomes a candidate, so a search that returns "a book by this author" no
 * longer becomes the cover:
 *
 *   - title: the normalised titles must be equal, or share at least 75% of
 *     their words (Jaccard), comparing the full title and each side of a
 *     "Title: Subtitle" split. The old code cut titles at the colon, so
 *     "D: Heavy Water" searched for "D" and took the first Stephenson hit.
 *   - author: the author's surname must appear in the hit's author list.
 *   - year: the hit must not predate the book's release year by more than a
 *     year, which rejects older books with the same or a similar name.
 *
 * scripts/fetch_covers.py applies the same rules when it bakes covers into
 * data/books.json.
 */

export interface CoverQuery {
  title: string
  author: string
  releaseDate?: string
}

const STOP = new Set(["the", "a", "an"])

export function normalize(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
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

/** Full title plus each side of a "Title: Subtitle" split, when long enough. */
export function titleVariants(title: string): string[] {
  const out = [title]
  const i = title.indexOf(":")
  if (i > 0) {
    const head = title.slice(0, i).trim()
    const tail = title.slice(i + 1).trim()
    if (words(head).length >= 2 || normalize(head).length >= 6) out.push(head)
    if (words(tail).length >= 2) out.push(tail)
  }
  return out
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

export function authorMatches(bookAuthor: string, hitAuthors: string[]): boolean {
  const parts = words(bookAuthor)
  const surname = parts[parts.length - 1]
  if (!surname) return false
  return hitAuthors.some((a) => words(a).includes(surname))
}

export function yearOk(releaseDate: string | undefined, hitYear: unknown): boolean {
  const mine = parseInt(String(releaseDate ?? "").slice(0, 4), 10)
  const theirs = parseInt(String(hitYear ?? "").slice(0, 4), 10)
  if (!Number.isFinite(mine) || !Number.isFinite(theirs)) return true
  return theirs >= mine - 1
}

function accept(q: CoverQuery, title: string, authors: string[], year: unknown) {
  return titleMatches(q.title, title) && authorMatches(q.author, authors) && yearOk(q.releaseDate, year)
}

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
  const surname = words(q.author).pop() ?? q.author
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
  const lists = await Promise.all([
    fromOpenLibrary(q, signal),
    fromAppleBooks(q, signal),
    fromGoogleBooks(q, signal),
  ])
  return [...new Set(lists.flat())]
}

/*
 * A loaded image is only a cover if it is a real, portrait-shaped picture.
 * This rejects Open Library's 1x1 "no cover" pixel and the square or wide
 * "image not available" placeholders some sources return.
 */
export function looksLikeCover(img: HTMLImageElement): boolean {
  const w = img.naturalWidth
  const h = img.naturalHeight
  if (w < 40 || h < 60) return false
  const ratio = h / w
  return ratio >= 1.15 && ratio <= 2.0
}
