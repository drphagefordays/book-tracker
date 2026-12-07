"use client"

import * as React from "react"
import type { ScoredBook } from "@/lib/types"
import { getPrimarySubgenre } from "@/lib/subgenres"

interface ReleaseHorizonProps {
  books: ScoredBook[]
  selectedBookId: string | null
  onSelectBook: (bookId: string) => void
}

const MONTHS = [
  { key: "2026-12", label: "Dec" },
  { key: "2027-01", label: "Jan" },
  { key: "2027-02", label: "Feb" },
  { key: "2027-03", label: "Mar" },
  { key: "2027-04", label: "Apr" },
  { key: "2027-05", label: "May" },
  { key: "2027-06", label: "Jun" },
  { key: "2027-07", label: "Jul" },
  { key: "2027-08", label: "Aug" },
  { key: "2027-09", label: "Sep" },
  { key: "2027-10", label: "Oct" },
  { key: "2027-11", label: "Nov" },
  { key: "2027-12", label: "Dec" },
  { key: "tba", label: "2027 TBA" },
]

function bucketForDate(iso?: string): string {
  if (!iso || iso.length <= 4) return "tba"
  const ym = iso.slice(0, 7)
  if (MONTHS.some((m) => m.key === ym)) return ym
  return "tba"
}

export function ReleaseHorizon({
  books,
  selectedBookId,
  onSelectBook,
}: ReleaseHorizonProps) {
  const [hovered, setHovered] = React.useState<ScoredBook | null>(null)

  const grouped = React.useMemo(() => {
    const map = new Map<string, ScoredBook[]>()
    for (const m of MONTHS) map.set(m.key, [])
    for (const b of books) {
      const k = bucketForDate(b.release_date)
      map.get(k)?.push(b)
    }
    return map
  }, [books])

  return (
    <div className="shrink-0 border-b border-neutral-200 bg-neutral-50/60 px-4 py-2 dark:border-neutral-800 dark:bg-neutral-900/30">
      <div className="mb-1 flex items-center justify-between gap-2 text-[11px]">
        <span className="font-mono uppercase tracking-wider text-neutral-500">
          Release Horizon · 2026–2027
        </span>
        <span className="truncate font-mono text-neutral-600 dark:text-neutral-300">
          {hovered
            ? `${hovered.title} — ${hovered.author} (${hovered.release_date || "TBA"} · ${hovered.match_score})`
            : "Click any release pip to jump to its dossier"}
        </span>
      </div>

      <div className="grid grid-cols-7 gap-1 sm:grid-cols-14">
        {MONTHS.map((m) => {
          const items = grouped.get(m.key) ?? []
          return (
            <div
              key={m.key}
              className="flex flex-col items-center justify-between rounded-md border border-transparent px-1 py-1 transition-colors hover:border-neutral-200 dark:hover:border-neutral-800"
            >
              <div className="flex min-h-5 flex-wrap items-center justify-center gap-1">
                {items.length === 0 ? (
                  <span className="size-1 rounded-full bg-neutral-300/60 dark:bg-neutral-700/60" />
                ) : (
                  items.map((book) => {
                    const { style } = getPrimarySubgenre(book.matched_tags)
                    const active = book.id === selectedBookId
                    return (
                      <button
                        key={book.id}
                        type="button"
                        aria-label={`${book.title} by ${book.author}`}
                        onClick={() => onSelectBook(book.id)}
                        onMouseEnter={() => setHovered(book)}
                        onMouseLeave={() => setHovered(null)}
                        className={`relative size-2.5 rounded-full transition-transform hover:scale-125 ${
                          active
                            ? "scale-125 ring-2 ring-neutral-900 ring-offset-1 dark:ring-white dark:ring-offset-neutral-950"
                            : ""
                        }`}
                        style={{ backgroundColor: style.hex }}
                      />
                    )
                  })
                )}
              </div>
              <span className="mt-1 font-mono text-[9.5px] text-neutral-400">
                {m.label}
              </span>
            </div>
          )
        })}
      </div>
    </div>
  )
}
