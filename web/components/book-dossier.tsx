"use client"

import { Button } from "@ui-sdk/react/button"
import {
  Meter,
  MeterIndicator,
  MeterLabel,
  MeterTrack,
  MeterValue,
} from "@ui-sdk/react/meter"
import { Toggle } from "@ui-sdk/react/toggle"
import {
  ArrowUpRightIcon,
  BellIcon,
  StarIcon,
  XIcon,
} from "lucide-react"
import type { ScoredBook } from "@/lib/types"
import { formatRelativeDate } from "@/lib/scoring"

interface BookDossierProps {
  book: ScoredBook | null
  emailThreshold: number
  onBoost: (bookId: string) => void
  onDismiss: (bookId: string) => void
}

export function BookDossier({
  book,
  emailThreshold,
  onBoost,
  onDismiss,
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

  return (
    <article className="flex flex-col gap-6 rounded-xl border border-neutral-200 bg-white p-6 dark:border-neutral-800 dark:bg-neutral-950">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2 font-mono text-xs text-neutral-500">
            <span className="rounded bg-neutral-100 px-1.5 py-0.5 uppercase text-neutral-700 dark:bg-neutral-900 dark:text-neutral-300">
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
          <h2 className="text-2xl font-semibold tracking-tight">{book.title}</h2>
          <p className="text-sm text-neutral-600 dark:text-neutral-400">
            {book.author}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Toggle
            data-variant="outline"
            pressed={isLiked}
            onPressedChange={() => onBoost(book.id)}
            aria-label="Boost book signal"
            className="h-9 gap-1.5 px-3 text-xs font-medium"
          >
            <StarIcon className="size-3.5" />
            {isLiked ? "Boosted (+8)" : "Boost"}
          </Toggle>
          <Button
            data-variant="outline"
            className="h-9 gap-1.5 px-3 text-xs"
            onClick={() => onDismiss(book.id)}
          >
            <XIcon className="size-3.5" />
            Dismiss
          </Button>
        </div>
      </div>

      {book.synopsis && (
        <p className="text-sm leading-relaxed text-neutral-700 dark:text-neutral-300">
          {book.synopsis}
        </p>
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
            Source
          </div>
          {book.url ? (
            <a
              href={book.url}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-0.5 inline-flex items-center gap-0.5 font-medium underline underline-offset-2"
            >
              {book.source_name || "View source"}
              <ArrowUpRightIcon className="size-3" />
            </a>
          ) : (
            <div className="mt-0.5 font-medium">{book.source_name || "—"}</div>
          )}
        </div>
      </div>

      <div className="space-y-3">
        <Meter value={book.match_score} min={0} max={100} className="w-full">
          <div className="mb-1.5 flex items-center justify-between text-xs">
            <MeterLabel className="font-medium">
              Match Score{" "}
              <span className="font-normal text-neutral-500">
                (email threshold {emailThreshold})
              </span>
            </MeterLabel>
            <MeterValue className="font-mono font-semibold" />
          </div>
          <MeterTrack className="h-2 w-full overflow-hidden rounded-full bg-neutral-200 dark:bg-neutral-800">
            <MeterIndicator className="h-full bg-neutral-900 transition-all duration-300 dark:bg-neutral-100" />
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
              Signal {bd.feedbackBonus > 0 ? `+${bd.feedbackBonus}` : bd.feedbackBonus}
            </span>
          )}
        </div>
      </div>

      {(book.matched_tags.length > 0 || (book.awards?.length ?? 0) > 0) && (
        <div className="flex flex-wrap gap-1.5">
          {book.matched_tags.map((tag) => (
            <span
              key={tag}
              className="rounded-full border border-neutral-200 px-2.5 py-0.5 font-mono text-[11px] text-neutral-600 dark:border-neutral-800 dark:text-neutral-400"
            >
              {tag}
            </span>
          ))}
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
    </article>
  )
}
