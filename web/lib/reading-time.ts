/*
 * Hours of reading in a book, as opposed to calendar days to finish it
 * (estimateFinish in reading-stats.ts gives those from your own pace).
 *
 * Typical silent-reading speed for fiction is ~260 words/min (Brysbaert 2019,
 * J. Memory & Language 109:104047, a meta-analysis of 190 studies), and a
 * trade-paperback page holds ~275 words, so ≈1.06 min/page, ≈57 pages an
 * hour. Individual speeds vary widely, so the UI labels this as typical.
 * TYPICAL_MIN_PER_PAGE also sets the prior of the pace posterior
 * (pacePosterior in reading-stats.ts).
 */
export const TYPICAL_WPM = 260
export const WORDS_PER_PAGE = 275
export const TYPICAL_MIN_PER_PAGE = WORDS_PER_PAGE / TYPICAL_WPM

export function readingHours(pages: number): number {
  return (pages * TYPICAL_MIN_PER_PAGE) / 60
}

export function formatHours(h: number): string {
  if (h < 1) return `${Math.round(h * 60)} min`
  return h < 10 ? `${h.toFixed(1)} h` : `${Math.round(h)} h`
}
