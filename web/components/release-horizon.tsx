"use client"

import * as React from "react"
import type { ScoredBook } from "@/lib/types"
import { getPrimarySubgenre } from "@/lib/subgenres"

interface ReleaseHorizonProps {
  books: ScoredBook[]
  selectedBookId: string | null
  onSelectBook: (bookId: string) => void
}

const MONTHS: { key: string; label: string; isNow?: boolean; isPast?: boolean }[] = [
  { key: "2026-09", label: "Sep", isPast: true },
  { key: "2026-10", label: "Oct", isPast: true },
  { key: "2026-11", label: "Nov", isPast: true },
  { key: "2026-12", label: "Dec", isNow: true },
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
  { key: "tba", label: "TBA" },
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

  const HoveredIcon = hovered
    ? getPrimarySubgenre(hovered.matched_tags).style.icon
    : null
  const hoveredHex = hovered
    ? getPrimarySubgenre(hovered.matched_tags).style.hex
    : undefined

  return (
    <div className="shrink-0 border-b border-neutral-200 bg-neutral-50/70 px-4 py-2.5 dark:border-neutral-800 dark:bg-neutral-900/35">
      <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px]">
        <span className="flex items-center gap-2 font-mono uppercase tracking-wider text-neutral-500">
          <span className="relative flex size-2">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-indigo-400 opacity-60" />
            <span className="relative inline-flex size-2 rounded-full bg-indigo-500" />
          </span>
          Release Horizon · -90d to 2027
        </span>
        <span className="flex items-center gap-1.5 truncate font-mono text-neutral-600 dark:text-neutral-300">
          {hovered && HoveredIcon ? (
            <>
              <HoveredIcon className="size-3.5 shrink-0" style={{ color: hoveredHex }} />
              <span className="truncate">
                {hovered.title} — {hovered.author} ({hovered.release_date || "TBA"} ·{" "}
                {hovered.match_score})
              </span>
            </>
          ) : (
            "Select any orbital node to jump to its release dossier"
          )}
        </span>
      </div>

      <div className="relative">
        {/* Continuous horizontal trajectory rail */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute top-[15px] right-4 left-4 border-t border-dashed border-neutral-300 dark:border-neutral-700"
        />

        <div className="relative grid grid-cols-5 gap-1 sm:grid-cols-15">
          {MONTHS.map((m) => {
            const items = grouped.get(m.key) ?? []
            return (
              <div
                key={m.key}
                className={`flex flex-col items-center justify-between rounded-md px-1 py-0.5 ${
                  m.isPast ? "opacity-80" : ""
                }`}
              >
                <div className="flex min-h-6 flex-wrap items-center justify-center gap-1.5">
                  {items.length === 0 ? (
                    <span className="size-1.5 rounded-full bg-neutral-300 dark:bg-neutral-700" />
                  ) : (
                    items.map((book) => {
                      const { style } = getPrimarySubgenre(book.matched_tags)
                      const Icon = style.icon
                      const active = book.id === selectedBookId
                      return (
                        <button
                          key={book.id}
                          type="button"
                          aria-label={`${book.title} by ${book.author}`}
                          onClick={() => onSelectBook(book.id)}
                          onMouseEnter={() => setHovered(book)}
                          onMouseLeave={() => setHovered(null)}
                          className={`group relative flex size-6 items-center justify-center rounded-full border bg-white transition-all duration-200 hover:scale-115 dark:bg-neutral-950 ${
                            active
                              ? "scale-115 shadow-sm ring-2 ring-offset-1 dark:ring-offset-neutral-950"
                              : "hover:shadow-sm"
                          }`}
                          style={{
                            borderColor: style.hex,
                            boxShadow: active ? `0 0 0 2px ${style.softBg}` : undefined,
                          }}
                        >
                          {active && (
                            <span
                              className="pointer-events-none absolute inset-0 animate-ping rounded-full opacity-35"
                              style={{ backgroundColor: style.hex }}
                            />
                          )}
                          <Icon
                            className="relative size-3"
                            style={{ color: style.hex }}
                          />
                        </button>
                      )
                    })
                  )}
                </div>
                <span
                  className={`mt-1 font-mono text-[9.5px] ${
                    m.isNow
                      ? "font-semibold text-indigo-600 dark:text-indigo-400"
                      : "text-neutral-400"
                  }`}
                >
                  {m.isNow ? "NOW" : m.label}
                </span>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
