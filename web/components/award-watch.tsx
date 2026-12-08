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
import { CheckCheckIcon, RssIcon } from "lucide-react"
import { awardInfo, honorStageLabel, isWin, type HonorAlert } from "@/lib/honors"
import { HonorGlyph } from "./honor-badge"

const FEED_URL = "https://drphagefordays.github.io/book-tracker/feed.xml"

interface AwardWatchDrawerProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  alerts: HonorAlert[]
  seen: Set<string>
  onOpenBook: (bookId: string, key: string) => void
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
  onOpenBook,
  onMarkAllRead,
  tab = "awards",
  onTabChange,
  followingUnread = 0,
  following,
}: AwardWatchDrawerProps) {
  const unread = alerts.filter((a) => !seen.has(a.key))
  const earlier = alerts.filter((a) => seen.has(a.key))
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
              Awards{unread.length > 0 ? ` · ${unread.length}` : ""}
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
              {unread.length > 0 && (
                <AlertList title="New" alerts={unread} unread onOpenBook={onOpenBook} />
              )}
              {earlier.length > 0 && (
                <AlertList title="Earlier" alerts={earlier} onOpenBook={onOpenBook} />
              )}
            </>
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
  alerts,
  unread = false,
  onOpenBook,
}: {
  title: string
  alerts: HonorAlert[]
  unread?: boolean
  onOpenBook: (bookId: string, key: string) => void
}) {
  return (
    <section className="space-y-1.5">
      <h3 className="font-mono text-[11px] uppercase tracking-wider text-neutral-500">
        {title} · {alerts.length}
      </h3>
      <ul className="space-y-1.5">
        {alerts.map((a, i) => {
          const won = isWin(a.honor)
          return (
            <li key={a.key} style={{ "--i": Math.min(i, 10) } as React.CSSProperties}>
              <button
                type="button"
                onClick={() => onOpenBook(a.book.id, a.key)}
                data-unread={unread || undefined}
                className="alert-row flex w-full items-start gap-3 rounded-lg border border-neutral-200 px-3 py-2.5 text-left transition-colors hover:bg-neutral-50 dark:border-neutral-800 dark:hover:bg-neutral-900/60"
              >
                <HonorGlyph
                  won={won}
                  className={`mt-0.5 size-4 ${won ? "text-[var(--honor-won)]" : "text-[var(--honor-nom)]"}`}
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{a.book.title}</span>
                  <span className="block truncate text-xs text-neutral-500">{a.book.author}</span>
                  <span className="mt-1 block text-xs">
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
                </span>
                {a.date && (
                  <span className="shrink-0 font-mono text-[10px] text-neutral-400">
                    {a.date.slice(5)}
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
