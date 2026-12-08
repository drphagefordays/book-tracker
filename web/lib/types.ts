export type AuthorTier = "core" | "watchlist" | "muted"
export type BookTier = AuthorTier | "discovered"
export type UserSignal = "liked" | "seen" | "dismissed" | null | undefined
/** "dnf" = did not finish: abandoned, a weak negative taste signal. */
export type ReadingStatus = "want" | "reading" | "read" | "dnf"

export interface Author {
  id: string
  name: string
  tier: AuthorTier
  affinity: number
  tags: string[]
  notable_works?: string[]
  similar_to?: string[]
}

export interface AuthorsData {
  schema_version: number
  updated_at: string
  authors: Author[]
}

export interface TagWeight {
  label: string
  weight: number
  description?: string
}

export interface FeedbackEntry {
  date: string
  action: string
  target: string
  note?: string
  /** Subgenre weight changes this entry applied, so taste drift can be replayed. */
  deltas?: Record<string, number>
}

export interface TasteData {
  schema_version: number
  updated_at: string
  email_threshold: number
  tier_base_scores: Record<string, number>
  tag_weights: Record<string, TagWeight>
  award_boosts: Record<string, number>
  imprint_boosts: Record<string, number>
  launch_week_boost: number
  discovery_focus?: string[]
  feedback_history: FeedbackEntry[]
}

export type HonorResult = "won" | "nominated"
export type HonorStage = "finalist" | "shortlist" | "longlist"

/** An award this book itself won or was nominated for (not author pedigree). */
export interface BookHonor {
  /** Catalog key, e.g. "hugo" (see lib/honors.ts). */
  award: string
  category?: string
  year?: number
  result: HonorResult
  /** For nominations: how far it got. */
  stage?: HonorStage
  /** ISO date the award body announced it. */
  announced?: string
  /** ISO date the radar first recorded it. */
  detected?: string
  source?: string
}

export interface BookRecord {
  id: string
  author: string
  author_id?: string
  title: string
  release_date: string
  status?: string
  tags?: string[]
  /** Author pedigree: awards the author has won for earlier work. */
  awards?: string[]
  honors?: BookHonor[]
  imprint?: string
  source_name?: string
  synopsis?: string
  url?: string
  cover_url?: string
  last_reported?: string
  tier?: BookTier
  user_signal?: UserSignal
  reading_status?: ReadingStatus
  rating?: number
  read_date?: string
  /** ISO date the reader started it (pace and time-to-finish use it). */
  started_date?: string
  /** Page count of the edition being read. */
  pages?: number
  /** ISO date the book was abandoned (reading_status "dnf"). */
  dnf_date?: string
  /** Last page reached, for a book in progress. */
  current_page?: number
  /** Position in the to-read queue, lower first (Want to Read only). */
  queue_rank?: number
  /** Series this book belongs to, e.g. "Tyrant Philosophers". */
  series?: string
  /** Its number in the series (may be fractional for novellas, e.g. 2.5). */
  series_number?: number
  /** Earlier announced release dates, oldest first, when the date moved. */
  release_history?: ReleaseDateChange[]
  user_note?: string
  is_cataloged?: boolean
}

/** One earlier release date of a book, recorded when the date changed. */
export interface ReleaseDateChange {
  /** The release date that was announced before. */
  date: string
  /** ISO date the scan noticed the change. */
  changed_on: string
}

export interface BooksData {
  schema_version: number
  updated_at: string
  books: BookRecord[]
}

export interface RunEntry {
  date: string
  updates_found: number
  email_sent: boolean
  notes: string
}

export interface RunsData {
  schema_version: number
  runs: RunEntry[]
}

export interface ScoreBreakdown {
  tierBase: number
  affinityBonus: number
  tagScore: number
  awardScore: number
  imprintScore: number
  launchBonus: number
  feedbackBonus: number
}

export interface ScoredBook extends BookRecord {
  match_score: number
  tier: BookTier
  days_until_release: number | null
  triggers_email: boolean
  matched_tags: string[]
  breakdown: ScoreBreakdown
}
