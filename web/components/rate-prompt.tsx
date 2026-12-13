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
import { Rating, RatingItem } from "@ui-sdk/react/rating"
import type { ScoredBook, TasteData } from "@/lib/types"
import type { Model } from "@/lib/model"
import { ratingWord } from "@/lib/scoring"
import { ratingPull } from "@/lib/signals"
import { getSubgenreStyle } from "@/lib/subgenres"
import { BookCover } from "./book-cover"

interface RatePromptProps {
  book: ScoredBook | null
  taste: TasteData
  /** The preference model, for previewing what the rating teaches it. */
  model: Model
  onRate: (bookId: string, rating: number) => void
  onClose: () => void
}

/**
 * Opens the moment a book is marked read and asks for a star rating. The
 * preview shows which subgenres the rating will pull up or push down.
 */
export function RatePrompt({ book, taste, model, onRate, onClose }: RatePromptProps) {
  return (
    <Dialog
      open={book !== null}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogBackdrop className="bg-black/45" />
      <DialogContent className="rate-prompt w-[min(92vw,26rem)] overflow-hidden rounded-2xl border border-neutral-200 bg-white p-0 shadow-2xl dark:border-neutral-800 dark:bg-neutral-950">
        {/* Keyed so the draft rating resets for each book. */}
        {book && (
          <RatePromptBody
            key={book.id}
            book={book}
            taste={taste}
            model={model}
            onRate={onRate}
            onClose={onClose}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

function RatePromptBody({
  book,
  taste,
  model,
  onRate,
  onClose,
}: RatePromptProps & { book: ScoredBook }) {
  const [draft, setDraft] = React.useState<number>(book.rating ?? 0)
  // The model's own update for this rating, per subgenre on the slider scale.
  const pull = React.useMemo(
    () =>
      draft > 0
        ? ratingPull(model, model.vectors.get(book.id) ?? model.featuresOf(book), draft)
        : {},
    [model, book, draft]
  )
  const affected = book.matched_tags
    .filter((t) => taste.tag_weights[t])
    .slice(0, 3)

  return (
    <div className="relative">
      <div aria-hidden="true" className="rate-prompt-glow" />
      <div className="relative flex gap-4 p-5">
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
          size="sm"
        />
        <div className="min-w-0 flex-1">
          <p className="font-mono text-[11px] uppercase tracking-wider text-amber-600 dark:text-amber-400">
            Read · landed
          </p>
          <DialogTitle className="mt-0.5 text-base font-semibold leading-snug tracking-tight">
            How was {book.title}?
          </DialogTitle>
          <DialogDescription className="text-xs text-neutral-500">
            {book.author}
          </DialogDescription>

          <div className="mt-3 flex items-center gap-3">
            <Rating
              aria-label={`Rate ${book.title}`}
              step={0.5}
              value={draft}
              onValueChange={(val) => {
                if (typeof val === "number") setDraft(val)
              }}
              className="rate-prompt-stars flex items-center gap-1"
            >
              {/* ui-sdk paints the star mask itself; sized and tinted in CSS. */}
              <RatingItem />
            </Rating>
          </div>
          <p className="mt-1.5 text-xs font-medium" aria-live="polite">
            {draft > 0 ? `${draft.toFixed(1)} ★ · ${ratingWord(draft)}` : ratingWord(0)}
          </p>
        </div>
      </div>

      <div className="relative border-t border-neutral-200 px-5 py-3 dark:border-neutral-800">
        <p className="font-mono text-[10px] uppercase tracking-wider text-neutral-500">
          Taste pull
        </p>
        {affected.length === 0 ? (
          <p className="mt-1 text-xs text-neutral-500">
            This book has no tracked subgenres, so the rating is kept but
            won&apos;t move your taste.
          </p>
        ) : (
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {affected.map((tag) => {
              const st = getSubgenreStyle(tag)
              const delta = Math.round((pull[tag] ?? 0) * 100) / 100
              return (
                <span
                  key={tag}
                  className="inline-flex items-center gap-1.5 rounded-full border border-neutral-200 px-2.5 py-0.5 font-mono text-[11px] dark:border-neutral-800"
                >
                  <span
                    className="size-1.5 rounded-full"
                    style={{ backgroundColor: st.hex }}
                  />
                  {taste.tag_weights[tag]?.label ?? tag}
                  <span
                    className={
                      delta > 0
                        ? "text-emerald-600 dark:text-emerald-400"
                        : delta < 0
                          ? "text-rose-600 dark:text-rose-400"
                          : "text-neutral-400"
                    }
                  >
                    {delta > 0 ? `+${delta.toFixed(2)}` : delta < 0 ? delta.toFixed(2) : "±0"}
                  </span>
                </span>
              )
            })}
          </div>
        )}
      </div>

      <div className="relative flex items-center justify-end gap-2 border-t border-neutral-200 px-5 py-3 dark:border-neutral-800">
        <Button data-variant="ghost" className="h-8 text-xs" onClick={onClose}>
          Skip for now
        </Button>
        <Button
          data-variant="solid"
          className="h-8 text-xs"
          disabled={draft <= 0}
          onClick={() => {
            onRate(book.id, draft)
            onClose()
          }}
        >
          Save rating
        </Button>
      </div>
    </div>
  )
}
