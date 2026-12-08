"use client"

import { Button } from "@ui-sdk/react/button"
import {
  Meter,
  MeterIndicator,
  MeterLabel,
  MeterTrack,
  MeterValue,
} from "@ui-sdk/react/meter"
import { Rating, RatingItem } from "@ui-sdk/react/rating"
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@ui-sdk/react/segmented-control"
import { Toggle } from "@ui-sdk/react/toggle"
import { ArrowUpRightIcon, BellIcon, BookCheckIcon, StarIcon, XIcon } from "lucide-react"
import type { ReadingStatus, ScoredBook } from "@/lib/types"
import { formatRelativeDate } from "@/lib/scoring"
import { getPrimarySubgenre, getSubgenreStyle } from "@/lib/subgenres"
import { BookCover } from "./book-cover"

interface BookDossierProps {
  book: ScoredBook | null
  emailThreshold: number
  onBoost: (bookId: string) => void
  onDismiss: (bookId: string) => void
  onSetReadingStatus: (bookId: string, status: ReadingStatus) => void
  onRateBook: (bookId: string, rating: number) => void
}

export function BookDossier({
  book,
  emailThreshold,
  onBoost,
  onDismiss,
  onSetReadingStatus,
  onRateBook,
}: BookDossierProps) {
  if (!book) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center rounded-xl border border-dashed border-neutral-200 p-10 text-center dark:border-neutral-800">
        <p className="text-sm font-medium">Select a release from the timeline</p>
        <p className="mt-1 text-xs text-neutral-500">
          Use Up/Down arrow keys or press ⌘K to jump to any upcoming book.
        </p>
      </div>
    )
  }

  const isLiked = book.user_signal === "liked"
  const bd = book.breakdown
  const { style: primaryStyle } = getPrimarySubgenre(book.matched_tags)

  return (
    <article id="book-dossier" className="hull scroll-mt-4 relative overflow-hidden rounded-xl border border-neutral-200 bg-white p-6 dark:border-neutral-800 dark:bg-neutral-950">
      {/* Subtle ambient subgenre tint */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-32 opacity-70"
        style={{
          background: `radial-gradient(ellipse at 12% 0%, ${primaryStyle.softBg}, transparent 70%)`,
        }}
      />

      <div className="relative flex flex-col gap-6">
        <div className="flex flex-col gap-5 sm:flex-row sm:items-start">
          <BookCover
            bookId={book.id}
            title={book.title}
            author={book.author}
            coverUrl={book.cover_url}
            imprint={book.imprint}
            releaseDate={book.release_date}
            tags={book.matched_tags}
            size="md"
          />

          <div className="flex min-w-0 flex-1 flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2 font-mono text-xs text-neutral-500">
              <span className="inline-flex items-center gap-1.5 rounded bg-neutral-100 px-1.5 py-0.5 uppercase text-neutral-700 dark:bg-neutral-900 dark:text-neutral-300">
                <span
                  className="size-1.5 rounded-full"
                  style={{ backgroundColor: primaryStyle.hex }}
                />
                {book.tier}
              </span>
              <span>
                {formatRelativeDate(book.days_until_release, book.release_date)}
              </span>
              {book.triggers_email && (
                <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                  <BellIcon className="size-3" />
                  Email trigger
                </span>
              )}
            </div>

            <div>
              <h2 className="text-2xl font-semibold tracking-tight">
                {book.title}
              </h2>
              <p className="mt-0.5 text-sm text-neutral-600 dark:text-neutral-400">
                {book.author}
              </p>
            </div>

            {book.synopsis && (
              <p className="text-sm leading-relaxed text-neutral-700 dark:text-neutral-300">
                {book.synopsis}
              </p>
            )}

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Toggle
                data-variant="outline"
                pressed={isLiked}
                onPressedChange={() => onBoost(book.id)}
                className="h-8 gap-1.5 px-3 text-xs font-medium"
              >
                <StarIcon className={`size-3.5 ${isLiked ? "fill-amber-400 text-amber-500" : ""}`} />
                {/* Label stays the same; aria-pressed carries the state. */}
                <span>Boost</span>
                {isLiked && (
                  <span className="font-mono text-[10px] text-amber-600 dark:text-amber-400">+8</span>
                )}
              </Toggle>
              <Button
                data-variant="outline"
                className="h-8 gap-1.5 px-3 text-xs"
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
          </div>
        </div>

        {/* Reading List Status & 5-Star Rating Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-neutral-200 bg-neutral-50/70 px-3.5 py-2.5 dark:border-neutral-800 dark:bg-neutral-900/40">
          <div className="flex items-center gap-2.5">
            <BookCheckIcon className="size-4 text-neutral-500" />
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

        {book.user_note && (
          <div className="rounded-lg border border-neutral-200/80 bg-neutral-50/50 px-3.5 py-2.5 text-xs text-neutral-600 dark:border-neutral-800 dark:bg-neutral-900/30 dark:text-neutral-400">
            <span className="font-mono text-[10px] uppercase text-neutral-400">
              Your Note:{" "}
            </span>
            {book.user_note}
          </div>
        )}

        <div className="grid grid-cols-2 gap-3 rounded-lg border border-neutral-200 bg-neutral-50/70 p-3.5 text-xs dark:border-neutral-800 dark:bg-neutral-900/40 sm:grid-cols-4">
          <div>
            <div className="font-mono text-[10px] uppercase text-neutral-500">
              Release Date
            </div>
            <div className="mt-0.5 font-medium">{book.release_date || "TBA"}</div>
          </div>
          <div>
            <div className="font-mono text-[10px] uppercase text-neutral-500">
              Status
            </div>
            <div className="mt-0.5 font-medium">{book.status || "Announced"}</div>
          </div>
          <div>
            <div className="font-mono text-[10px] uppercase text-neutral-500">
              Imprint
            </div>
            <div className="mt-0.5 font-medium">{book.imprint || "—"}</div>
          </div>
          <div>
            <div className="font-mono text-[10px] uppercase text-neutral-500">
              Match Score
            </div>
            <div className="mt-0.5 font-mono font-semibold">
              {book.match_score} / 100
            </div>
          </div>
        </div>

        <div className="space-y-2.5">
          <Meter value={book.match_score} min={0} max={100} className="w-full">
            <div className="mb-1.5 flex items-center justify-between text-xs">
              <MeterLabel className="font-medium">
                Signal Strength{" "}
                <span className="font-normal text-neutral-500">
                  (email threshold {emailThreshold})
                </span>
              </MeterLabel>
              <MeterValue className="font-mono font-semibold" />
            </div>
            <MeterTrack className="h-2 w-full overflow-hidden rounded-full bg-neutral-200 dark:bg-neutral-800">
              <MeterIndicator
                className="h-full transition-all duration-300"
                style={{ backgroundColor: primaryStyle.hex }}
              />
            </MeterTrack>
          </Meter>

          <div className="flex flex-wrap gap-x-4 gap-y-1 font-mono text-[11px] text-neutral-500">
            <span>Tier {bd.tierBase}</span>
            <span>Affinity +{bd.affinityBonus}</span>
            <span>Tags +{bd.tagScore}</span>
            <span>Awards +{bd.awardScore}</span>
            <span>Imprint +{bd.imprintScore}</span>
            {bd.launchBonus > 0 && <span>Launch +{bd.launchBonus}</span>}
            {bd.feedbackBonus !== 0 && (
              <span>
                Boost {bd.feedbackBonus > 0 ? `+${bd.feedbackBonus}` : bd.feedbackBonus}
              </span>
            )}
          </div>
        </div>

        {(book.matched_tags.length > 0 || (book.awards?.length ?? 0) > 0) && (
          <div className="flex flex-wrap gap-1.5">
            {book.matched_tags.map((tag) => {
              const st = getSubgenreStyle(tag)
              return (
                <span
                  key={tag}
                  className="inline-flex items-center gap-1.5 rounded-full border border-neutral-200 px-2.5 py-0.5 font-mono text-[11px] text-neutral-700 dark:border-neutral-800 dark:text-neutral-300"
                >
                  <span
                    className="size-1.5 rounded-full"
                    style={{ backgroundColor: st.hex }}
                  />
                  {tag}
                </span>
              )
            })}
            {(book.awards ?? []).map((aw) => (
              <span
                key={aw}
                className="rounded-full bg-neutral-900 px-2.5 py-0.5 font-mono text-[11px] text-white dark:bg-neutral-100 dark:text-neutral-950"
              >
                ★ {aw}
              </span>
            ))}
          </div>
        )}
      </div>
    </article>
  )
}
