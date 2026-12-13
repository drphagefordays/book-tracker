"use client"

import * as React from "react"
import { Button } from "@ui-sdk/react/button"
import {
  ArrowUpRightIcon,
  CalendarClockIcon,
  CheckCheckIcon,
  LibraryBigIcon,
  PlusIcon,
  SatelliteDishIcon,
  TrendingDownIcon,
  TrendingUpIcon,
  UserIcon,
  XIcon,
} from "lucide-react"
import type { Author, ScoredBook } from "@/lib/types"
import {
  isFollowed,
  makeAuthorResolver,
  seriesIndex,
  seriesKey,
  seriesOf,
  type FollowAlert,
  type FollowState,
} from "@/lib/follows"
import { formatRelativeDate } from "@/lib/scoring"

interface FollowingPanelProps {
  books: ScoredBook[]
  authors: Author[]
  follows: FollowState
  alerts: FollowAlert[]
  onToggleAuthor: (authorId: string) => void
  onToggleSeries: (name: string) => void
  onOpenBook: (bookId: string, alertKey?: string) => void
  onMarkAllRead: () => void
}

export function FollowingPanel({
  books,
  authors,
  follows,
  alerts,
  onToggleAuthor,
  onToggleSeries,
  onOpenBook,
  onMarkAllRead,
}: FollowingPanelProps) {
  const seen = new Set(follows.seen)
  const unread = alerts.filter((a) => !seen.has(a.key))
  const earlier = alerts.filter((a) => seen.has(a.key))
  const followedAuthors = authors.filter((a) => follows.authors[a.id])
  const followedSeries = Object.values(follows.series)
  const allSeries = seriesIndex(books)
  // Alias- and initials-aware author matching (lib/follows.ts).
  const resolve = makeAuthorResolver(books, authors)
  const upcoming = books
    .filter((b) => isFollowed(b, follows, resolve, books) && (b.days_until_release === null || b.days_until_release >= 0))
    .sort((a, b) => (a.release_date || "9999").localeCompare(b.release_date || "9999"))
    .slice(0, 8)
  const suggestSeries = allSeries.filter((s) => !follows.series[seriesKey(s.name)]).slice(0, 6)
  const suggestAuthors = authors
    .filter((a) => a.tier === "core" && !follows.authors[a.id])
    .slice(0, 6)
  const nothingFollowed = followedAuthors.length === 0 && followedSeries.length === 0

  return (
    <div className="space-y-5">
      {nothingFollowed ? (
        <div className="follow-empty rounded-lg border border-dashed border-neutral-200 p-4 text-center text-xs text-neutral-500 dark:border-neutral-800">
          <SatelliteDishIcon className="mx-auto mb-2 size-5 text-[var(--neon-cyan)]" />
          <p className="font-medium text-neutral-700 dark:text-neutral-300">Not following anything yet</p>
          <p className="mt-1">
            Follow an author or series to hear about new announcements and
            release dates that slip or move up.
          </p>
        </div>
      ) : (
        <>
          <div className="flex items-center justify-between">
            <h3 className="font-mono text-[11px] uppercase tracking-wider text-neutral-500">
              New · {unread.length}
            </h3>
            {unread.length > 0 && (
              <Button data-variant="ghost" className="h-7 gap-1.5 px-2 text-xs" onClick={onMarkAllRead}>
                <CheckCheckIcon className="size-3.5" />
                <span>Mark all read</span>
              </Button>
            )}
          </div>
          {unread.length === 0 ? (
            <p className="text-xs text-neutral-500">
              No changes since you last looked. The Tuesday scan records new
              announcements and date changes.
            </p>
          ) : (
            <FollowAlertList alerts={unread} unread onOpenBook={onOpenBook} />
          )}

          {upcoming.length > 0 && (
            <section className="space-y-1.5" aria-labelledby="follow-upcoming">
              <h3 id="follow-upcoming" className="font-mono text-[11px] uppercase tracking-wider text-neutral-500">
                Next from what you follow
              </h3>
              <ul className="space-y-1">
                {upcoming.map((b) => {
                  const s = seriesOf(b, books)
                  return (
                    <li key={b.id} className="flex items-center gap-2 text-xs">
                      <CalendarClockIcon className="size-3.5 shrink-0 text-neutral-400" />
                      <button type="button" onClick={() => onOpenBook(b.id)} className="min-w-0 flex-1 truncate text-left hover:underline">
                        <span className="font-medium">{b.title}</span>
                        <span className="text-neutral-500">
                          {s ? ` · ${s.name}${s.number ? ` #${s.number}` : ""}` : ` · ${b.author}`}
                        </span>
                      </button>
                      <span className="shrink-0 font-mono text-[11px] text-neutral-500">
                        {b.release_date?.length === 10 ? b.release_date : `${b.release_date || "TBA"} (no date)`}
                      </span>
                      {b.url && (
                        <a
                          href={b.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="shrink-0 text-neutral-500 hover:text-foreground"
                          aria-label={`Preorder or source for ${b.title}`}
                        >
                          <ArrowUpRightIcon className="size-3.5" />
                        </a>
                      )}
                    </li>
                  )
                })}
              </ul>
            </section>
          )}

          <section className="space-y-1.5" aria-labelledby="follow-list">
            <h3 id="follow-list" className="font-mono text-[11px] uppercase tracking-wider text-neutral-500">
              Following · {followedAuthors.length + followedSeries.length}
            </h3>
            <div className="flex flex-wrap gap-1.5">
              {followedAuthors.map((a) => (
                <FollowChip key={a.id} icon="author" label={a.name} onRemove={() => onToggleAuthor(a.id)} />
              ))}
              {followedSeries.map((s) => (
                <FollowChip key={s.name} icon="series" label={s.name} onRemove={() => onToggleSeries(s.name)} />
              ))}
            </div>
          </section>

          {earlier.length > 0 && <FollowAlertList title="Earlier" alerts={earlier} onOpenBook={onOpenBook} />}
        </>
      )}

      {(suggestSeries.length > 0 || suggestAuthors.length > 0) && (
        <section className="space-y-1.5" aria-labelledby="follow-suggest">
          <h3 id="follow-suggest" className="font-mono text-[11px] uppercase tracking-wider text-neutral-500">
            Quick follow
          </h3>
          <div className="flex flex-wrap gap-1.5">
            {suggestSeries.map((s) => (
              <Button
                key={s.name}
                data-variant="outline"
                className="follow-suggest h-7 gap-1 px-2 text-xs"
                onClick={() => onToggleSeries(s.name)}
              >
                <PlusIcon className="size-3" />
                <span>{s.name}</span>
                <span className="font-mono text-[10px] text-neutral-500">series</span>
              </Button>
            ))}
            {suggestAuthors.map((a) => (
              <Button
                key={a.id}
                data-variant="outline"
                className="follow-suggest h-7 gap-1 px-2 text-xs"
                onClick={() => onToggleAuthor(a.id)}
              >
                <PlusIcon className="size-3" />
                <span>{a.name}</span>
              </Button>
            ))}
          </div>
        </section>
      )}
    </div>
  )
}

function FollowChip({ icon, label, onRemove }: { icon: "author" | "series"; label: string; onRemove: () => void }) {
  const Icon = icon === "author" ? UserIcon : LibraryBigIcon
  return (
    <span className="follow-chip inline-flex items-center gap-1 rounded-full py-0.5 pr-0.5 pl-2 text-xs">
      <Icon className="size-3 text-[var(--neon-cyan)]" />
      <span>{label}</span>
      <button
        type="button"
        onClick={onRemove}
        className="rounded-full p-0.5 text-neutral-400 hover:text-foreground"
        aria-label={`Unfollow ${label}`}
      >
        <XIcon className="size-3" />
      </button>
    </span>
  )
}

function alertHeadline(a: FollowAlert): React.ReactNode {
  switch (a.kind) {
    case "announced":
      return <span className="font-medium text-[var(--neon-cyan)]">New announcement</span>
    case "slipped":
      return (
        <span className="font-medium text-amber-700 dark:text-amber-300">
          Slipped {a.shiftDays ? `${a.shiftDays} days` : ""}
        </span>
      )
    case "moved-up":
      return (
        <span className="font-medium text-emerald-700 dark:text-emerald-300">
          Moved up {a.shiftDays ? `${Math.abs(a.shiftDays)} days` : ""}
        </span>
      )
    default:
      return <span className="font-medium text-[var(--neon-cyan)]">Release date set</span>
  }
}

function FollowAlertList({
  title,
  alerts,
  unread = false,
  onOpenBook,
}: {
  title?: string
  alerts: FollowAlert[]
  unread?: boolean
  onOpenBook: (bookId: string, alertKey?: string) => void
}) {
  return (
    <section className="space-y-1.5">
      {title && (
        <h3 className="font-mono text-[11px] uppercase tracking-wider text-neutral-500">
          {title} · {alerts.length}
        </h3>
      )}
      <ul className="space-y-1.5">
        {alerts.map((a, i) => {
          const Icon =
            a.kind === "slipped" ? TrendingDownIcon : a.kind === "moved-up" ? TrendingUpIcon : SatelliteDishIcon
          return (
            <li key={a.key} style={{ "--i": i } as React.CSSProperties}>
              <button
                type="button"
                onClick={() => onOpenBook(a.book.id, a.key)}
                data-unread={unread || undefined}
                className="alert-row flex w-full items-start gap-3 rounded-lg border border-neutral-200 px-3 py-2.5 text-left transition-colors hover:bg-neutral-50 dark:border-neutral-800 dark:hover:bg-neutral-900/60"
              >
                <Icon className="mt-0.5 size-4 shrink-0 text-[var(--neon-cyan)]" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{a.book.title}</span>
                  <span className="block truncate text-xs text-neutral-500">via {a.via}</span>
                  <span className="mt-1 block text-xs">
                    {alertHeadline(a)}{" "}
                    {a.from && a.to ? (
                      <span className="font-mono text-[11px]">
                        <s className="text-neutral-400">{a.from}</s> → {a.to}
                      </span>
                    ) : (
                      <span className="font-mono text-[11px]">
                        {formatRelativeDate(null, a.to)}
                      </span>
                    )}
                  </span>
                </span>
                {a.date && (
                  <span className="shrink-0 font-mono text-[10px] text-neutral-400">{a.date.slice(5)}</span>
                )}
              </button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
