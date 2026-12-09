"use client"

import * as React from "react"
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
  BookCheckIcon,
  ZoomInIcon,
  ZoomOutIcon,
  ArrowUpRightIcon,
  PanelRightOpenIcon,
} from "lucide-react"
import type { ScoredBook, TasteData } from "@/lib/types"
import { formatRelativeDate } from "@/lib/scoring"
import { firstSubgenreEmblem } from "@/lib/assets"
import { getSubgenreStyle } from "@/lib/subgenres"
import { usePrefersReducedMotion } from "@/lib/use-reduced-motion"
import { BookCover } from "./book-cover"
import { DecodedText } from "./decoded-text"
import { HonorChip } from "./honor-badge"
import { sortHonors } from "@/lib/honors"
import type { Probe } from "@/lib/taste-uncertainty"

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
  /** Why each card was dealt: the uncertain subgenres it asks about. */
  probes: Record<string, Probe>
  /** Share of prior uncertainty about your taste removed so far (0–1). */
  certainty: number
  taste: TasteData
  onSwitchMode: () => void
  onTriage: (book: ScoredBook, choice: "pass" | "radar" | "must") => void
  onAlreadyRead: (book: ScoredBook) => void
  onOpenDossier: (book: ScoredBook) => void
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
  probes,
  certainty,
  taste,
  onSwitchMode,
  onTriage,
  onAlreadyRead,
  onOpenDossier,
  onMatchup,
  onNextRound,
  onSyncGitHub,
}: CalibrationDeckProps) {
  // Which card is zoomed; a new card always deals in at normal size.
  const [zoomedId, setZoomedId] = React.useState<string | null>(null)

  // Each answer plays out before the next card deals: Pass falls into a
  // gravity well, Keep docks into the stack, Already read files away, and
  // Must Read launches on a thruster burn. Reduced motion answers at once.
  const reducedMotion = usePrefersReducedMotion()
  const [launch, setLaunch] = React.useState<string | null>(null)
  const launchThen = (kind: string, act: () => void) => {
    if (launch) return
    if (reducedMotion) {
      act()
      return
    }
    setLaunch(kind)
    window.setTimeout(() => {
      setLaunch(null)
      act()
    }, 460)
  }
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
          <CertaintyGauge value={certainty} />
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
            <div
              className="deck"
              data-remaining={Math.min(2, total - index - 1)}
              data-launch={launch ?? undefined}
            >
              <span aria-hidden="true" className="deck-ghost deck-ghost--2" />
              <span aria-hidden="true" className="deck-ghost deck-ghost--1" />
              <TriageCard
                key={currentBook.id}
                book={currentBook}
                taste={taste}
                zoomed={zoomedId === currentBook.id}
                onToggleZoom={() =>
                  setZoomedId((z) => (z === currentBook.id ? null : currentBook.id))
                }
                onOpenDossier={() => onOpenDossier(currentBook)}
              />
            </div>
            <ProbeLine probe={probes[currentBook.id]} taste={taste} />
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Button
                data-variant="outline"
                className="h-8 justify-center text-xs"
                onClick={() => launchThen("pass", () => onTriage(currentBook, "pass"))}
              >
                <XIcon className="size-3.5" />
                Pass
              </Button>
              <Button
                data-variant="outline"
                className="h-8 justify-center text-xs"
                onClick={() => launchThen("keep", () => onTriage(currentBook, "radar"))}
              >
                <CheckIcon className="size-3.5" />
                Keep
              </Button>
              <Button
                data-variant="outline"
                className="h-8 justify-center text-xs"
                onClick={() => launchThen("read", () => onAlreadyRead(currentBook))}
              >
                <BookCheckIcon className="size-3.5" />
                Already read
              </Button>
              <Button
                data-variant="solid"
                className="h-8 justify-center text-xs"
                onClick={() => launchThen("must", () => onTriage(currentBook, "must"))}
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
            <ProbeLine probe={probes[currentMatchup.id]} taste={taste} />
            <div
              className="matchup grid grid-cols-1 gap-2 sm:grid-cols-2"
              data-launch={launch ?? undefined}
            >
              {(["a", "b"] as const).map((side) => {
                const opt = currentMatchup[side]
                const emblem = firstSubgenreEmblem(opt.tags)
                return (
                  <button
                    key={side}
                    type="button"
                    onClick={() => launchThen(side, () => onMatchup(currentMatchup, side))}
                    data-side={side}
                    className="matchup-card flex items-center gap-3 rounded-lg border border-neutral-200 bg-white p-3 text-left dark:border-neutral-800 dark:bg-neutral-950"
                  >
                    {emblem && (
                      <span className="neuro-socket inline-flex size-14 shrink-0 items-center justify-center overflow-hidden rounded-full p-1">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={emblem}
                          alt=""
                          aria-hidden="true"
                          className="size-full rounded-full object-contain"
                        />
                      </span>
                    )}
                    <div className="min-w-0">
                      <div className="font-display text-sm font-semibold tracking-wide text-slate-100">
                        <DecodedText
                          text={opt.title}
                          durationMs={420}
                          triggerKey={`${currentMatchup.id}-${side}`}
                        />
                      </div>
                      <div className="mt-0.5 font-mono text-[11px] text-slate-400">{opt.sub}</div>
                    </div>
                  </button>
                )
              })}
            </div>
          </div>
        ) : null}
      </CollapsiblePanel>
    </Collapsible>
  )
}

interface TriageCardProps {
  book: ScoredBook
  taste: TasteData
  zoomed: boolean
  onToggleZoom: () => void
  onOpenDossier: () => void
}

/** One card of the deck. Zooming lifts it toward you and opens the full brief. */
function TriageCard({ book, taste, zoomed, onToggleZoom, onOpenDossier }: TriageCardProps) {
  const bd = book.breakdown
  return (
    <div
      className="deck-card"
      data-zoomed={zoomed ? "" : undefined}
    >
      <div className="flex items-start gap-3.5">
        <button
          type="button"
          onClick={onToggleZoom}
          aria-label={zoomed ? `Zoom out of ${book.title}` : `Zoom in on ${book.title}`}
          className="deck-cover shrink-0 rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-500"
        >
          <BookCover
            bookId={book.id}
            title={book.title}
            author={book.author}
            coverUrl={book.cover_url}
            imprint={book.imprint}
            releaseDate={book.release_date}
            tags={book.matched_tags}
            honors={book.honors}
            size={zoomed ? "md" : "sm"}
          />
        </button>
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2 font-mono text-[11px] text-neutral-500">
              <span className="uppercase">{book.tier}</span>
              <span>·</span>
              <span className="truncate">
                {formatRelativeDate(book.days_until_release, book.release_date)}
              </span>
            </div>
            <span className="shrink-0 rounded-md border border-neutral-200 bg-white px-2 py-0.5 font-mono text-xs font-semibold dark:border-neutral-700 dark:bg-neutral-950">
              {book.match_score}
            </span>
          </div>
          <h3 className="font-display mt-0.5 text-base font-semibold tracking-tight text-slate-100">
            <DecodedText text={book.title} durationMs={440} triggerKey={book.id} />
          </h3>
          <p className="text-xs text-neutral-500">{book.author}</p>
          {book.synopsis && (
            <p
              className={`mt-1.5 text-xs leading-relaxed text-neutral-600 dark:text-neutral-400 ${
                zoomed ? "" : "line-clamp-2"
              }`}
            >
              {book.synopsis}
            </p>
          )}
          <Button
            data-variant="ghost"
            className="mt-1 h-7 gap-1.5 px-2 text-xs"
            aria-expanded={zoomed}
            onClick={onToggleZoom}
          >
            {zoomed ? (
              <ZoomOutIcon className="size-3.5" />
            ) : (
              <ZoomInIcon className="size-3.5" />
            )}
            <span>{zoomed ? "Zoom out" : "Zoom in"}</span>
          </Button>
        </div>
      </div>

      {zoomed && (
        <div className="deck-zoom-detail mt-3 space-y-3 border-t border-neutral-200 pt-3 dark:border-neutral-800">
          <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-xs sm:grid-cols-4">
            {[
              ["Release", book.release_date || "TBA"],
              ["Status", book.status || "Announced"],
              ["Imprint", book.imprint || "—"],
              ["Match", `${book.match_score} / 100`],
            ].map(([k, v]) => (
              <div key={k}>
                <dt className="font-mono text-[10px] uppercase text-neutral-500">{k}</dt>
                <dd className="mt-0.5 font-medium">{v}</dd>
              </div>
            ))}
          </dl>

          {(book.honors?.length ?? 0) > 0 && (
            <div className="flex flex-wrap gap-1.5" aria-label="Awards for this book">
              {sortHonors(book.honors).map((h) => (
                <HonorChip key={`${h.award}-${h.category}-${h.year}-${h.result}`} honor={h} />
              ))}
            </div>
          )}

          {(book.matched_tags.length > 0 || (book.awards?.length ?? 0) > 0) && (
            <div className="flex flex-wrap gap-1.5">
              {book.matched_tags.map((tag) => {
                const st = getSubgenreStyle(tag)
                return (
                  <span
                    key={tag}
                    className="inline-flex items-center gap-1.5 rounded-full border border-neutral-200 px-2.5 py-0.5 font-mono text-[11px] text-neutral-700 dark:border-neutral-800 dark:text-neutral-300"
                  >
                    <span
                      className="size-1.5 rounded-full"
                      style={{ backgroundColor: st.hex }}
                    />
                    {taste.tag_weights[tag]?.label ?? tag}
                  </span>
                )
              })}
              {(book.awards ?? []).map((aw) => (
                <span
                  key={aw}
                  title={`${book.author} has won the ${aw} for earlier work`}
                  className="rounded-full border border-dashed border-neutral-300 px-2.5 py-0.5 font-mono text-[11px] text-neutral-600 dark:border-neutral-700 dark:text-neutral-400"
                >
                  {aw}-winning author
                </span>
              ))}
            </div>
          )}

          <p className="flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-[11px] text-neutral-500">
            <span>Why {book.match_score}:</span>
            <span>Tier {bd.tierBase}</span>
            <span>Affinity +{bd.affinityBonus}</span>
            <span>Tags +{bd.tagScore}</span>
            {bd.awardScore > 0 && <span>Awards +{bd.awardScore}</span>}
            {bd.imprintScore > 0 && <span>Imprint +{bd.imprintScore}</span>}
            {bd.launchBonus > 0 && <span>Launch +{bd.launchBonus}</span>}
          </p>

          <div className="flex flex-wrap items-center gap-2">
            <Button data-variant="outline" className="h-7 gap-1.5 px-2.5 text-xs" onClick={onOpenDossier}>
              <PanelRightOpenIcon className="size-3.5" />
              <span>Open full dossier</span>
            </Button>
            {book.url && (
              <a
                href={book.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-xs font-medium text-neutral-600 underline underline-offset-4 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-100"
              >
                {book.source_name || "View source"}
                <ArrowUpRightIcon className="size-3.5" />
              </a>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

/** A small arc showing how much of the prior uncertainty is gone. */
function CertaintyGauge({ value }: { value: number }) {
  const pct = Math.round(Math.max(0, Math.min(1, value)) * 100)
  return (
    <span
      className="certainty-gauge hidden items-center gap-1 font-mono text-[10px] text-neutral-500 sm:inline-flex"
      title="How sure the taste model is, averaged over subgenres. Each answer shrinks the uncertainty of the subgenres it touches."
    >
      <svg viewBox="0 0 20 20" className="size-4" aria-hidden="true">
        <circle cx="10" cy="10" r="8" className="certainty-track" />
        <circle
          cx="10"
          cy="10"
          r="8"
          className="certainty-arc"
          pathLength={100}
          style={{ strokeDasharray: `${pct} 100` }}
        />
      </svg>
      <span>
        {pct}%<span className="sr-only"> taste certainty</span>
      </span>
    </span>
  )
}

/** Why this card: the least-certain subgenres it asks about. */
function ProbeLine({ probe, taste }: { probe?: Probe; taste: TasteData }) {
  if (!probe || probe.tags.length === 0) return null
  return (
    <p className="probe-line flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[11px] text-neutral-500">
      <span className="uppercase tracking-wider">Probing</span>
      {probe.tags.map(({ tag, sd }) => {
        const st = getSubgenreStyle(tag)
        return (
          <span key={tag} className="probe-chip inline-flex items-center gap-1" style={{ "--u": sd / 0.4 } as React.CSSProperties}>
            <span className="size-1.5 rounded-full" style={{ backgroundColor: st.hex }} />
            <span className="text-neutral-700 dark:text-neutral-300">{taste.tag_weights[tag]?.label ?? tag}</span>
            <span title="Uncertainty of this weight (one standard deviation)">±{sd.toFixed(2)}</span>
          </span>
        )
      })}
      <span className="ml-auto" title="Expected information from your answer, the entropy it removes from the taste model">
        {probe.bits.toFixed(2)} bits
      </span>
    </p>
  )
}
