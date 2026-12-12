/*
 * Point-in-time ("as of a date") views of the reader's data, for causal
 * prequential evaluation (evaluate.ts).
 *
 * A prequential score is honest only if each prediction uses nothing the
 * reader did after it (Dawid 1984). The events are replayed in date order
 * already, but the *features* and the *prior* are read from today's state,
 * which leaks the future three ways:
 *   - series:continuation counts every series book read by today, even one
 *     finished after the book being predicted;
 *   - author tiers are today's, and a reader promotes an author to core
 *     because they loved the book being predicted (target leakage, Kaufman
 *     et al. 2012, "Leakage in data mining", ACM TKDD 6:15);
 *   - the slider prior is today's, including tunes made after the event.
 * These helpers rebuild each of them as of a date from the log. Honors are
 * treated the same way (an award announced after the reading is not
 * evidence the reader had), using `announced`, else `detected`.
 *
 * Known limits (no data to do better):
 *   - Tag vocabulary, author tags, book tags, tag_probs and embeddings are
 *     today's (the log does not record their history).
 *   - Legacy tier moves logged with the bare tier as action ("core",
 *     "watchlist", "muted") and author-move entries whose note does not say
 *     "from X to Y" cannot be undone: unreplayableTierMoves lists them.
 *
 * None of this changes buildModel: the app's model is a function of today's
 * data by design (today's tier and series state are the best features for
 * scoring today's books). Only evaluation reads the past.
 */
import type { Author, AuthorTier, BookRecord, FeedbackEntry, TasteData } from "../types"
import { type AwardBoostOf, type FeatureSpace, featureVector, finishedSeries } from "./features"
import type { Vec } from "./math"
import type { ModelInputs } from "./posterior"

const day = (iso?: string) => (iso && iso.length >= 10 ? iso.slice(0, 10) : undefined)
const round6 = (x: number) => Math.round(x * 1e6) / 1e6
const TIERS: AuthorTier[] = ["core", "watchlist", "muted"]

/** A log entry after `date` (by day). Undated entries are treated as before everything. */
function after(f: FeedbackEntry, date: string): boolean {
  const d = day(f.date)
  return d !== undefined && d > date
}

/**
 * Taste with the slider prior in force at the end of `date`: tag_weights
 * minus the deltas of every `tune` entry dated after it (tunes log the
 * applied change, so subtracting them is exact up to the 3-decimal rounding
 * recordTune keeps). Legacy non-tune deltas are left alone: sliderWeights
 * removes all of them whatever their date, so the prior at `date` is
 * today − later tunes − all legacy nudges, exactly. Same rule as
 * taste-history.ts priorTaste, reimplemented here (that module imports this one).
 * feedback_history is unchanged, so the replayed events are the same.
 */
export function sliderTasteAt(taste: TasteData, date: string): TasteData {
  const tag_weights = { ...(taste.tag_weights ?? {}) }
  for (const f of taste.feedback_history ?? []) {
    if (f.action !== "tune" || !f.deltas || !after(f, date)) continue
    for (const [k, d] of Object.entries(f.deltas)) {
      const w = tag_weights[k]
      if (w) tag_weights[k] = { ...w, weight: round6(Number(w.weight) - Number(d)) }
    }
  }
  return { ...taste, tag_weights }
}

/**
 * Taste as the old additive score saw it at the end of `date`: tag_weights
 * minus every entry's deltas dated after it (tunes and legacy nudges, which
 * that score applied), and the log cut to entries on or before `date`.
 * For a baseline scorer; the model uses sliderTasteAt.
 */
export function tasteAsOf(taste: TasteData, date: string): TasteData {
  const tag_weights = { ...(taste.tag_weights ?? {}) }
  const kept: FeedbackEntry[] = []
  for (const f of taste.feedback_history ?? []) {
    if (!after(f, date)) {
      kept.push(f)
      continue
    }
    for (const [k, d] of Object.entries(f.deltas ?? {})) {
      const w = tag_weights[k]
      if (w) tag_weights[k] = { ...w, weight: Math.max(0.2, Math.min(2, round6(Number(w.weight) - Number(d)))) }
    }
  }
  return { ...taste, tag_weights, feedback_history: kept }
}

/** Structured tier change of a log entry (`from`/`to` fields if present, else parsed from the note). */
function tierChange(f: FeedbackEntry): { from?: AuthorTier; to?: AuthorTier } | undefined {
  const loose = f as FeedbackEntry & { from?: unknown; to?: unknown }
  const asTier = (x: unknown) => (TIERS.includes(x as AuthorTier) ? (x as AuthorTier) : undefined)
  if (loose.from !== undefined || loose.to !== undefined) return { from: asTier(loose.from), to: asTier(loose.to) }
  // recordMoveAuthor's note: "Moved <name> from <tier> to <tier>".
  const m = /\bfrom (core|watchlist|muted) to (core|watchlist|muted)\s*$/.exec(f.note ?? "")
  return m ? { from: m[1] as AuthorTier, to: m[2] as AuthorTier } : undefined
}

function authorMatches(a: Author, name: string): boolean {
  const n = name.trim().toLowerCase()
  return a.name.toLowerCase() === n || (a.aliases ?? []).some((x) => x.toLowerCase() === n) || a.id === n
}

/** Tier-changing entries whose earlier tier cannot be recovered from the log. */
export function unreplayableTierMoves(log: FeedbackEntry[] | undefined): FeedbackEntry[] {
  return (log ?? []).filter(
    (f) => TIERS.includes(f.action as AuthorTier) || (f.action === "author-move" && !tierChange(f)?.from)
  )
}

/**
 * The author roster at the end of `date`: undo, newest first, every
 * `author-move` (tier back to `from`) and `author-add` (author removed, so
 * their books fall back to book.tier or "discovered" and lose the author's
 * tags) dated after it. Entries listed by unreplayableTierMoves are skipped.
 */
export function authorsAsOf(authors: Author[], log: FeedbackEntry[] | undefined, date: string): Author[] {
  let out = authors.slice()
  // The log is newest first (entries are prepended), so undo in log order.
  for (const f of log ?? []) {
    if (!after(f, date)) continue
    if (f.action === "author-add") {
      out = out.filter((a) => !authorMatches(a, f.target))
    } else if (f.action === "author-move") {
      const ch = tierChange(f)
      if (!ch?.from) continue
      out = out.map((a) => (authorMatches(a, f.target) ? { ...a, tier: ch.from! } : a))
    }
  }
  return out
}

/** The book with only the honors known by `date` (announced, else detected; undated honors kept). */
export function honorsAsOf(book: BookRecord, date: string): BookRecord {
  if (!book.honors?.length) return book
  const honors = book.honors.filter((h) => {
    const d = day(h.announced) ?? day(h.detected)
    return d === undefined || d <= date
  })
  return honors.length === book.honors.length ? book : { ...book, honors }
}

/**
 * The book as a ranker would have met it on `date`, before its outcome:
 * honors as of the date, and no rating, reading state or signal (the model
 * likewise ignores pre-read reactions once a book is rated). For baselines.
 */
export function candidateAsOf(book: BookRecord, date: string): BookRecord {
  const b = { ...honorsAsOf(book, date) }
  delete b.rating
  delete b.reading_status
  delete b.read_date
  delete b.dnf_date
  delete b.user_signal
  delete b.current_page
  return b
}

/**
 * Feature vectors as of a date, for replayModel's `featuresAt`: authors as
 * of the date, series:continuation from series books with read_date strictly
 * before it (a book without read_date never counts), honors known by then.
 * Rosters and series sets are cached per date.
 */
export function pointInTimeFeatures(
  inp: Pick<ModelInputs, "books" | "authors" | "taste" | "awardBoostOf">
): (space: FeatureSpace) => (date: string, book: BookRecord) => Vec {
  const cache = new Map<string, { authors: Author[]; series: Map<string, Set<string>> }>()
  const ctx = (date: string) => {
    let c = cache.get(date)
    if (!c) {
      c = {
        authors: authorsAsOf(inp.authors, inp.taste.feedback_history, date),
        series: finishedSeries(inp.books, date),
      }
      cache.set(date, c)
    }
    return c
  }
  return (space) => (date, book) => {
    const c = ctx(date)
    return featureVector(honorsAsOf(book, date), space, c.authors, inp.taste, inp.awardBoostOf as AwardBoostOf, c.series)
  }
}
