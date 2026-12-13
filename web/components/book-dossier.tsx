"use client"

import { bookIsbns } from "@/lib/covers"
import { backlistLabel, isBacklist } from "@/lib/backlist"
import { Button } from "@ui-sdk/react/button"
import * as React from "react"
import { Meter } from "@ui-sdk/react/meter"
import { Rating, RatingItem } from "@ui-sdk/react/rating"
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@ui-sdk/react/segmented-control"
import { Toggle } from "@ui-sdk/react/toggle"
import {
  ArrowUpRightIcon,
  AwardIcon,
  BellIcon,
  BookCheckIcon,
  CalendarClockIcon,
  LibraryBigIcon,
  LibraryIcon,
  SatelliteDishIcon,
  RadioTowerIcon,
  StarIcon,
  TimerIcon,
  XIcon,
} from "lucide-react"
import type { FinishEstimate } from "@/lib/reading-stats"
import { formatHours, readingHours } from "@/lib/reading-time"
import type { BookPrediction, ReadingStatus, ScoredBook } from "@/lib/types"
import { STARS_MAX, STARS_MIN, describePrediction, formatPrediction, thresholdStars } from "@/lib/scoring"
import { getPrimarySubgenre, getSubgenreStyle } from "@/lib/subgenres"
import { firstSubgenreEmblem, spritePath, subgenreEmblemPath } from "@/lib/assets"
import { BookCover } from "./book-cover"
import { DecodedText } from "./decoded-text"
import { SpriteAnimation } from "./sprite-animation"
import { HonorChip, HonorGlyph } from "./honor-badge"
import { awardInfo, honorKey, honorStageLabel, honorTitle, isWin, sortHonors } from "@/lib/honors"

interface BookDossierProps {
  book: ScoredBook | null
  emailThreshold: number
  onBoost: (bookId: string) => void
  onDismiss: (bookId: string) => void
  onSetReadingStatus: (bookId: string, status: ReadingStatus) => void
  onRateBook: (bookId: string, rating: number) => void
  onSaveNote?: (bookId: string, note: string) => void
  onSetPages?: (bookId: string, pages: number | undefined) => void
  /** Calendar days to finish at your pace (reading-stats estimateFinish). */
  finish?: FinishEstimate | null
  /** Follow state for this book's author and series. */
  follow?: {
    author: boolean
    series: { name: string; number?: number } | null
    seriesFollowed: boolean
  }
  onToggleFollowAuthor?: (book: ScoredBook) => void
  onToggleFollowSeries?: (name: string) => void
}

export function BookDossier({
  book,
  emailThreshold,
  onBoost,
  onDismiss,
  onSetReadingStatus,
  onRateBook,
  onSaveNote,
  onSetPages,
  finish,
  follow,
  onToggleFollowAuthor,
  onToggleFollowSeries,
}: BookDossierProps) {
  const [boostBurstKey, setBoostBurstKey] = React.useState(0)
  const [animatingBoostId, setAnimatingBoostId] = React.useState<string | null>(null)

  React.useEffect(() => {
    if (!animatingBoostId) return
    const timer = window.setTimeout(() => setAnimatingBoostId(null), 680)
    return () => window.clearTimeout(timer)
  }, [animatingBoostId, boostBurstKey])

  if (!book) {
    return (
      <div className="empty-orbit flex flex-1 flex-col items-center justify-center rounded-xl border border-dashed border-neutral-200 p-10 text-center dark:border-neutral-800">
        <span aria-hidden="true" className="empty-orbit-system">
          <span className="empty-orbit-sun" />
          <span className="empty-orbit-ring"><span className="empty-orbit-planet" /></span>
        </span>
        <p className="mt-4 text-sm font-medium">No book in orbit</p>
        <p className="mt-1 text-xs text-neutral-500">
          Pick a release on the timeline or the horizon, or press ⌘K to scan for one.
        </p>
      </div>
    )
  }

  const isLiked = book.user_signal === "liked"
  const isPlayingBoostBurst = animatingBoostId === book.id
  const bd = book.breakdown
  const { style: primaryStyle } = getPrimarySubgenre(book.matched_tags)
  const PrimaryIcon = primaryStyle.icon
  const primaryEmblem = firstSubgenreEmblem(book.matched_tags)
  const countdown = describeCountdown(book.days_until_release)
  const honors = sortHonors(book.honors)

  // Signal composition: the positive parts of the score as one stacked bar.
  const parts = [
    { key: "tier", label: "Tier", value: bd.tierBase, color: "#6366f1" },
    { key: "affinity", label: "Affinity", value: bd.affinityBonus, color: "#8b5cf6" },
    { key: "tags", label: "Subgenres", value: bd.tagScore, color: primaryStyle.hex },
    { key: "awards", label: "Awards", value: bd.awardScore, color: "#f59e0b" },
    { key: "imprint", label: "Imprint", value: bd.imprintScore, color: "#14b8a6" },
    { key: "launch", label: "Launch", value: bd.launchBonus, color: "#f43f5e" },
    { key: "boost", label: "Boost", value: Math.max(0, bd.feedbackBonus), color: "#eab308" },
  ].filter((p) => p.value > 0)
  const partsTotal = Math.max(100, parts.reduce((sum, p) => sum + p.value, 0))

  return (
    <article
      id="book-dossier"
      className="dossier hull scroll-mt-4 relative overflow-hidden rounded-2xl border border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-950"
      style={
        {
          "--genre": primaryStyle.hex,
          "--genre-soft": primaryStyle.softBg,
        } as React.CSSProperties
      }
    >
      {/* Hero: the book floats over a launch pad in its subgenre's aurora. */}
      <header className="dossier-hero relative px-6 pt-6 pb-5">
        <div aria-hidden="true" className="dossier-aurora" />
        <div aria-hidden="true" className="dossier-stars" />

        <div className="relative flex flex-col gap-6 sm:flex-row sm:items-end">
          <div className="dossier-pad flex shrink-0 justify-center sm:block">
            <div className="dossier-float">
              <BookCover
                bookId={book.id}
                isbns={bookIsbns(book)}
                title={book.title}
                author={book.author}
                coverUrl={book.cover_url}
                imprint={book.imprint}
                releaseDate={book.release_date}
                tags={book.matched_tags}
                honors={book.honors}
                size="md"
              />
            </div>
          </div>

          <div className="flex min-w-0 flex-1 flex-col gap-3">
            <div className="flex items-center gap-3">
              {primaryEmblem && (
                <span
                  className="neuro-socket inline-flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-full p-1"
                  style={{
                    borderColor: primaryStyle.border,
                    boxShadow: `0 0 22px -6px ${primaryStyle.hex}`,
                  }}
                  title="Primary subgenre relic"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={primaryEmblem}
                    alt=""
                    aria-hidden="true"
                    className="size-full rounded-full object-contain"
                  />
                </span>
              )}
              <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10.5px]">
                <span className="dossier-chip">
                  <PrimaryIcon className="size-3" style={{ color: primaryStyle.hex }} />
                  <span className="uppercase">{book.tier}</span>
                </span>
                {book.triggers_email && (
                  <span className="dossier-chip text-emerald-300">
                    <BellIcon className="size-3" />
                    Email trigger
                  </span>
                )}
                {honors.slice(0, 3).map((h) => (
                  <HonorChip key={honorKey(book.id, h)} honor={h} />
                ))}
                {honors.length > 3 && (
                  <span className="dossier-chip">+{honors.length - 3} more</span>
                )}
              </div>
            </div>

            <div>
              <h2 className="font-display text-2xl font-bold tracking-tight text-balance text-white sm:text-[26px] sm:leading-tight">
                <DecodedText text={book.title} durationMs={650} triggerKey={book.id} />
              </h2>
              <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">
                <DecodedText text={book.author} durationMs={500} triggerKey={book.id} />
                {follow?.series && (
                  <span className="text-neutral-500">
                    {" · "}
                    {follow.series.name}
                    {follow.series.number ? ` #${follow.series.number}` : ""}
                  </span>
                )}
              </p>
              {follow && onToggleFollowAuthor && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  <Button
                    data-variant={follow.author ? "solid" : "outline"}
                    className="follow-toggle h-7 gap-1.5 px-2.5 text-xs"
                    aria-pressed={follow.author}
                    data-on={follow.author || undefined}
                    onClick={() => onToggleFollowAuthor(book)}
                  >
                    <SatelliteDishIcon className="size-3.5" />
                    <span>{follow.author ? "Following author" : "Follow author"}</span>
                  </Button>
                  {follow.series && onToggleFollowSeries && (
                    <Button
                      data-variant={follow.seriesFollowed ? "solid" : "outline"}
                      className="follow-toggle h-7 gap-1.5 px-2.5 text-xs"
                      aria-pressed={follow.seriesFollowed}
                      data-on={follow.seriesFollowed || undefined}
                      onClick={() => onToggleFollowSeries(follow.series!.name)}
                    >
                      <LibraryBigIcon className="size-3.5" />
                      <span>{follow.seriesFollowed ? "Following series" : "Follow series"}</span>
                    </Button>
                  )}
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-end justify-between gap-4">
              <div className="dossier-countdown" data-phase={countdown.phase}>
                <span className="dossier-countdown-label">{countdown.label}</span>
                <span className="dossier-countdown-value" aria-label={countdown.value}>
                  {/* Each character rolls into place like an odometer. */}
                  {[...countdown.value].map((ch, i) => (
                    <span
                      key={i}
                      aria-hidden="true"
                      className="odometer-digit"
                      style={{ "--i": i } as React.CSSProperties}
                    >
                      {ch}
                    </span>
                  ))}
                </span>
                <span className="dossier-countdown-date">
                  {book.release_date || "Date to be announced"}
                  {(book.release_history?.length ?? 0) > 0 && (
                    <span
                      className="date-shift ml-1.5"
                      title={`Earlier dates: ${book.release_history!.map((h) => h.date).join(", ")}`}
                    >
                      was <s>{book.release_history![book.release_history!.length - 1].date}</s>
                    </span>
                  )}
                </span>
              </div>
              <PredictionGauge
                prediction={book.prediction}
                threshold={emailThreshold}
                color={primaryStyle.hex}
              />
            </div>
          </div>
        </div>
      </header>

      <div className="relative flex flex-col gap-5 px-6 pb-6">
        {book.synopsis && (
          <p className="text-sm leading-relaxed text-neutral-700 dark:text-neutral-300">
            {book.synopsis}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2.5">
          <Toggle
            data-variant="outline"
            pressed={isLiked}
            onPressedChange={() => {
              if (!isLiked) {
                setAnimatingBoostId(book.id)
                setBoostBurstKey((k) => k + 1)
              } else {
                setAnimatingBoostId(null)
              }
              onBoost(book.id)
            }}
            className="boost-reactor-btn"
          >
            <span className="neuro-socket inline-flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-md p-0.5">
              <SpriteAnimation
                src={spritePath("boost-ignition.webp")}
                alt="3D Boost Reactor Core"
                frames={8}
                durationMs={640}
                mode={isPlayingBoostBurst ? "once" : "static"}
                frameIndex={isLiked ? 7 : 0}
                playKey={boostBurstKey}
                className="size-11"
              />
            </span>
            <span className="flex flex-col items-start text-left leading-tight">
              <span className="font-display text-xs font-bold tracking-[0.12em] uppercase">
                Boost Signal
              </span>
              <span
                className={`font-mono text-[10px] tracking-wider uppercase ${
                  isLiked ? "text-amber-300" : "text-slate-400"
                }`}
              >
                {isLiked ? "Reactor Locked · +8" : "Arm Core · +8"}
              </span>
            </span>
          </Toggle>
          <Button
            data-variant="outline"
            className="h-10 gap-1.5 px-3 text-xs"
            onClick={() => onDismiss(book.id)}
          >
            <XIcon className="size-3.5" />
            Dismiss
          </Button>
          {book.url && (
            <a
              href={book.url}
              target="_blank"
              rel="noopener noreferrer"
              className="ml-auto inline-flex items-center gap-1 text-xs font-medium text-neutral-600 underline underline-offset-4 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-100"
            >
              {book.source_name || "View source"}
              <ArrowUpRightIcon className="size-3.5" />
            </a>
          )}
        </div>

        {/* Reading status and rating */}
        <div
          className="dossier-console flex flex-wrap items-center justify-between gap-3"
          data-status={book.reading_status ?? "want"}
        >
          <div className="flex items-center gap-2.5">
            {/* Reading: a satellite orbits the icon. Read: a docking shockwave. */}
            <span className="reading-beacon">
              <BookCheckIcon className="size-4 text-neutral-500" />
              <span key={book.reading_status ?? "want"} aria-hidden="true" className="reading-beacon-fx" />
            </span>
            <SegmentedControl
              aria-label="Reading status"
              value={book.reading_status ?? "want"}
              onValueChange={(v) => {
                if (v) onSetReadingStatus(book.id, v as ReadingStatus)
              }}
            >
              <SegmentedControlIndicator />
              <SegmentedControlItem value="want">Want to Read</SegmentedControlItem>
              <SegmentedControlItem value="reading">Reading</SegmentedControlItem>
              <SegmentedControlItem value="read">Read</SegmentedControlItem>
              <SegmentedControlItem value="dnf" title="Did not finish: a weak negative signal for its subgenres">
                DNF
              </SegmentedControlItem>
            </SegmentedControl>
          </div>

          <div className="flex items-center gap-2">
            <span className="font-mono text-[11px] text-neutral-500">
              {book.rating ? `${book.rating.toFixed(1)} ★` : "Rate"}
            </span>
            <Rating
              aria-label={`Rate ${book.title}`}
              step={0.5}
              value={book.rating ?? 0}
              onValueChange={(val) => {
                if (typeof val === "number" && val > 0) {
                  onRateBook(book.id, val)
                }
              }}
              className="flex items-center gap-0.5 text-amber-500"
            >
              <RatingItem>
                {({ fill }) => (
                  <StarIcon
                    aria-hidden="true"
                    className={`size-4 transition-transform hover:scale-110 ${
                      fill > 0
                        ? "text-amber-500"
                        : "text-neutral-300 dark:text-neutral-700"
                    }`}
                    fill={fill >= 0.5 ? "currentColor" : "none"}
                  />
                )}
              </RatingItem>
            </Rating>
          </div>
        </div>

        {onSaveNote ? (
          <FieldReviewBox
            key={`note-${book.id}`}
            bookTitle={book.title}
            initialNote={book.user_note ?? ""}
            onSave={(note) => onSaveNote(book.id, note)}
          />
        ) : book.user_note ? (
          <blockquote className="dossier-note">
            <span className="font-mono text-[10px] uppercase tracking-wider text-neutral-400">
              Your log entry
            </span>
            <p className="mt-1">{book.user_note}</p>
          </blockquote>
        ) : null}

        {/* Honors: the book's own wins and nominations, then author pedigree */}
        {(honors.length > 0 || (book.awards?.length ?? 0) > 0) && (
          <section aria-labelledby="honors-heading" className="space-y-2">
            <h3
              id="honors-heading"
              className="flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-wider text-neutral-500"
            >
              <AwardIcon className="size-3.5" />
              Honors
            </h3>
            {honors.length > 0 ? (
              <ul className="space-y-1.5">
                {honors.map((h) => {
                  const won = isWin(h)
                  return (
                    <li
                      key={honorKey(book.id, h)}
                      className="honor-row flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-neutral-200 px-3 py-2 text-xs dark:border-neutral-800"
                      data-won={won || undefined}
                    >
                      <HonorGlyph
                        won={won}
                        className={`size-4 ${won ? "text-[var(--honor-won)]" : "text-[var(--honor-nom)]"}`}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="font-medium">{awardInfo(h.award).label}</span>
                        <span className="text-neutral-500">
                          {[h.category, h.year].filter(Boolean).length > 0 &&
                            ` · ${[h.category, h.year].filter(Boolean).join(" · ")}`}
                        </span>
                      </span>
                      <span
                        className={`font-mono text-[10.5px] uppercase ${
                          won ? "text-amber-700 dark:text-amber-300" : "text-[var(--honor-nom)]"
                        }`}
                      >
                        {honorStageLabel(h)}
                      </span>
                      {h.source && (
                        <a
                          href={h.source}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-100"
                          aria-label={`Source for ${honorTitle(h)}`}
                        >
                          <ArrowUpRightIcon className="size-3.5" />
                        </a>
                      )}
                    </li>
                  )
                })}
              </ul>
            ) : (
              <p className="text-xs text-neutral-500">
                No nominations for this book yet. You&apos;ll get an alert if it
                makes a longlist, shortlist or wins.
              </p>
            )}
            {(book.awards?.length ?? 0) > 0 && (
              <p className="font-mono text-[11px] text-neutral-500">
                Author pedigree: {(book.awards ?? []).join(", ")}
              </p>
            )}
          </section>
        )}

        {onSetPages && (
          <LengthRow
            key={book.id}
            pages={book.pages}
            status={book.reading_status}
            currentPage={book.current_page}
            finish={finish ?? null}
            onSetPages={(p) => onSetPages(book.id, p)}
          />
        )}

        {/* Telemetry */}
        <dl className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <Telemetry icon={CalendarClockIcon} label="Release" value={book.release_date || "TBA"} />
          <Telemetry
            icon={RadioTowerIcon}
            label="Status"
            value={isBacklist(book) ? backlistLabel(book) : book.status || "Announced"}
          />
          <Telemetry icon={LibraryIcon} label="Imprint" value={book.imprint || "Unknown"} />
        </dl>

        {/* Signal composition */}
        <section aria-labelledby="signal-heading" className="space-y-2">
          <div className="flex items-baseline justify-between">
            <h3
              id="signal-heading"
              className="font-mono text-[11px] uppercase tracking-wider text-neutral-500"
            >
              Signal composition
            </h3>
            {bd.feedbackBonus < 0 && (
              <span className="font-mono text-[11px] text-rose-500">
                Feedback {bd.feedbackBonus}
              </span>
            )}
          </div>
          <div className="dossier-signal" aria-hidden="true">
            {parts.map((p, i) => (
              <span
                key={p.key}
                className="dossier-signal-part"
                style={
                  {
                    width: `${(p.value / partsTotal) * 100}%`,
                    background: p.color,
                    "--i": i,
                  } as React.CSSProperties
                }
              />
            ))}
            <span
              className="dossier-signal-threshold"
              style={{ left: `${(emailThreshold / partsTotal) * 100}%` }}
            />
          </div>
          <ul className="flex flex-wrap gap-x-3.5 gap-y-1 font-mono text-[11px] text-neutral-600 dark:text-neutral-400">
            {parts.map((p) => (
              <li key={p.key} className="inline-flex items-center gap-1.5">
                <span className="size-2 rounded-sm" style={{ background: p.color }} />
                {p.label} +{p.value}
              </li>
            ))}
          </ul>
        </section>

        {book.matched_tags.length > 0 && (
          <ul aria-label="Matched subgenres" className="flex flex-wrap gap-2">
            {book.matched_tags.map((tag) => {
              const st = getSubgenreStyle(tag)
              const TagIcon = st.icon
              const relic = subgenreEmblemPath(tag)
              return (
                <li
                  key={tag}
                  className="dossier-tag"
                  style={{ "--tag": st.hex, "--tag-soft": st.softBg } as React.CSSProperties}
                >
                  {relic ? (
                    <span className="neuro-socket inline-flex size-5 shrink-0 items-center justify-center overflow-hidden rounded-full">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={relic} alt="" aria-hidden="true" className="size-full object-contain" />
                    </span>
                  ) : (
                    <TagIcon className="size-3" style={{ color: st.hex }} />
                  )}
                  {tag}
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </article>
  )
}

function FieldReviewBox({
  bookTitle,
  initialNote,
  onSave,
}: {
  bookTitle: string
  initialNote: string
  onSave: (note: string) => void
}) {
  const [draft, setDraft] = React.useState(initialNote)
  const trimmed = draft.trim()
  const savedTrimmed = initialNote.trim()
  const dirty = trimmed !== savedTrimmed
  const earnsBase = trimmed.length >= 20
  const earnsDepth = trimmed.length >= 140
  const earnsEssay = trimmed.length >= 350

  return (
    <div className="rounded-xl border border-neutral-200/80 bg-neutral-50/60 p-3 dark:border-neutral-800 dark:bg-neutral-900/50">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label
          htmlFor="dossier-field-review"
          className="font-mono text-[10px] font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400"
        >
          Field Review &amp; Notes
        </label>
        <span className="font-mono text-[10px] text-cyan-600 dark:text-cyan-300">
          {earnsEssay
            ? "+75 TP (Essay review)"
            : earnsDepth
              ? "+50 TP · +25 TP essay at 350+ chars"
              : earnsBase
                ? "+30 TP · +20 TP depth at 140+ chars"
                : "20+ chars earns +30 TP"}
        </span>
      </div>
      <textarea
        id="dossier-field-review"
        rows={2}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        placeholder={`Log your review, impressions, or favorite concepts from "${bookTitle}"…`}
        className="mt-2 w-full resize-y rounded-lg border border-neutral-200 bg-white px-2.5 py-2 text-xs text-neutral-900 outline-none placeholder:text-neutral-400 focus:border-cyan-500/60 dark:border-neutral-800 dark:bg-neutral-950 dark:text-neutral-100"
      />
      <div className="mt-2 flex items-center justify-between gap-2">
        <span className="font-mono text-[10px] text-neutral-400">
          {trimmed.length > 0 ? `${trimmed.length} chars` : "Saved with your profile & Cloud Sync"}
        </span>
        <div className="flex items-center gap-1.5">
          {dirty && (
            <Button
              type="button"
              data-variant="ghost"
              className="h-7 px-2 text-[11px] text-neutral-400"
              onClick={() => setDraft(initialNote)}
            >
              Reset
            </Button>
          )}
          <Button
            type="button"
            data-variant={dirty ? "solid" : "outline"}
            disabled={!dirty}
            className="h-7 px-2.5 text-[11px]"
            onClick={() => onSave(trimmed)}
          >
            {savedTrimmed ? "Update Review" : "Save Review"}
          </Button>
        </div>
      </div>
    </div>
  )
}

function describeCountdown(days: number | null): {
  phase: "upcoming" | "launch" | "released" | "tba"
  label: string
  value: string
} {
  if (days === null) return { phase: "tba", label: "Perihelion", value: "TBA" }
  if (days === 0) return { phase: "launch", label: "Perihelion", value: "Today" }
  if (days > 0) {
    return { phase: days <= 7 ? "launch" : "upcoming", label: "T-minus", value: `${days}d` }
  }
  return { phase: "released", label: "Released", value: `${-days}d ago` }
}

/*
 * Length: page count (editable), hours of reading at a typical speed, and
 * calendar days to finish at your own recent pace.
 */
function LengthRow({
  pages,
  status,
  currentPage,
  finish,
  onSetPages,
}: {
  pages?: number
  status?: ReadingStatus
  currentPage?: number
  finish: FinishEstimate | null
  onSetPages: (pages: number | undefined) => void
}) {
  const [editing, setEditing] = React.useState(false)
  const [draft, setDraft] = React.useState(pages ? String(pages) : "")
  const commit = () => {
    const n = Math.round(Number(draft))
    onSetPages(Number.isFinite(n) && n > 0 && n < 10000 ? n : undefined)
    setEditing(false)
  }
  const remaining = pages ? Math.max(0, pages - (status === "reading" ? currentPage ?? 0 : 0)) : 0
  const showFinish = finish && status !== "read" && status !== "dnf"

  return (
    <div className="length-row flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-lg border border-neutral-200 px-3 py-2 text-xs dark:border-neutral-800">
      <span className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-neutral-500">
        <TimerIcon className="size-3.5 text-[var(--genre)]" />
        Length
      </span>
      {editing || !pages ? (
        <form
          className="flex items-center gap-1.5"
          onSubmit={(e) => {
            e.preventDefault()
            commit()
          }}
        >
          <input
            type="number"
            inputMode="numeric"
            min={1}
            max={9999}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => editing && commit()}
            onFocus={() => setEditing(true)}
            placeholder="Pages"
            aria-label="Page count"
            className="hud-input h-7 w-20 rounded-md border border-neutral-200 bg-transparent px-2 font-mono text-xs outline-none dark:border-neutral-800"
          />
          {!pages && !editing && (
            <span className="text-neutral-500">Add a page count for time-to-finish estimates</span>
          )}
        </form>
      ) : (
        <button
          type="button"
          className="font-mono font-medium underline-offset-4 hover:underline"
          onClick={() => setEditing(true)}
          aria-label={`${pages} pages, edit page count`}
        >
          {pages} pages
        </button>
      )}
      {pages ? (
        <span className="text-neutral-600 dark:text-neutral-400" title="At ~260 words a minute, a typical silent-reading speed for fiction">
          ≈{formatHours(readingHours(status === "reading" ? remaining : pages))}
          {status === "reading" ? " left" : ""} of reading
        </span>
      ) : null}
      {showFinish && (
        <span className="text-neutral-600 dark:text-neutral-400">
          {finish.basis === "pace" ? "At your pace: " : "Your usual book length: "}
          <span className="font-mono text-neutral-900 dark:text-neutral-100">
            {finish.days === 0 ? "today" : `${finish.days} day${finish.days === 1 ? "" : "s"}`}
          </span>
          {finish.days > 0 && <span className="text-neutral-500"> · done ~{finish.date}</span>}
        </span>
      )}
    </div>
  )
}

function Telemetry({
  icon: Icon,
  label,
  value,
}: {
  icon: React.ComponentType<{ className?: string }>
  label: string
  value: string
}) {
  return (
    <div className="dossier-tile">
      <Icon className="size-4 shrink-0 text-[var(--genre)]" />
      <div className="min-w-0">
        <dt className="font-mono text-[10px] uppercase tracking-wider text-neutral-500">{label}</dt>
        <dd className="truncate text-sm font-medium">{value}</dd>
      </div>
    </div>
  )
}

/*
 * Predicted stars as a 270° instrument gauge (G1/D1: stars ± sd, not the
 * 0–100 score). The arc runs 0.5★ → 5★ and ends at the predicted rating; a
 * faint band spans rating ± sd; a tick marks where this book would reach the
 * email threshold (thresholdStars: the threshold is P(≥4★), so its star value
 * depends on the book's sd). The ui-sdk Meter supplies role="meter".
 */
const GAUGE_R = 30
const GAUGE_SWEEP = 270
const GAUGE_CIRC = 2 * Math.PI * GAUGE_R
const GAUGE_ARC = (GAUGE_SWEEP / 360) * GAUGE_CIRC
const starFrac = (stars: number) => Math.max(0, Math.min(1, (stars - STARS_MIN) / (STARS_MAX - STARS_MIN)))

function PredictionGauge({
  prediction,
  threshold,
  color,
}: {
  prediction?: BookPrediction
  threshold: number
  color: string
}) {
  const rating = Math.max(STARS_MIN, Math.min(STARS_MAX, prediction?.rating ?? STARS_MIN))
  const sd = Math.max(0, prediction?.sd ?? 0)
  const filled = starFrac(rating) * GAUGE_ARC
  const bandFrom = starFrac(rating - sd) * GAUGE_ARC
  const bandLen = Math.max(0, starFrac(rating + sd) * GAUGE_ARC - bandFrom)
  // Rotate so the gap sits at the bottom: the arc starts at 135°.
  const thresholdAngle = 135 + starFrac(thresholdStars(threshold, sd)) * GAUGE_SWEEP
  const rad = (thresholdAngle * Math.PI) / 180
  const [stars, spread] = formatPrediction(prediction).split(" ± ")
  return (
    <Meter
      value={rating}
      min={STARS_MIN}
      max={STARS_MAX}
      aria-label="Predicted rating"
      aria-valuetext={describePrediction(prediction)}
      className="dossier-gauge"
    >
      <svg viewBox="0 0 80 80" className="size-20" aria-hidden="true">
        <g transform="rotate(135 40 40)">
          <circle
            cx="40"
            cy="40"
            r={GAUGE_R}
            fill="none"
            className="stroke-neutral-200 dark:stroke-neutral-800"
            strokeWidth="6"
            strokeLinecap="round"
            strokeDasharray={`${GAUGE_ARC} ${GAUGE_CIRC}`}
          />
          {prediction && bandLen > 0 && (
            <circle
              cx="40"
              cy="40"
              r={GAUGE_R}
              fill="none"
              stroke={color}
              strokeOpacity={0.22}
              strokeWidth="10"
              strokeDasharray={`0 ${bandFrom} ${bandLen} ${GAUGE_CIRC}`}
            />
          )}
          <circle
            cx="40"
            cy="40"
            r={GAUGE_R}
            fill="none"
            stroke={color}
            strokeWidth="6"
            strokeLinecap="round"
            strokeDasharray={`${prediction ? filled : 0} ${GAUGE_CIRC}`}
            className="dossier-gauge-arc"
            style={{ filter: `drop-shadow(0 0 4px ${color})` }}
          />
        </g>
        <line
          x1={40 + Math.cos(rad) * 24}
          y1={40 + Math.sin(rad) * 24}
          x2={40 + Math.cos(rad) * 37}
          y2={40 + Math.sin(rad) * 37}
          className="stroke-neutral-500"
          strokeWidth="1.5"
        />
      </svg>
      <span className="dossier-gauge-value">
        <span className="text-lg font-semibold tabular-nums">{stars}</span>
        <span className="font-mono text-[9px] tracking-wider text-neutral-500 tabular-nums">
          {spread ? `± ${spread}` : "predicted"}
        </span>
      </span>
    </Meter>
  )
}
