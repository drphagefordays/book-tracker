"use client"

import { Button } from "@ui-sdk/react/button"
import {
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
} from "@ui-sdk/react/collapsible"
import {
  ChevronDownIcon,
  SparklesIcon,
  StarIcon,
  CheckIcon,
  XIcon,
  RefreshCwIcon,
} from "lucide-react"
import type { ScoredBook, TasteData } from "@/lib/types"
import { formatRelativeDate } from "@/lib/scoring"
import { BookCover } from "./book-cover"

export interface TasteMatchup {
  id: string
  a: { title: string; sub: string; tags: string[] }
  b: { title: string; sub: string; tags: string[] }
}

export const TASTE_MATCHUPS: TasteMatchup[] = [
  {
    id: "vs-1",
    a: {
      title: "Deep-Time Megastructures",
      sub: "Reynolds · Baxter · Egan",
      tags: ["hard-sf", "cosmology", "space-opera"],
    },
    b: {
      title: "Imperial Diplomatic Intrigue",
      sub: "Martine · Leckie · Older",
      tags: ["political-imperial-sf", "space-opera"],
    },
  },
  {
    id: "vs-2",
    a: {
      title: "Radical Alien Cognition",
      sub: "Tchaikovsky · Watts · Nayler",
      tags: ["alien-biology-uplift", "first-contact", "hard-sf"],
    },
    b: {
      title: "Humanist Found-Family SF",
      sub: "Chambers · Wells · Scalzi",
      tags: ["cozy-humanist-sf", "first-contact"],
    },
  },
  {
    id: "vs-3",
    a: {
      title: "Climate & Planetary Systems",
      sub: "Robinson · Bacigalupi · McDonald",
      tags: ["climate-sf", "near-future-tech"],
    },
    b: {
      title: "Post-Human AI & Infosec",
      sub: "Stephenson · Doctorow · Hamilton",
      tags: ["post-human-ai", "near-future-tech"],
    },
  },
  {
    id: "vs-4",
    a: {
      title: "Widescreen Space Opera",
      sub: "Hamilton · Corey · Ruocchio",
      tags: ["space-opera", "cosmology"],
    },
    b: {
      title: "Hard Engineering & Ideas",
      sub: "Weir · Chiang · Stephenson",
      tags: ["hard-sf", "speculative-history"],
    },
  },
]

interface CalibrationDeckProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  mode: "triage" | "matchup"
  index: number
  triageQueue: ScoredBook[]
  matchupQueue: TasteMatchup[]
  deltas: Record<string, number>
  taste: TasteData
  onSwitchMode: () => void
  onTriage: (book: ScoredBook, choice: "pass" | "radar" | "must") => void
  onMatchup: (matchup: TasteMatchup, side: "a" | "b") => void
  onNextRound: () => void
  onSyncGitHub: () => void
}

export function CalibrationDeck({
  open,
  onOpenChange,
  mode,
  index,
  triageQueue,
  matchupQueue,
  deltas,
  taste,
  onSwitchMode,
  onTriage,
  onMatchup,
  onNextRound,
  onSyncGitHub,
}: CalibrationDeckProps) {
  const total = mode === "triage" ? triageQueue.length : matchupQueue.length
  const done = index >= total
  const currentBook = mode === "triage" ? triageQueue[index] : undefined
  const currentMatchup = mode === "matchup" ? matchupQueue[index] : undefined
  const deltaEntries = Object.entries(deltas).filter(
    ([, v]) => Math.abs(v) > 0.001
  )
  const focusLabels = (taste.discovery_focus ?? []).map(
    (k) => taste.tag_weights[k]?.label ?? k
  )

  return (
    <Collapsible
      open={open}
      onOpenChange={onOpenChange}
      className="hull relative rounded-xl border border-neutral-200 bg-neutral-50/70 dark:border-neutral-800 dark:bg-neutral-900/50"
    >
      <div className="flex items-center justify-between gap-2 px-4 py-3">
        <CollapsibleTrigger className="flex flex-1 items-center gap-2 text-left text-sm font-medium">
          <SparklesIcon className="size-4 text-neutral-500" />
          <span>Taste Calibration</span>
          <span className="shrink-0 whitespace-nowrap font-mono text-xs text-neutral-500">
            {done ? "Complete" : `${index + 1} / ${total}`}
          </span>
          <ChevronDownIcon className="ml-auto size-4 text-neutral-400 transition-transform duration-150 [[data-open]_&]:rotate-180" />
        </CollapsibleTrigger>
        <Button
          data-variant="ghost"
          className="h-7 px-2 text-xs"
          onClick={onSwitchMode}
        >
          {mode === "triage" ? "Switch to A/B" : "Switch to Triage"}
        </Button>
      </div>

      <CollapsiblePanel className="border-t border-neutral-200 px-4 py-3.5 dark:border-neutral-800">
        {done ? (
          <div className="space-y-3">
            <div className="text-sm">
              <p className="font-medium">Calibration updated live.</p>
              <p className="mt-0.5 text-xs text-neutral-500">
                Tuesday&apos;s Antigravity discovery focus:{" "}
                <span className="font-medium text-neutral-800 dark:text-neutral-200">
                  {focusLabels.join(" · ") || "Hard SF · Space Opera"}
                </span>
              </p>
            </div>
            {deltaEntries.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {deltaEntries.map(([tag, val]) => (
                  <span
                    key={tag}
                    className="rounded-md border border-neutral-200 bg-white px-2 py-0.5 font-mono text-[11px] dark:border-neutral-700 dark:bg-neutral-950"
                  >
                    {taste.tag_weights[tag]?.label ?? tag}{" "}
                    {val > 0 ? `+${val.toFixed(2)}` : val.toFixed(2)}×
                  </span>
                ))}
              </div>
            )}
            <div className="flex items-center gap-2">
              <Button data-variant="outline" className="h-8 text-xs" onClick={onNextRound}>
                <RefreshCwIcon className="size-3.5" />
                Next 3
              </Button>
              <Button data-variant="solid" className="h-8 text-xs" onClick={onSyncGitHub}>
                Commit for Tuesday&apos;s Scan
              </Button>
            </div>
          </div>
        ) : mode === "triage" && currentBook ? (
          <div className="space-y-3">
            {/* A physical deck: the remaining cards sit behind, and each new
                one is dealt forward from the stack. */}
            <div className="deck" data-remaining={Math.min(2, total - index - 1)}>
              <span aria-hidden="true" className="deck-ghost deck-ghost--2" />
              <span aria-hidden="true" className="deck-ghost deck-ghost--1" />
              <div key={currentBook.id} className="deck-card flex items-start gap-3.5">
              <BookCover
                bookId={currentBook.id}
                title={currentBook.title}
                author={currentBook.author}
                coverUrl={currentBook.cover_url}
                imprint={currentBook.imprint}
                releaseDate={currentBook.release_date}
                tags={currentBook.matched_tags}
                size="sm"
              />
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 font-mono text-[11px] text-neutral-500">
                    <span className="uppercase">{currentBook.tier}</span>
                    <span>·</span>
                    <span>
                      {formatRelativeDate(
                        currentBook.days_until_release,
                        currentBook.release_date
                      )}
                    </span>
                  </div>
                  <span className="shrink-0 rounded-md border border-neutral-200 bg-white px-2 py-0.5 font-mono text-xs font-semibold dark:border-neutral-700 dark:bg-neutral-950">
                    {currentBook.match_score}
                  </span>
                </div>
                <h3 className="mt-0.5 text-base font-semibold tracking-tight">
                  {currentBook.title}
                </h3>
                <p className="text-xs text-neutral-500">{currentBook.author}</p>
                {currentBook.synopsis && (
                  <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-neutral-600 dark:text-neutral-400">
                    {currentBook.synopsis}
                  </p>
                )}
              </div>
              </div>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <Button
                data-variant="outline"
                className="h-8 justify-center text-xs"
                onClick={() => onTriage(currentBook, "pass")}
              >
                <XIcon className="size-3.5" />
                Pass
              </Button>
              <Button
                data-variant="outline"
                className="h-8 justify-center text-xs"
                onClick={() => onTriage(currentBook, "radar")}
              >
                <CheckIcon className="size-3.5" />
                Keep
              </Button>
              <Button
                data-variant="solid"
                className="h-8 justify-center text-xs"
                onClick={() => onTriage(currentBook, "must")}
              >
                <StarIcon className="size-3.5" />
                Must Read
              </Button>
            </div>
          </div>
        ) : currentMatchup ? (
          <div className="space-y-2.5">
            <p className="text-xs text-neutral-500">
              Which sci-fi vector pulls you harder right now?
            </p>
            <div className="matchup grid grid-cols-1 gap-2 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => onMatchup(currentMatchup, "a")}
                data-side="a"
                className="matchup-card rounded-lg border border-neutral-200 bg-white p-3 text-left dark:border-neutral-800 dark:bg-neutral-950"
              >
                <div className="text-sm font-medium">
                  {currentMatchup.a.title}
                </div>
                <div className="mt-0.5 text-xs text-neutral-500">
                  {currentMatchup.a.sub}
                </div>
              </button>
              <button
                type="button"
                onClick={() => onMatchup(currentMatchup, "b")}
                data-side="b"
                className="matchup-card rounded-lg border border-neutral-200 bg-white p-3 text-left dark:border-neutral-800 dark:bg-neutral-950"
              >
                <div className="text-sm font-medium">
                  {currentMatchup.b.title}
                </div>
                <div className="mt-0.5 text-xs text-neutral-500">
                  {currentMatchup.b.sub}
                </div>
              </button>
            </div>
          </div>
        ) : null}
      </CollapsiblePanel>
    </Collapsible>
  )
}
