"use client"

import { bookIsbns } from "@/lib/covers"
import * as React from "react"
import { Button } from "@ui-sdk/react/button"
import {
  Dialog,
  DialogBackdrop,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@ui-sdk/react/dialog"
import { RocketIcon } from "lucide-react"
import type { ScoredBook } from "@/lib/types"
import { getPrimarySubgenre } from "@/lib/subgenres"
import { usePrefersReducedMotion } from "@/lib/use-reduced-motion"
import { BookCover } from "./book-cover"

const LAUNCHED_KEY = "perihelion_launched_v1"
const COUNT_FROM = 5

interface LaunchSequenceProps {
  books: ScoredBook[]
  todayIso: string | null
  onOpenBook: (book: ScoredBook) => void
  onWantToRead: (book: ScoredBook) => void
  /** Called once per launch shown, e.g. to raise a toast. */
  onLaunched?: (book: ScoredBook) => void
}

function readLaunched(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(LAUNCHED_KEY) || "[]")
    return Array.isArray(v) ? v : []
  } catch {
    return []
  }
}

/**
 * Release day: the first time you open the app on a tracked book's release
 * day, a T-minus countdown runs into a liftoff reveal of the book. Each book
 * launches once (remembered per release date, so a postponed book launches
 * again on its new date). With reduced motion the reveal shows at once.
 */
export function LaunchSequence({
  books,
  todayIso,
  onOpenBook,
  onWantToRead,
  onLaunched,
}: LaunchSequenceProps) {
  const reducedMotion = usePrefersReducedMotion()
  const [launched, setLaunched] = React.useState<string[] | null>(null)
  const [count, setCount] = React.useState(COUNT_FROM)

  React.useEffect(() => {
    // localStorage is only readable after hydration.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLaunched(readLaunched())
  }, [])

  const queue = React.useMemo(() => {
    if (!todayIso || launched === null) return []
    return books.filter(
      (b) =>
        b.days_until_release === 0 &&
        b.reading_status !== "read" &&
        b.reading_status !== "dnf" &&
        !launched.includes(`${b.id}@${b.release_date}`)
    )
  }, [books, todayIso, launched])
  const book = queue[0] ?? null
  const bookId = book?.id

  // Count down once per book: T-5 … T-1, then liftoff (0).
  React.useEffect(() => {
    if (!bookId) return
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setCount(reducedMotion ? 0 : COUNT_FROM)
    if (reducedMotion) return
    const id = window.setInterval(() => {
      setCount((c) => {
        if (c <= 1) window.clearInterval(id)
        return Math.max(0, c - 1)
      })
    }, 1000)
    return () => window.clearInterval(id)
  }, [bookId, reducedMotion])

  const firedFor = React.useRef<string | null>(null)
  React.useEffect(() => {
    if (book && count === 0 && firedFor.current !== book.id) {
      firedFor.current = book.id
      onLaunched?.(book)
    }
  }, [book, count, onLaunched])

  const finish = (then?: (b: ScoredBook) => void) => {
    if (!book) return
    const next = [...(launched ?? []), `${book.id}@${book.release_date}`].slice(-200)
    try {
      localStorage.setItem(LAUNCHED_KEY, JSON.stringify(next))
    } catch {
      // Ignore storage errors
    }
    setLaunched(next)
    then?.(book)
  }

  const style = getPrimarySubgenre(book?.tags).style
  const lifted = count === 0

  return (
    <Dialog
      open={book !== null}
      onOpenChange={(open) => {
        if (!open) finish()
      }}
    >
      <DialogBackdrop className="launch-backdrop" />
      <DialogContent
        className="launch-sequence w-[min(94vw,30rem)] overflow-hidden rounded-2xl border p-0 shadow-2xl"
        data-lifted={lifted || undefined}
        style={{ "--genre": style.hex } as React.CSSProperties}
      >
        {book && (
          <div className="relative flex flex-col items-center px-6 pt-7 pb-6 text-center">
            <div aria-hidden="true" className="launch-grid" />
            <div aria-hidden="true" className="launch-flare" />

            <p className="launch-kicker relative font-mono text-[11px] uppercase tracking-[0.25em]">
              Release day · {book.release_date}
            </p>

            <div className="launch-stage relative mt-4 grid h-56 w-full place-items-center">
              {!lifted ? (
                <div className="launch-count" aria-live="assertive" aria-atomic="true">
                  <span key={count} className="launch-count-digit">
                    T−{count}
                  </span>
                  <span className="launch-count-ring" style={{ "--count": count / COUNT_FROM } as React.CSSProperties} />
                </div>
              ) : (
                <div className="launch-reveal">
                  <div aria-hidden="true" className="launch-exhaust" />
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
                    size="md"
                  />
                </div>
              )}
            </div>

            <DialogTitle className="relative mt-3 text-xl font-semibold tracking-tight text-balance">
              {lifted ? (
                <>
                  <RocketIcon className="mr-1.5 inline size-5 align-[-3px]" style={{ color: style.hex }} />
                  {book.title} is out today
                </>
              ) : (
                <>Launching {book.title}</>
              )}
            </DialogTitle>
            <DialogDescription className="relative mt-1 text-sm text-neutral-600 dark:text-neutral-400">
              {book.author}
              {book.imprint ? ` · ${book.imprint}` : ""}
              {queue.length > 1 ? ` · ${queue.length - 1} more launching today` : ""}
            </DialogDescription>

            <div className="relative mt-5 flex flex-wrap justify-center gap-2">
              <Button data-variant="solid" className="h-8 px-3 text-xs" onClick={() => finish(onOpenBook)}>
                Open dossier
              </Button>
              {book.reading_status !== "want" && book.reading_status !== "reading" && (
                <Button data-variant="outline" className="h-8 px-3 text-xs" onClick={() => finish(onWantToRead)}>
                  Want to read
                </Button>
              )}
              <Button data-variant="ghost" className="h-8 px-3 text-xs" onClick={() => finish()}>
                {lifted ? "Close" : "Skip"}
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
