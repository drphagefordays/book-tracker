"use client"

import { bookIsbns } from "@/lib/covers"
import * as React from "react"
import { Button } from "@ui-sdk/react/button"
import { ShuffleIcon, ArrowRightIcon, PlusIcon } from "lucide-react"
import type { Author, ScoredBook, TasteData } from "@/lib/types"
import type { Model } from "@/lib/model"
import { sameAuthor } from "@/lib/follows"
import { isoWeek } from "@/lib/similarity"
import { pickWildcard } from "@/lib/wildcard"
import { getPrimarySubgenre, getSubgenreStyle } from "@/lib/subgenres"
import { BookCover } from "./book-cover"

const SKIP_KEY = "perihelion_wildcard_v1"

interface WildcardCardProps {
  books: ScoredBook[]
  /** The preference model (buildModel), built over the same books. */
  model: Model
  taste: TasteData
  authors?: Author[]
  todayIso: string | null
  onOpen: (book: ScoredBook) => void
  onWatchAuthor?: (authorName: string, tags: string[]) => void
}

interface WeekState {
  week: string
  pickId: string | null
  skips: string[]
}

function readWeek(week: string): WeekState {
  try {
    const v = JSON.parse(localStorage.getItem(SKIP_KEY) || "null")
    if (v?.week === week) {
      return {
        week,
        pickId: typeof v.pickId === "string" ? v.pickId : null,
        skips: Array.isArray(v.skips) ? v.skips : [],
      }
    }
  } catch {
    // Ignore malformed storage
  }
  return { week, pickId: null, skips: [] }
}

function saveWeek(state: WeekState) {
  try {
    localStorage.setItem(SKIP_KEY, JSON.stringify(state))
  } catch {
    // Ignore storage errors
  }
}

/**
 * This week's wildcard: a well-regarded book from just outside your usual
 * orbit, so the radar doesn't only ever show you more of the same.
 */
export function WildcardCard({ books, model, taste, authors = [], todayIso, onOpen, onWatchAuthor }: WildcardCardProps) {
  const week = todayIso ? isoWeek(todayIso) : null
  const [state, setState] = React.useState<WeekState | null>(null)

  // Read this week's pick and skips once the client knows the date.
  React.useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (week) setState(readWeek(week))
  }, [week])

  // The pick holds for the whole week once made, so nudging your taste while
  // browsing can't swap it under you. It is re-chosen only if you skip it or
  // it stops being eligible (read, started, dismissed).
  const pick = React.useMemo(() => {
    if (!week || state?.week !== week) return null
    const labelOf = (t: string) => taste.tag_weights[t]?.label ?? t
    const kept = state.pickId
      ? pickWildcard(model, books, week, state.skips, state.pickId, labelOf)
      : null
    return kept ?? pickWildcard(model, books, week, state.skips, undefined, labelOf)
  }, [week, state, books, model, taste])

  const pickId = pick?.book.id ?? null
  React.useEffect(() => {
    if (state && pickId && state.pickId !== pickId) {
      const next = { ...state, pickId }
      saveWeek(next)
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setState(next)
    }
  }, [state, pickId])

  if (!week || !pick) return null
  const { book } = pick
  const style = getPrimarySubgenre(book.tags).style
  const authorTracked = authors.some(
    (a) => a.tier !== "muted" && sameAuthor(book.author, a, authors)
  )

  const skip = () => {
    const next: WeekState = { week, pickId: null, skips: [...(state?.skips ?? []), book.id] }
    saveWeek(next)
    setState(next)
  }

  return (
    <section
      aria-labelledby="wildcard-heading"
      className="wildcard hull relative overflow-hidden rounded-xl border border-neutral-200 bg-neutral-50/50 p-4 dark:border-neutral-800 dark:bg-neutral-900/30"
      style={{ "--genre": style.hex } as React.CSSProperties}
    >
      <div key={book.id} aria-hidden="true" className="wildcard-comet" />
      <div className="relative flex gap-4">
        <div className="shrink-0">
          <BookCover
            bookId={book.id}
            isbns={bookIsbns(book)}
            title={book.title}
            author={book.author}
            coverUrl={book.cover_url}
            imprint={book.imprint}
            releaseDate={book.release_date}
            tags={book.tags}
            honors={book.honors}
            size="sm"
          />
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <h3
              id="wildcard-heading"
              className="font-mono text-[11px] uppercase tracking-wider text-neutral-500"
            >
              Wildcard · week {week.slice(-2)}
            </h3>
            <span className="font-mono text-[10.5px] text-neutral-500" title="Cosine between the book's subgenres and your learned subgenre weights, −1 to +1">
              fit {pick.alignment >= 0 ? "+" : ""}
              {pick.alignment.toFixed(2)}
            </span>
          </div>
          <p className="truncate text-sm font-medium">{book.title}</p>
          <p className="-mt-1 truncate text-xs text-neutral-500">{book.author}</p>
          {pick.outside.length > 0 && (
            <p className="flex flex-wrap items-center gap-1.5 text-[11px] text-neutral-600 dark:text-neutral-400">
              <span>Outside your usual orbit:</span>
              {pick.outside.slice(0, 2).map((t) => (
                <span key={t} className="inline-flex items-center gap-1 font-mono">
                  <span className="size-1.5 rounded-full" style={{ backgroundColor: getSubgenreStyle(t).hex }} />
                  {taste.tag_weights[t]?.label ?? t}
                </span>
              ))}
            </p>
          )}
          {pick.reasons.length > 0 && (
            <p className="font-mono text-[10.5px] text-amber-700 dark:text-amber-300">
              {pick.reasons.join(" · ")}
            </p>
          )}
          <div className="mt-auto flex flex-wrap gap-1.5 pt-1">
            <Button data-variant="outline" className="h-7 gap-1 px-2.5 text-xs" onClick={() => onOpen(book)}>
              <span>Open dossier</span>
              <ArrowRightIcon className="size-3.5" />
            </Button>
            {onWatchAuthor && !authorTracked && (
              <Button
                data-variant="outline"
                className="h-7 gap-1 px-2 text-xs"
                onClick={() => onWatchAuthor(book.author, book.tags ?? [])}
                title={`Add ${book.author} to your Watchlist for future release updates`}
              >
                <PlusIcon className="size-3" />
                <span>Watch author</span>
              </Button>
            )}
            <Button data-variant="ghost" className="h-7 gap-1 px-2 text-xs" onClick={skip}>
              <ShuffleIcon className="size-3.5" />
              <span>Another</span>
            </Button>
          </div>
        </div>
      </div>
    </section>
  )
}
