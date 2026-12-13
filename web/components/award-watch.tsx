"use client"

import * as React from "react"
import { Button } from "@ui-sdk/react/button"
import {
  Drawer,
  DrawerBackdrop,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
} from "@ui-sdk/react/drawer"
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@ui-sdk/react/segmented-control"
import { CalendarClockIcon, CheckCheckIcon, RssIcon } from "lucide-react"
import {
  awardInfo,
  awardSeason,
  groupHonorAlertsByBook,
  honorStageLabel,
  isWin,
  type BookHonorAlertGroup,
  type HonorAlert,
} from "@/lib/honors"
import { HonorGlyph } from "./honor-badge"

const FEED_URL = "https://perihelion.davidparker.se/feed.xml"

interface AwardWatchDrawerProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  alerts: HonorAlert[]
  seen: Set<string>
  todayIso?: string | null
  onOpenBook: (bookId: string, keys: string[]) => void
  onMarkAllRead: () => void
  /** The alert bell's second channel: followed authors and series. */
  tab?: AlertTab
  onTabChange?: (tab: AlertTab) => void
  followingUnread?: number
  following?: React.ReactNode
}

export type AlertTab = "awards" | "following"

export function AwardWatchDrawer({
  open,
  onOpenChange,
  alerts,
  seen,
  todayIso,
  onOpenBook,
  onMarkAllRead,
  tab = "awards",
  onTabChange,
  followingUnread = 0,
  following,
}: AwardWatchDrawerProps) {
  const unread = alerts.filter((a) => !seen.has(a.key))
  const earlier = alerts.filter((a) => seen.has(a.key))
  const unreadGroups = React.useMemo(() => groupHonorAlertsByBook(unread), [unread])
  const earlierGroups = React.useMemo(() => groupHonorAlertsByBook(earlier), [earlier])
  const upcomingSeason = React.useMemo(
    () => (todayIso ? awardSeason(todayIso, 10).slice(0, 5) : []),
    [todayIso]
  )
  const wins = alerts.filter((a) => isWin(a.honor)).length

  return (
    <Drawer open={open} onOpenChange={onOpenChange} side="right">
      <DrawerBackdrop className="bg-black/30" />
      <DrawerContent className="flex h-full w-full max-w-md flex-col gap-4 border-l border-neutral-200 bg-white p-6 dark:border-neutral-800 dark:bg-neutral-950">
        <div className="flex items-start justify-between gap-4">
          <div>
            <DrawerTitle className="text-lg font-semibold">
              {tab === "following" ? "Following" : "Award Watch"}
            </DrawerTitle>
            <DrawerDescription className="text-xs text-neutral-500">
              {tab === "following"
                ? "New announcements, preorder dates and release-date slips from the authors and series you follow."
                : "Wins and nominations for books on your radar: Hugo, Nebula, Clarke, BSFA, Locus, Philip K. Dick, World Fantasy and the big literary prizes."}
            </DrawerDescription>
          </div>
          <DrawerClose data-variant="ghost" className="h-8 px-2 text-xs">
            Done
          </DrawerClose>
        </div>

        {following && onTabChange && (
          <SegmentedControl
            aria-label="Alert channel"
            value={tab}
            onValueChange={(v) => {
              if (v) onTabChange(v as AlertTab)
            }}
          >
            <SegmentedControlIndicator />
            <SegmentedControlItem value="awards">
              Awards{unreadGroups.length > 0 ? ` · ${unreadGroups.length}` : ""}
            </SegmentedControlItem>
            <SegmentedControlItem value="following">
              Following{followingUnread > 0 ? ` · ${followingUnread}` : ""}
            </SegmentedControlItem>
          </SegmentedControl>
        )}

        {tab === "following" && following ? (
          <div className="min-h-0 flex-1 overflow-y-auto pr-1">{following}</div>
        ) : (
        <>
        <div className="flex items-center gap-2 font-mono text-[11px]">
          <span className="honor-chip" data-won="">
            <HonorGlyph won className="size-3" />
            <span>{wins} won</span>
          </span>
          <span className="honor-chip">
            <HonorGlyph won={false} className="size-3" />
            <span>{alerts.length - wins} nominated</span>
          </span>
          {unread.length > 0 && (
            <Button
              data-variant="ghost"
              className="ml-auto h-7 gap-1.5 px-2 text-xs"
              onClick={onMarkAllRead}
            >
              <CheckCheckIcon className="size-3.5" />
              <span>Mark all read</span>
            </Button>
          )}
        </div>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto pr-1">
          {alerts.length === 0 ? (
            <div className="radar-dish-empty rounded-lg border border-dashed border-neutral-200 p-6 text-center text-xs text-neutral-500 dark:border-neutral-800">
              <span aria-hidden="true" className="radar-dish" />
              <p className="font-medium text-neutral-700 dark:text-neutral-300">
                No honors yet
              </p>
              <p className="mt-1">
                Most of your radar is 2026–27 releases, so the first longlists
                and finalists land in the 2027 award season. They&apos;ll show up
                here as soon as the scanner records them.
              </p>
            </div>
          ) : (
            <>
              {unreadGroups.length > 0 && (
                <AlertList title="New" groups={unreadGroups} unread onOpenBook={onOpenBook} />
              )}
              {earlierGroups.length > 0 && (
                <AlertList title="Earlier" groups={earlierGroups} onOpenBook={onOpenBook} />
              )}
            </>
          )}

          {upcomingSeason.length > 0 && (
            <section className="space-y-1.5 pt-1">
              <h3 className="flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-wider text-neutral-500">
                <CalendarClockIcon className="size-3.5" />
                <span>Upcoming Award Season</span>
              </h3>
              <ul className="space-y-1">
                {upcomingSeason.map((entry) => (
                  <li
                    key={entry.key}
                    className="flex items-center justify-between gap-2 rounded-md border border-neutral-200/80 px-2.5 py-1.5 text-xs dark:border-neutral-800/80"
                  >
                    <span className="truncate font-medium">{entry.label}</span>
                    <span className="shrink-0 font-mono text-[10px] text-neutral-500">
                      {entry.events.map((e) => `${e.kind} ${e.month}`).join(" · ")}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>

        <div className="space-y-2 border-t border-neutral-200 pt-3 text-[11px] leading-relaxed text-neutral-500 dark:border-neutral-800">
          <p>
            New honors also go into the Tuesday digest email and the RSS feed,
            so a feed reader can notify you between visits.
          </p>
          <a
            href={FEED_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 font-medium text-neutral-700 underline underline-offset-4 dark:text-neutral-300"
          >
            <RssIcon className="size-3.5" />
            feed.xml
          </a>
        </div>
        </>
        )}
      </DrawerContent>
    </Drawer>
  )
}

function AlertList({
  title,
  groups,
  unread = false,
  onOpenBook,
}: {
  title: string
  groups: BookHonorAlertGroup[]
  unread?: boolean
  onOpenBook: (bookId: string, keys: string[]) => void
}) {
  return (
    <section className="space-y-1.5">
      <h3 className="font-mono text-[11px] uppercase tracking-wider text-neutral-500">
        {title} · {groups.length}
      </h3>
      <ul className="space-y-1.5">
        {groups.map((g, i) => {
          return (
            <li key={g.book.id} style={{ "--i": Math.min(i, 10) } as React.CSSProperties}>
              <button
                type="button"
                onClick={() => onOpenBook(g.book.id, g.keys)}
                data-unread={unread || undefined}
                className="alert-row flex w-full items-start gap-3 rounded-lg border border-neutral-200 px-3 py-2.5 text-left transition-colors hover:bg-neutral-50 dark:border-neutral-800 dark:hover:bg-neutral-900/60"
              >
                <HonorGlyph
                  won={g.hasWin}
                  className={`mt-0.5 size-4 ${g.hasWin ? "text-[var(--honor-won)]" : "text-[var(--honor-nom)]"}`}
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{g.book.title}</span>
                  <span className="block truncate text-xs text-neutral-500">{g.book.author}</span>
                  <span className="mt-1.5 flex flex-col gap-0.5">
                    {g.alerts.map((a) => {
                      const won = isWin(a.honor)
                      return (
                        <span key={a.key} className="block text-xs">
                          <span
                            className={
                              won
                                ? "font-medium text-amber-700 dark:text-amber-300"
                                : "font-medium text-[var(--honor-nom)]"
                            }
                          >
                            {won ? "Won" : honorStageLabel(a.honor)}
                          </span>{" "}
                          {awardInfo(a.honor.award).label}
                          {a.honor.category && ` · ${a.honor.category}`}
                          {a.honor.year && ` · ${a.honor.year}`}
                        </span>
                      )
                    })}
                  </span>
                </span>
                {g.date && (
                  <span className="shrink-0 font-mono text-[10px] text-neutral-400">
                    {g.date.slice(5)}
                  </span>
                )}
              </button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
