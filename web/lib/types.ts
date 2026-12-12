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
  /** Other spellings of the name (pen names, initials) used for matching. */
  aliases?: string[]
  /** Wikidata QID, e.g. "Q123", when known. */
  wikidata?: string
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
  /**
   * Legacy: subgenre weight changes this entry applied. Since the Bayesian
   * model (Dec 2026) weights are derived by replaying events, and only
   * slider tunes (action "tune") still carry deltas, because sliders edit
   * the prior.
   */
  deltas?: Record<string, number>
  /** The book this entry is about (newer entries; older ones only have the title in target). */
  book_id?: string
  /** For A/B picks: what was compared and which side won. */
  pair?: PairRecord
  /** For author-move entries: the tier before the move (absent on older entries; asof.ts then parses the note). */
  from?: AuthorTier
  /** For author-move and author-add entries: the tier after the action. */
  to?: AuthorTier
}

/** One side of an A/B pick: a catalogue book, or an archetype given by its tags. */
export interface PairSide {
  title: string
  book_id?: string
  tags?: string[]
}

export interface PairRecord {
  a: PairSide
  b: PairSide
  winner: "a" | "b"
}

/** The preference model's posterior, saved so the Python scan can score with it. */
export interface SavedPosterior {
  /** Feature names, in the order of mean and covariance. */
  features: string[]
  mean: number[]
  /** Full covariance, row-major. */
  cov: number[][]
  /** Reader's mean rating used to centre utilities. */
  rating_mean: number
  /** ISO date of the last event included. */
  as_of: string
  events: number
  /** fnv1a fingerprint of (features, sliders, observations, legacy pairs): the scan replays when it differs. */
  fingerprint?: string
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
  /** Written by the app on sync; read by scripts/build_feeds.py. */
  model?: SavedPosterior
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
  /** Half stars 0.5–5. null = explicitly cleared (A3: a local null must beat a remote value in merges). */
  rating?: number | null
  read_date?: string
  /** ISO date the reader started it (pace and time-to-finish use it). */
  started_date?: string
  /** Page count of the edition being read. */
  pages?: number
  /** ISO date the book was abandoned (reading_status "dnf"). */
  dnf_date?: string | null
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
  /** ISBN-13 of the edition tracked, when known (covers, dedupe). */
  isbn13?: string
  /**
   * Legacy ISBN as the scanner writes it in data/books.json (ISBN-10 or
   * ISBN-13, any punctuation). Readers take `isbn13 ?? isbn`; merge.ts and
   * covers.ts normalise both to ISBN-13.
   */
  isbn?: string
  /** Open Library work id, e.g. "OL12345W". */
  ol_work?: string
  /** Wikidata QID of the work. */
  wikidata?: string
  /**
   * Subgenre probabilities from the weekly enrichment (Claude or embedding
   * tagger), tag key → 0–1. Blended with hand tags in the model features.
   */
  tag_probs?: Record<string, number>
  /** Low-dimensional synopsis embedding (PCA of a sentence embedding), from the weekly scan. */
  embedding?: number[]
  /** Claude enrichment from the weekly scan (scripts/perihelion/enrich/claude.py). */
  llm_profile?: LlmProfile
}

/** What the weekly enrichment asked Claude about a book (catalog-owned). */
export interface LlmProfile {
  /** Normalised description (25–200 words); embedded in place of the synopsis. */
  description: string
  /** Claude's confidence in the profile, 0–1. */
  confidence: number
  series: {
    name: string | null
    number: number | null
    confidence: number
  }
  model: string
  prompt_version: string
  /** sha256 of (kind, model, prompt_version, inputs): the cache key. */
  input_hash: string
  /** Set when a refusal fallback model wrote the profile. */
  served_by?: string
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
