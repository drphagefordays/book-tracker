/*
 * Series: which series a book belongs to, its reading order, what to read
 * next, which entries you skipped, whether the series is finished, and the
 * `series:continuation` signal the preference model uses.
 *
 * Detection order (never overridden): the explicit `series` / `series_number`
 * fields the scanner fills (Wikidata P179 + P1545, Open Library), then cue
 * phrases in the title and synopsis. Each cue carries a confidence: the
 * probability, set by hand, that a match of that cue names a real series.
 * There is no labelled corpus to calibrate them on (28 books, most with
 * explicit fields), so they are ordinal judgements, not fitted numbers; the
 * tests pin the order and the 0.5 cut-off. The approach is the classic
 * high-precision pattern bootstrapping of Hearst (1992, COLING, "Automatic
 * acquisition of hyponyms from large text corpora"): a small set of lexical
 * templates, each trusted according to how rarely it fires by accident.
 */
import type { BookRecord } from "./types"
import { slugify } from "./scoring"

export interface SeriesInfo {
  name: string
  /** Position in the series (may be fractional, e.g. 2.5 for a novella). */
  number?: number
  /** 1 for explicit fields; otherwise the cue's hand-set precision (see SERIES_CUES). */
  confidence: number
  source: "explicit" | "pattern"
  /** Which cue matched (for debugging and tests). */
  cue: string
  /** The text says this is the last entry ("finale", "concluding volume"). */
  final?: boolean
  /** Planned length from a noun like "trilogy" (3) or "quintet" (5). */
  size?: number
  /** For "sequel to X": the title X as written. */
  sequelTo?: string
}

/**
 * A detection must reach this confidence to count as a series (seriesOf,
 * seriesIndex, follows). Below it, `detectSeries` still reports the guess.
 */
export const SERIES_MIN_CONFIDENCE = 0.5

/**
 * Hand-set precision of each cue (see the header comment). Order matters more
 * than the values: numbered + series noun ("Book 5 in the X series") almost
 * never fires by accident; a bare "A X Novel" sometimes names a publisher's
 * marketing line; an unresolved "sequel to X" names a book, not a series, so
 * it stays below the cut-off.
 */
export const SERIES_CUES = {
  numberedNoun: 0.95,
  bracketed: 0.9,
  ordinalNoun: 0.9,
  openingNoun: 0.9,
  numbered: 0.8,
  opening: 0.75,
  launches: 0.8,
  sequelResolved: 0.8,
  aNovel: 0.6,
  ordinalArticle: 0.6,
  ordinalBare: 0.4,
  sequelUnresolved: 0.35,
} as const

export function seriesKey(name: string): string {
  return slugify(name)
}

/* ---------- number words ---------- */

const NUMBER_WORDS = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"]
const ORDINAL_WORDS = [
  "first",
  "second",
  "third",
  "fourth",
  "fifth",
  "sixth",
  "seventh",
  "eighth",
  "ninth",
  "tenth",
  "eleventh",
  "twelfth",
]
const FINAL_WORDS = ["final", "last", "concluding", "closing"]
const SIZE_NOUNS: Record<string, number> = {
  duology: 2,
  trilogy: 3,
  tetralogy: 4,
  quartet: 4,
  quintet: 5,
  sextet: 6,
  septet: 7,
  octet: 8,
}

/** "book" → "[Bb]ook": case-insensitive first letter without the /i flag (names must stay capitalised). */
const ci = (w: string) => `[${w[0].toUpperCase()}${w[0]}]${w.slice(1)}`
const alt = (ws: string[]) => ws.map(ci).join("|")

const ROMAN = "X{0,1}(?:IX|IV|V?I{1,3}|V)|X"
const NUM = `(?<num>\\d+(?:\\.\\d+)?|${alt(NUMBER_WORDS)}|${ROMAN})`
const ORD = `(?<ord>${alt(ORDINAL_WORDS)}|${alt(FINAL_WORDS)}|\\d+(?:st|nd|rd|th))`

function romanValue(s: string): number | undefined {
  const v: Record<string, number> = { I: 1, V: 5, X: 10 }
  if (!/^[IVX]+$/.test(s)) return undefined
  let total = 0
  for (let i = 0; i < s.length; i++) {
    const cur = v[s[i]]
    const next = v[s[i + 1]] ?? 0
    total += cur < next ? -cur : cur
  }
  return total
}

/** "3", "2.5", "three", "III" → number. */
export function parseSeriesNumber(token: string): number | undefined {
  const t = token.trim()
  if (/^\d+(?:\.\d+)?$/.test(t)) return Number(t)
  const w = NUMBER_WORDS.indexOf(t.toLowerCase())
  if (w >= 0) return w + 1
  return romanValue(t)
}

/** "third" → 3, "3rd" → 3, "final" → undefined. */
function parseOrdinal(token: string): number | undefined {
  const t = token.toLowerCase()
  const i = ORDINAL_WORDS.indexOf(t)
  if (i >= 0) return i + 1
  const m = t.match(/^(\d+)(?:st|nd|rd|th)$/)
  return m ? Number(m[1]) : undefined
}

/* ---------- name grammar ---------- */

/** A capitalised word (allows apostrophes, hyphens, digits: "Captive's", "Freeze-Frame", "2001"). */
const W = `[A-Z0-9][\\w'’\\-]*`
/** Lower-case joiners allowed inside a name: "Children of Time", "Sword and Laser". */
const JOIN = `(?:of|the|and|in|a|an|to|at|on|for|de|von|van)`
const NAME = `(?<name>${W}(?:\\s+(?:${JOIN}\\s+)?${W})*)`
/** "Ian McDonald's " before the series name (never "The Captive's", which is the name itself). */
const POSSESSIVE = `(?:(?!The\\s)(?:${W}\\s+)*${W}['’]s\\s+)?`
/** Up to two lower-case descriptors before the name ("acclaimed", "hard-science corporate-feudal"); never "a"/"an". */
const DESC_BEFORE = `(?:(?!an?\\s)[a-z][\\w\\-]*\\s+){0,2}`
/** Up to two lower-case descriptors between the name and its noun ("space opera saga"). */
const DESC_AFTER = `(?:[a-z][\\w\\-]*\\s+){0,2}`
const NOUN = `(?<noun>series|saga|sequence|cycle|chronicles|universe|novella line|line|${Object.keys(SIZE_NOUNS).join("|")})\\b`
const ARTICLE = `(?<art>(?:the|his|her|their|its)\\s+)?`
const TAIL = `${ARTICLE}${POSSESSIVE}${DESC_BEFORE}${NAME}(?:\\s+${DESC_AFTER}${NOUN})?`

const ENTRY = `(?:${alt(["book", "volume", "part", "installment", "instalment", "entry", "novel", "novella", "episode", "title", "adventure"])}|[Vv]ol\\.)`

const RE = {
  numbered: new RegExp(`\\b${ENTRY}\\s+#?${NUM}(?:\\s+and\\s+[a-z]+)?,?\\s+(?:in|of)\\s+${TAIL}`),
  ordinal: new RegExp(`\\b${ORD}\\s+(?:full-length\\s+)?(?<entry>${ENTRY})\\s+(?:in|of)\\s+${TAIL}`),
  opening: new RegExp(`\\b(?:${alt(["opening", "inaugural", "debut"])})\\s+${ENTRY}\\s+(?:in|of)\\s+${TAIL}`),
  launches: new RegExp(
    `\\b(?:${alt(["launches", "begins", "starts", "opens"])}|[Kk]icks off)\\s+(?:the|a|an)\\s+(?:new\\s+|brand-new\\s+)?${POSSESSIVE}${DESC_BEFORE}${NAME}\\s+${DESC_AFTER}${NOUN}`,
  ),
  bracketed: new RegExp(
    `\\(\\s*${NAME}\\s*(?:,\\s*|\\s+)(?:#|${ci("book")}\\s+|${ci("volume")}\\s+|[Vv]ol\\.\\s*)${NUM}\\s*\\)`,
  ),
  aNovel: new RegExp(`(?:^|[\\s(—–:-])(?<paren>\\()?[Aa]n?\\s+(?<name>(?:${W}\\s+){1,3})Novel(?:la)?\\b`),
  sequel: new RegExp("\\b[Ss]equel to\\s+(?<rest>.{1,120})"),
}

/** Words that make "A ___ Novel" a blurb adjective rather than a series name. */
const A_NOVEL_STOP = new Set(
  (
    "new major standalone stand-alone debut first final hugo nebula locus clarke award award-winning " +
    "bestselling best-selling sunday york times usa today gripping brilliant stunning thrilling " +
    "groundbreaking breathtaking dazzling graphic short brand brand-new science fiction fantasy sf " +
    "historical literary mystery thriller gothic space epic hard climate dystopian horror romance " +
    "spy crime post-apocalyptic military original classic powerful timely"
  ).split(" "),
)

/** Names that are really a number or a pronoun ("Part One of Three", "Book 2 of It"). */
const NAME_STOP = new Set([...NUMBER_WORDS, "i", "it", "this", "that", "these", "those"])

function cleanName(raw: string): string | undefined {
  let name = raw
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[,:;]+$/, "")
  name = name.replace(/\s+Series$/, "")
  if (!name || NAME_STOP.has(name.toLowerCase()) || /^\d+$/.test(name)) return undefined
  return name
}

const NAME_NOUN_SUFFIX = /\s(?:Saga|Series|Cycle|Sequence|Chronicles|Trilogy|Duology|Quartet|Quintet|Tetralogy)$/

function sizeOf(noun: string | undefined, name: string, text: string): number | undefined {
  const n = noun?.toLowerCase()
  if (n && SIZE_NOUNS[n]) return SIZE_NOUNS[n]
  const m = name.match(/\s(Duology|Trilogy|Tetralogy|Quartet|Quintet|Sextet)$/)
  if (m) return SIZE_NOUNS[m[1].toLowerCase()]
  // "the acclaimed Tyrant Philosophers quintet" may sit outside the matched span.
  const k = Object.keys(SIZE_NOUNS).find((s) => new RegExp(`\\b${s}\\b`, "i").test(text))
  return k ? SIZE_NOUNS[k] : undefined
}

const FINAL_CUE =
  /\b(?:finale|final (?:book|volume|novel|installment|instalment|entry|chapter)|concluding (?:volume|book|novel|installment)|last (?:book|volume|novel) in)\b/i

type Candidate = SeriesInfo

function fromTail(
  g: Record<string, string | undefined>,
  cue: string,
  withNoun: number,
  without: number,
  text: string,
): Candidate | null {
  const name = cleanName(g.name ?? "")
  if (!name) return null
  const hasNoun = Boolean(g.noun) || NAME_NOUN_SUFFIX.test(name)
  return {
    name,
    confidence: hasNoun ? withNoun : without,
    source: "pattern",
    cue,
    size: sizeOf(g.noun, name, text),
  }
}

/** Titles of the other books, longest first, for resolving "sequel to X". */
function titleIndex(books: BookRecord[] | undefined, self: BookRecord): BookRecord[] {
  return (books ?? []).filter((b) => b.id !== self.id && b.title).sort((a, b) => b.title.length - a.title.length)
}

function detectInText(text: string, book: BookRecord, books?: BookRecord[]): Candidate[] {
  const out: Candidate[] = []
  const g = (m: RegExpMatchArray | null) => (m?.groups ?? null) as Record<string, string | undefined> | null

  const num = g(text.match(RE.numbered))
  if (num) {
    const c = fromTail(num, "numbered", SERIES_CUES.numberedNoun, SERIES_CUES.numbered, text)
    if (c) out.push({ ...c, number: parseSeriesNumber(num.num!) })
  }

  const ord = g(text.match(RE.ordinal))
  if (ord) {
    // "the second novella in X" counts novellas, not positions in the main sequence.
    const n = /^novella$/i.test(ord.entry ?? "") ? undefined : parseOrdinal(ord.ord!)
    const isFinal = FINAL_WORDS.includes(ord.ord!.toLowerCase())
    const c = fromTail(
      ord,
      "ordinal",
      SERIES_CUES.ordinalNoun,
      ord.art?.trim().toLowerCase() === "the" ? SERIES_CUES.ordinalArticle : SERIES_CUES.ordinalBare,
      text,
    )
    if (c) out.push({ ...c, number: n, final: isFinal || undefined })
  }

  const open = g(text.match(RE.opening))
  if (open) {
    const c = fromTail(open, "opening", SERIES_CUES.openingNoun, SERIES_CUES.opening, text)
    if (c) out.push({ ...c, number: 1 })
  }

  const launch = g(text.match(RE.launches))
  if (launch) {
    const c = fromTail(launch, "launches", SERIES_CUES.launches, SERIES_CUES.launches, text)
    if (c) out.push({ ...c, number: 1 })
  }

  const br = g(text.match(RE.bracketed))
  if (br) {
    const name = cleanName(br.name ?? "")
    if (name) {
      out.push({
        name,
        number: parseSeriesNumber(br.num!),
        confidence: SERIES_CUES.bracketed,
        source: "pattern",
        cue: "bracketed",
        size: sizeOf(undefined, name, text),
      })
    }
  }

  const an = g(text.match(RE.aNovel))
  if (an) {
    const words = (an.name ?? "").trim().split(/\s+/)
    const name = cleanName(an.name ?? "")
    if (name && !words.some((w) => A_NOVEL_STOP.has(w.toLowerCase()))) {
      out.push({
        name,
        confidence: SERIES_CUES.aNovel,
        source: "pattern",
        cue: "a-novel",
      })
    }
  }

  const seq = g(text.match(RE.sequel))
  if (seq) {
    const rest = seq.rest!
    const hit = titleIndex(books, book).find((b) => rest.includes(b.title))
    const prev = hit ? detectSeries(hit, { books: undefined }) : null
    if (hit && prev && prev.confidence >= SERIES_MIN_CONFIDENCE) {
      const n = prev.number !== undefined && Number.isInteger(prev.number) ? prev.number + 1 : undefined
      out.push({
        name: prev.name,
        number: n,
        confidence: Math.min(SERIES_CUES.sequelResolved, prev.confidence),
        source: "pattern",
        cue: "sequel",
        sequelTo: hit.title,
      })
    } else {
      const t = rest.match(new RegExp(`^(?:the\\s+)?${NAME}`))
      const title = t?.groups?.name ? cleanName(t.groups.name) : undefined
      if (title) {
        out.push({
          name: title,
          number: 2,
          confidence: SERIES_CUES.sequelUnresolved,
          source: "pattern",
          cue: "sequel",
          sequelTo: title,
        })
      }
    }
  }
  return out
}

/** Key that ignores a leading "The" and a trailing generic noun, to compare explicit and detected names. */
export function looseSeriesKey(name: string): string {
  return seriesKey(name)
    .replace(/^the-/, "")
    .replace(/-(series|saga|cycle|sequence|chronicles|universe|trilogy|duology|quartet|quintet)$/, "")
}

export interface DetectOptions {
  /** Other books, to resolve "sequel to <title>". */
  books?: BookRecord[]
}

/**
 * Best series guess for a book, with its confidence. Explicit fields win and
 * are never changed; a cue may only fill a missing number (when it names the
 * same series) or a missing name (when only `series_number` is set).
 */
export function detectSeries(book: BookRecord, opts: DetectOptions = {}): SeriesInfo | null {
  const text = [book.title ?? "", book.synopsis ?? ""].join("\n")
  const cands = detectInText(text, book, opts.books).sort((a, b) => b.confidence - a.confidence)
  const isFinal = FINAL_CUE.test(book.synopsis ?? "")

  if (book.series) {
    const explicit: SeriesInfo = {
      name: book.series,
      number: book.series_number,
      confidence: 1,
      source: "explicit",
      cue: "explicit",
    }
    const same = cands.find((c) => looseSeriesKey(c.name) === looseSeriesKey(book.series!))
    if (same) {
      if (explicit.number === undefined && same.number !== undefined) explicit.number = same.number
      if (same.size) explicit.size = same.size
    }
    if (isFinal || same?.final) explicit.final = true
    return explicit
  }

  const best = cands[0]
  if (!best) return null
  const out: SeriesInfo = { ...best }
  if (book.series_number !== undefined) out.number = book.series_number
  if (isFinal) out.final = true
  if (out.final === undefined) delete out.final
  return out
}

/**
 * The book's series if it is explicit or detected with at least
 * SERIES_MIN_CONFIDENCE, else null.
 */
export function seriesOf(book: BookRecord, books?: BookRecord[]): SeriesInfo | null {
  const s = detectSeries(book, { books })
  return s && s.confidence >= SERIES_MIN_CONFIDENCE ? s : null
}

/* ---------- reading order ---------- */

export interface SeriesGroup {
  key: string
  name: string
  books: BookRecord[]
}

function readingOrder(list: BookRecord[], info: Map<string, SeriesInfo>): BookRecord[] {
  const n = (b: BookRecord) => info.get(b.id)?.number ?? 999
  return [...list].sort(
    (a, b) =>
      n(a) - n(b) || (a.release_date || "9999").localeCompare(b.release_date || "9999") || a.id.localeCompare(b.id),
  )
}

/** All series present in the data, with their books in reading order. */
export function seriesIndex(books: BookRecord[]): SeriesGroup[] {
  const map = new Map<string, SeriesGroup & { explicit: boolean }>()
  const info = new Map<string, SeriesInfo>()
  for (const b of books) {
    const s = seriesOf(b, books)
    if (!s) continue
    info.set(b.id, s)
    const k = seriesKey(s.name)
    const cur = map.get(k)
    if (!cur)
      map.set(k, {
        key: k,
        name: s.name,
        books: [b],
        explicit: s.source === "explicit",
      })
    else {
      cur.books.push(b)
      // Prefer the scanner's spelling of the name.
      if (!cur.explicit && s.source === "explicit") Object.assign(cur, { name: s.name, explicit: true })
    }
  }
  return [...map.values()]
    .map(({ key, name, books: list }) => ({
      key,
      name,
      books: readingOrder(list, info),
    }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

/** The books of one series (by name or key), in reading order. */
export function seriesBooks(series: string, books: BookRecord[]): BookRecord[] {
  const k = seriesKey(series)
  return seriesIndex(books).find((s) => s.key === k)?.books ?? []
}

const isDone = (b: BookRecord) => b.reading_status === "read" || b.reading_status === "dnf"

/**
 * Is the date on or before `today`? Partial dates ("2027", "2027-05") count
 * as out only once the whole period has passed.
 */
export function isReleased(date: string | undefined, today: string): boolean | undefined {
  if (!date) return undefined
  const d = date.trim()
  if (/^\d{4}-\d{2}-\d{2}/.test(d)) return d.slice(0, 10) <= today
  if (/^\d{4}-\d{2}$/.test(d)) return `${d}-31` <= today
  if (/^\d{4}$/.test(d)) return `${d}-12-31` <= today
  return undefined
}

export interface NextUnread {
  book: BookRecord
  number?: number
  /** Out by `today` (undefined if the date is missing or unparseable). */
  released?: boolean
}

/**
 * The first book in reading order you haven't read or abandoned. Main
 * entries (whole or missing numbers) come first; novellas numbered x.5 are
 * optional and only suggested once every main entry is done.
 */
export function nextUnread(series: string, books: BookRecord[], today: string): NextUnread | null {
  const list = seriesBooks(series, books)
  const open = list.filter((b) => !isDone(b))
  const main = open.find((b) => {
    const n = seriesOf(b, books)?.number
    return n === undefined || Number.isInteger(n)
  })
  const pick = main ?? open[0]
  if (!pick) return null
  return {
    book: pick,
    number: seriesOf(pick, books)?.number,
    released: isReleased(pick.release_date, today),
  }
}

export interface SeriesGap {
  number: number
  /** "announced": the radar has this entry (unread); "unknown": no book with this number in the data. */
  status: "announced" | "unknown"
  book?: BookRecord
}

/**
 * Whole-numbered entries below the highest one you've read that you haven't
 * read ("you read 1 and 3 but not 2"). Abandoned books are not gaps, and
 * x.5 novellas never are.
 */
export function gaps(series: string, books: BookRecord[]): SeriesGap[] {
  const list = seriesBooks(series, books)
  const byNumber = new Map<number, BookRecord>()
  const done = new Set<number>()
  let maxRead = 0
  for (const b of list) {
    const n = seriesOf(b, books)?.number
    if (n === undefined || !Number.isInteger(n)) continue
    if (!byNumber.has(n) || isDone(b)) byNumber.set(n, b)
    if (isDone(b)) done.add(n)
    if (b.reading_status === "read") maxRead = Math.max(maxRead, n)
  }
  const out: SeriesGap[] = []
  for (let n = 1; n < maxRead; n++) {
    if (done.has(n)) continue
    const b = byNumber.get(n)
    out.push(b ? { number: n, status: "announced", book: b } : { number: n, status: "unknown" })
  }
  return out
}

export interface SeriesStatus {
  /**
   * complete: the final entry (by "finale" cue or planned size) is out;
   * next-announced: an entry is dated after `today`;
   * ongoing: everything known is out and nothing is announced.
   */
  state: "complete" | "next-announced" | "ongoing"
  /** Planned length, from "trilogy"/"quintet" or the finale's number. */
  size?: number
  /** The soonest upcoming entry. */
  next?: { book: BookRecord; number?: number; date: string; final: boolean }
  /** Highest number known in the data. */
  latestNumber?: number
}

export function seriesStatus(series: string, books: BookRecord[], today: string): SeriesStatus {
  const list = seriesBooks(series, books)
  const infos = list.map((b) => ({ b, s: seriesOf(b, books)! }))
  let size: number | undefined
  let finalNumber: number | undefined
  let finalBook: BookRecord | undefined
  let latestNumber: number | undefined
  for (const { b, s } of infos) {
    if (s.size) size = Math.max(size ?? 0, s.size)
    if (s.number !== undefined) latestNumber = Math.max(latestNumber ?? 0, s.number)
    if (s.final) {
      finalBook = b
      finalNumber = s.number
    }
  }
  if (size === undefined && finalNumber !== undefined && Number.isInteger(finalNumber)) size = finalNumber

  const upcoming = infos
    .filter(({ b }) => isReleased(b.release_date, today) === false)
    .sort((a, b) => (a.b.release_date || "").localeCompare(b.b.release_date || ""))
  const first = upcoming[0]
  const next = first
    ? {
        book: first.b,
        number: first.s.number,
        date: first.b.release_date,
        final: first.b === finalBook || (size !== undefined && first.s.number === size),
      }
    : undefined

  const finalOut = (() => {
    if (finalBook) return isReleased(finalBook.release_date, today) === true
    if (size === undefined) return false
    const have = new Set(infos.filter(({ b }) => isReleased(b.release_date, today) === true).map(({ s }) => s.number))
    return have.has(size)
  })()

  const state: SeriesStatus["state"] = finalOut ? "complete" : next ? "next-announced" : "ongoing"
  return { state, size, next, latestNumber }
}

/* ---------- preference-model feature ---------- */

export interface Continuation {
  /** slug(book.series): the model's series key (explicit field only, for TS/Python parity). */
  key: string | null
  /** Other books in that series you've finished. */
  finished: string[]
  /** The value of `series:continuation` in lib/model/features.ts (1 if any finished). */
  value: 0 | 1
  /**
   * Key from detection (explicit or cue), which the model does not use yet;
   * differs from `key` only for books without an explicit `series`.
   */
  detectedKey: string | null
}

/**
 * Continuation info for a book, matching `series:continuation` in
 * lib/model/features.ts: 1 when you've read another book with the same
 * slug(series). Detection-only series are reported in `detectedKey` but do
 * not change `value`, so the model stays identical to the Python mirror.
 */
export function seriesContinuation(book: BookRecord, books: BookRecord[]): Continuation {
  const key = book.series ? seriesKey(book.series) : null
  const finished = key
    ? books
        .filter((b) => b.id !== book.id && b.reading_status === "read" && b.series && seriesKey(b.series) === key)
        .map((b) => b.id)
    : []
  const d = seriesOf(book, books)
  return {
    key,
    finished,
    value: finished.length ? 1 : 0,
    detectedKey: d ? seriesKey(d.name) : null,
  }
}
