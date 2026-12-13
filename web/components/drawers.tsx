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
import {
  Slider,
  SliderControl,
  SliderIndicator,
  SliderThumb,
  SliderTrack,
} from "@ui-sdk/react/slider"
import {
  AlertCircleIcon,
  BookmarkCheckIcon,
  BookmarkPlusIcon,
  CheckIcon,
  ChevronDownIcon,
  CloudIcon,
  CloudOffIcon,
  CompassIcon,
  CopyIcon,
  DownloadIcon,
  ExternalLinkIcon,
  FolderOpenIcon,
  GlobeIcon,
  HardDriveIcon,
  KeyRoundIcon,
  Link2Icon,
  Link2OffIcon,
  Loader2Icon,
  LockIcon,
  OrbitIcon,
  PlusIcon,
  RefreshCwIcon,
  SparklesIcon,
  StarIcon,
  Trash2Icon,
  TrophyIcon,
  UploadIcon,
  UserCheckIcon,
  XIcon,
} from "lucide-react"
import { Rating, RatingItem } from "@ui-sdk/react/rating"
import type { Author, AuthorTier, BookRecord, ReadingStatus, ScoredBook, TasteData } from "@/lib/types"
import {
  AUTHOR_GOAL_MIN,
  type AuthorExpansionSuggestion,
  computeAuthorEngagement,
} from "@/lib/expansion"
import { type FollowState, sameAuthor } from "@/lib/follows"
import { getSubgenreStyle } from "@/lib/subgenres"
import { REBEL_PATCHES, patchSrcById } from "@/lib/assets"
import type { ResolvedTheme, ThemeDecisionArgs } from "@/lib/model"
import { FRONTIER_THEME_KEYS, type DynamicTheme, type HorizonNudge, type ThemeAxis } from "@/lib/themes"
import {
  DEFAULT_EDITION_LANGUAGE,
  EDITION_LANGUAGES,
  type EditionLanguage,
  type LiveAuthorHit,
  mapSubjectsToTags,
  searchAuthorsLive,
} from "@/lib/live-catalog"
import { type CloudSyncState, buildMagicSyncLink, isValidSyncKey } from "@/lib/cloud-sync"
import {
  type ProgressionSummary,
  getOrbitalRankByIndex,
  loadProgressionRecord,
} from "@/lib/progression"
import { TasteRadar } from "./taste-radar"
import { ThemeCandidates, type ThemeOption } from "./theme-candidates"

const GITHUB_PAGES_BASE = "https://perihelion.davidparker.se/"

export interface AddAuthorMeta {
  key?: string
  notable_works?: string[]
  aliases?: string[]
}

interface AuthorsDrawerProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  authors: Author[]
  books?: BookRecord[]
  taste?: TasteData
  follows?: FollowState | null
  knownTagKeys?: string[]
  fetchingReleases?: boolean
  expansionSuggestions?: AuthorExpansionSuggestion[]
  liveExpansionHits?: (LiveAuthorHit & { matchedTag: string })[]
  scoutingExpansion?: boolean
  onAddAuthor: (name: string, tier: AuthorTier, tags?: string[], meta?: AddAuthorMeta) => void
  onMoveAuthor: (authorId: string, tier: AuthorTier) => void
  onRemoveAuthor?: (authorId: string) => void
  onToggleFollowAuthor?: (authorId: string) => void
  onDismissSuggestion?: (authorId: string) => void
  onScoutLiveExpansion?: () => void
  onRefreshReleases?: () => void
  onOpenOnboarding?: () => void
}

export function AuthorsDrawer({
  open,
  onOpenChange,
  authors,
  books = [],
  taste,
  follows,
  knownTagKeys = [],
  fetchingReleases = false,
  expansionSuggestions = [],
  liveExpansionHits = [],
  scoutingExpansion = false,
  onAddAuthor,
  onMoveAuthor,
  onRemoveAuthor,
  onToggleFollowAuthor,
  onDismissSuggestion,
  onScoutLiveExpansion,
  onRefreshReleases,
  onOpenOnboarding,
}: AuthorsDrawerProps) {
  const [tierFilter, setTierFilter] = React.useState<string>("all")
  const [newName, setNewName] = React.useState("")
  const [newTier, setNewTier] = React.useState<AuthorTier>("watchlist")
  const [liveHits, setLiveHits] = React.useState<LiveAuthorHit[]>([])
  const [searchedQuery, setSearchedQuery] = React.useState("")
  const [searching, setSearching] = React.useState(false)
  const [searchError, setSearchError] = React.useState<string | null>(null)
  const [retryNonce, setRetryNonce] = React.useState(0)
  const [activeHitIdx, setActiveHitIdx] = React.useState(0)

  const trimmedNewName = newName.trim()
  React.useEffect(() => {
    if (!open || trimmedNewName.length < 2) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      setSearching(true)
      setSearchError(null)
      searchAuthorsLive(trimmedNewName, controller.signal)
        .then((hits) => {
          if (!controller.signal.aborted) {
            setLiveHits(hits)
            setSearchedQuery(trimmedNewName)
            setActiveHitIdx(0)
            setSearching(false)
          }
        })
        .catch((err) => {
          if (!controller.signal.aborted && (err as Error)?.name !== "AbortError") {
            setLiveHits([])
            setSearchedQuery(trimmedNewName)
            setSearchError("Open Library busy — retry or click Add.")
            setSearching(false)
          }
        })
    }, 220)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [trimmedNewName, open, retryNonce])

  const isQueryActive = open && trimmedNewName.length >= 2
  const shownLiveHits = isQueryActive && searchedQuery === trimmedNewName ? liveHits : []
  const shownSearchError = isQueryActive && searchedQuery === trimmedNewName ? searchError : null
  const isSearching = isQueryActive && (searching || searchedQuery !== trimmedNewName) && !shownSearchError
  const showDropdown =
    isQueryActive &&
    (isSearching || shownLiveHits.length > 0 || Boolean(shownSearchError) || searchedQuery === trimmedNewName)

  const engagementByAuthor = React.useMemo(
    () => computeAuthorEngagement(authors, books),
    [authors, books]
  )

  const rosterEngagementSummary = React.useMemo(() => {
    const active = authors.filter((a) => a.tier !== "muted")
    let engaged = 0
    let devoted = 0
    for (const a of active) {
      const st = engagementByAuthor.get(a.id)
      if (st?.engaged) engaged++
      if (st?.devoted) devoted++
    }
    const nextGoal =
      active.length < AUTHOR_GOAL_MIN
        ? AUTHOR_GOAL_MIN
        : active.length < 40
          ? 40
          : Math.floor((active.length - 50) / 25) * 25 + 75
    return { activeCount: active.length, engaged, devoted, nextGoal }
  }, [authors, engagementByAuthor])

  const filtered = React.useMemo(() => {
    const order: Record<string, number> = { core: 0, watchlist: 1, muted: 2 }
    const bondOrder: Record<string, number> = {
      patron: 0,
      devoted: 1,
      explored: 2,
      queued: 3,
      unexplored: 4,
    }
    return authors
      .filter((a) => {
        if (tierFilter === "all") return true
        if (tierFilter === "engaged") return a.tier !== "muted" && Boolean(engagementByAuthor.get(a.id)?.engaged)
        return a.tier === tierFilter
      })
      .sort((a, b) => {
        if (tierFilter === "engaged") {
          const ea = engagementByAuthor.get(a.id)
          const eb = engagementByAuthor.get(b.id)
          return (
            (bondOrder[ea?.bond ?? "unexplored"] ?? 9) - (bondOrder[eb?.bond ?? "unexplored"] ?? 9) ||
            (eb?.readCount ?? 0) - (ea?.readCount ?? 0) ||
            a.name.localeCompare(b.name)
          )
        }
        return (order[a.tier] ?? 9) - (order[b.tier] ?? 9) || a.name.localeCompare(b.name)
      })
  }, [authors, tierFilter, engagementByAuthor])

  const pickHit = (hit: LiveAuthorHit) => {
    const mapped = mapSubjectsToTags(hit.subjects, knownTagKeys)
    onAddAuthor(hit.name, newTier, mapped, {
      key: hit.key,
      notable_works: hit.topWork ? [hit.topWork] : undefined,
      aliases: hit.alternateNames,
    })
    setNewName("")
    setLiveHits([])
    setSearchedQuery("")
    setActiveHitIdx(0)
  }

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!trimmedNewName) return
    if (shownLiveHits.length > 0 && activeHitIdx >= 0 && activeHitIdx < shownLiveHits.length) {
      pickHit(shownLiveHits[activeHitIdx])
      return
    }
    onAddAuthor(trimmedNewName, newTier)
    setNewName("")
    setLiveHits([])
    setSearchedQuery("")
    setActiveHitIdx(0)
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape" && newName.length > 0) {
      e.preventDefault()
      e.stopPropagation()
      setNewName("")
      setLiveHits([])
      setSearchedQuery("")
      return
    }
    if (!showDropdown || shownLiveHits.length === 0) return
    if (e.key === "ArrowDown") {
      e.preventDefault()
      setActiveHitIdx((i) => (i + 1) % shownLiveHits.length)
    } else if (e.key === "ArrowUp") {
      e.preventDefault()
      setActiveHitIdx((i) => (i - 1 + shownLiveHits.length) % shownLiveHits.length)
    }
  }

  return (
    <Drawer open={open} onOpenChange={onOpenChange} side="right">
      <DrawerBackdrop className="bg-black/30" />
      <DrawerContent className="flex h-full w-full max-w-md flex-col gap-4 border-l border-neutral-200 bg-white p-6 dark:border-neutral-800 dark:bg-neutral-950">
        <div className="flex items-start justify-between gap-4">
          <div>
            <DrawerTitle className="text-lg font-semibold">
              Author Roster ({authors.filter((a) => a.tier !== "muted").length})
            </DrawerTitle>
            <DrawerDescription className="text-xs text-neutral-500">
              Search any author worldwide to add them and pull their books live,
              refine tiers anytime, or opt into fresh suggestions.
            </DrawerDescription>
          </div>
          <DrawerClose data-variant="ghost" className="h-8 px-2 text-xs">
            Done
          </DrawerClose>
        </div>

        <div className="rounded-lg border border-cyan-500/20 bg-cyan-950/15 px-3 py-2.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[10px]">
            <span className="font-semibold text-cyan-300 uppercase">
              {rosterEngagementSummary.engaged} Engaged · {rosterEngagementSummary.devoted} Devoted
            </span>
            <span className="text-neutral-400">
              {rosterEngagementSummary.activeCount}/{rosterEngagementSummary.nextGoal} next roster milestone
            </span>
          </div>
          <p className="mt-1 text-[11px] leading-snug text-neutral-500 dark:text-neutral-400">
            Electing any new author&apos;s book to read auto-tracks them here (+10 TP per engaged author, +25 TP at 2+
            books).
          </p>
        </div>

        <div className="space-y-2">
          <form onSubmit={handleSubmit} className="flex items-center gap-1.5">
            <div className="relative min-w-0 flex-1">
              <input
                type="text"
                value={newName}
                onChange={(e) => {
                  const val = e.target.value
                  setNewName(val)
                  setActiveHitIdx(0)
                  if (val.trim().length < 2) {
                    setLiveHits([])
                    setSearchedQuery("")
                    setSearchError(null)
                    setSearching(false)
                  }
                }}
                onKeyDown={handleKeyDown}
                placeholder="Search any author (e.g. Iain M. Banks)"
                className="h-9 w-full rounded-md border border-neutral-200 bg-transparent pr-8 pl-3 text-sm outline-none focus:border-neutral-500 dark:border-neutral-800"
              />
              {isSearching && (
                <Loader2Icon className="absolute top-1/2 right-2.5 size-3.5 -translate-y-1/2 animate-spin text-neutral-400" />
              )}
            </div>
            <div className="relative shrink-0">
              <select
                value={newTier}
                onChange={(e) => setNewTier(e.target.value as AuthorTier)}
                aria-label="Tier"
                className="h-9 appearance-none rounded-md border border-neutral-200 bg-white pr-7 pl-2.5 text-xs outline-none focus:border-neutral-500 dark:border-neutral-800 dark:bg-neutral-950"
              >
                <option value="core">Core</option>
                <option value="watchlist">Watchlist</option>
              </select>
              <ChevronDownIcon className="pointer-events-none absolute top-1/2 right-2 size-3.5 -translate-y-1/2 text-neutral-400" />
            </div>
            <Button type="submit" data-variant="solid" className="h-9 shrink-0 px-3 text-xs">
              <PlusIcon className="size-3.5" />
              Add
            </Button>
          </form>

          {showDropdown && (
            <div className="max-h-52 overflow-y-auto rounded-md border border-neutral-200 bg-neutral-50 p-1 shadow-lg dark:border-neutral-800 dark:bg-neutral-900">
              <div className="flex items-center justify-between gap-1.5 px-2 py-1 font-mono text-[10px] uppercase text-neutral-500">
                <span className="inline-flex items-center gap-1.5">
                  <GlobeIcon className="size-3" />
                  <span>Open Library Matches</span>
                </span>
                <span>Click or Enter</span>
              </div>

              {isSearching && shownLiveHits.length === 0 && (
                <div className="flex items-center gap-2 px-2 py-2 text-xs text-neutral-500">
                  <Loader2Icon className="size-3.5 animate-spin" />
                  <span>Searching Open Library…</span>
                </div>
              )}

              {shownSearchError && (
                <div className="flex items-center justify-between gap-2 px-2 py-1.5 text-xs text-amber-600 dark:text-amber-300">
                  <span className="inline-flex items-center gap-1">
                    <AlertCircleIcon className="size-3.5 shrink-0" />
                    {shownSearchError}
                  </span>
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setSearchError(null)
                      setSearchedQuery("")
                      setRetryNonce((n) => n + 1)
                    }}
                    className="cursor-pointer font-mono text-[10px] underline"
                  >
                    Retry
                  </button>
                </div>
              )}

              {!isSearching && !shownSearchError && shownLiveHits.length === 0 && searchedQuery === trimmedNewName && (
                <div className="px-2 py-1.5 text-xs text-neutral-500">
                  No Open Library match — click Add to track &ldquo;{trimmedNewName}&rdquo; anyway.
                </div>
              )}

              {shownLiveHits.map((hit, idx) => {
                const existing = authors.find((a) => a.tier !== "muted" && sameAuthor(hit.name, a, authors))
                const highlighted = idx === activeHitIdx
                return (
                  <button
                    key={`${hit.key}-${idx}`}
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onMouseEnter={() => setActiveHitIdx(idx)}
                    onClick={() => pickHit(hit)}
                    className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded px-2 py-1.5 text-left text-xs transition-colors ${
                      highlighted
                        ? "bg-neutral-200/80 dark:bg-neutral-800"
                        : "hover:bg-neutral-200/60 dark:hover:bg-neutral-800/70"
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="truncate font-medium">{hit.name}</div>
                      <div className="truncate text-[11px] text-neutral-500">
                        {hit.topWork ? `Known for: ${hit.topWork}` : "Published author"}
                        {hit.workCount > 0 ? ` · ${hit.workCount} works` : ""}
                      </div>
                    </div>
                    {existing ? (
                      <span className="inline-flex shrink-0 items-center gap-0.5 font-mono text-[10px] text-emerald-600 dark:text-emerald-400">
                        <CheckIcon className="size-3" />
                        In list
                      </span>
                    ) : (
                      <PlusIcon className="size-3.5 shrink-0 text-neutral-400" />
                    )}
                  </button>
                )
              })}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <SegmentedControl
            aria-label="Filter authors by tier"
            value={tierFilter}
            onValueChange={(v) => setTierFilter(v ?? "all")}
          >
            <SegmentedControlIndicator />
            <SegmentedControlItem value="all">All</SegmentedControlItem>
            <SegmentedControlItem value="engaged">Engaged</SegmentedControlItem>
            <SegmentedControlItem value="core">Core</SegmentedControlItem>
            <SegmentedControlItem value="watchlist">Watch</SegmentedControlItem>
            <SegmentedControlItem value="muted">Muted</SegmentedControlItem>
          </SegmentedControl>

          <div className="flex shrink-0 items-center gap-1.5">
            {onOpenOnboarding && (
              <Button
                type="button"
                data-variant="outline"
                onClick={() => {
                  onOpenChange(false)
                  onOpenOnboarding()
                }}
                className="h-8 shrink-0 gap-1 px-2 text-xs"
                title="Refine or expand your author roster in the guided picker"
              >
                <SparklesIcon className="size-3" />
                <span>Refine</span>
              </Button>
            )}
            {onRefreshReleases && (
              <Button
                type="button"
                data-variant="outline"
                disabled={fetchingReleases}
                onClick={onRefreshReleases}
                className="h-8 shrink-0 gap-1 px-2 text-xs"
              >
                <RefreshCwIcon className={`size-3 ${fetchingReleases ? "animate-spin" : ""}`} />
                <span>{fetchingReleases ? "Fetching…" : "Fetch Live"}</span>
              </Button>
            )}
          </div>
        </div>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
          <div className="space-y-2">
            {filtered.map((author) => {
              const followed = Boolean(follows?.authors[author.id])
              const stats = engagementByAuthor.get(author.id)
              const count = stats?.totalBooks ?? 0
              const engageBits: string[] = []
              if (stats?.readCount) engageBits.push(`${stats.readCount} read`)
              if (stats?.readingCount) engageBits.push(`${stats.readingCount} reading`)
              if (stats?.queuedCount) engageBits.push(`${stats.queuedCount} queued`)
              if (stats?.avgRating) engageBits.push(`${stats.avgRating.toFixed(1)}★ avg`)
              if (stats?.reviewCount) engageBits.push(`${stats.reviewCount} rev`)
              const bondTone =
                stats?.bond === "patron"
                  ? "border-amber-400/50 bg-amber-500/15 text-amber-300"
                  : stats?.bond === "devoted"
                    ? "border-emerald-400/50 bg-emerald-500/15 text-emerald-300"
                    : stats?.bond === "explored"
                      ? "border-cyan-400/45 bg-cyan-500/15 text-cyan-300"
                      : stats?.bond === "queued"
                        ? "border-indigo-400/40 bg-indigo-500/10 text-indigo-300"
                        : ""
              return (
                <div
                  key={author.id}
                  className="flex flex-col gap-2 rounded-lg border border-neutral-200 p-3 dark:border-neutral-800"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="block truncate text-sm font-medium">{author.name}</span>
                        {stats && stats.bond !== "unexplored" && (
                          <span
                            className={`shrink-0 rounded border px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase ${bondTone}`}
                          >
                            {stats.bondLabel}
                          </span>
                        )}
                      </div>
                      <span className="font-mono text-[10px] text-neutral-500">
                        {count} {count === 1 ? "book" : "books"} on radar
                        {engageBits.length > 0
                          ? ` · ${engageBits.join(" · ")}`
                          : author.notable_works?.[0]
                            ? ` · ${author.notable_works[0]}`
                            : ""}
                      </span>
                    </div>
                    <span className="shrink-0 rounded bg-neutral-100 px-1.5 py-0.5 font-mono text-[10px] uppercase text-neutral-600 dark:bg-neutral-900 dark:text-neutral-400">
                      {author.tier}
                    </span>
                  </div>
                  {author.tags.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {author.tags.slice(0, 3).map((t) => (
                        <span
                          key={t}
                          className="rounded bg-neutral-100 px-1.5 py-0.5 font-mono text-[9.5px] text-neutral-600 dark:bg-neutral-900 dark:text-neutral-400"
                        >
                          {taste?.tag_weights?.[t]?.label ?? t.replace(/-/g, " ")}
                        </span>
                      ))}
                    </div>
                  )}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {onToggleFollowAuthor && author.tier !== "muted" && (
                      <Button
                        data-variant="outline"
                        className={`h-7 gap-1 px-2 text-xs ${
                          followed ? "border-amber-400/60 text-amber-600 dark:text-amber-300" : ""
                        }`}
                        onClick={() => onToggleFollowAuthor(author.id)}
                      >
                        {followed ? <BookmarkCheckIcon className="size-3" /> : <BookmarkPlusIcon className="size-3" />}
                        {followed ? "Following" : "Follow"}
                      </Button>
                    )}
                    {author.tier !== "core" && (
                      <Button
                        data-variant="outline"
                        className="h-7 px-2 text-xs"
                        onClick={() => onMoveAuthor(author.id, "core")}
                      >
                        Core
                      </Button>
                    )}
                    {author.tier !== "watchlist" && (
                      <Button
                        data-variant="outline"
                        className="h-7 px-2 text-xs"
                        onClick={() => onMoveAuthor(author.id, "watchlist")}
                      >
                        Watchlist
                      </Button>
                    )}
                    {author.tier !== "muted" && (
                      <Button
                        data-variant="ghost"
                        className="h-7 px-2 text-xs text-neutral-500"
                        onClick={() => onMoveAuthor(author.id, "muted")}
                      >
                        Mute
                      </Button>
                    )}
                    {onRemoveAuthor && (
                      <Button
                        data-variant="ghost"
                        className="ml-auto h-7 px-1.5 text-xs text-neutral-400 hover:text-rose-500"
                        aria-label={`Remove ${author.name}`}
                        title="Remove from roster"
                        onClick={() => onRemoveAuthor(author.id)}
                      >
                        <Trash2Icon className="size-3.5" />
                      </Button>
                    )}
                  </div>
                </div>
              )
            })}
          </div>

          {/* Gentle Opt-In Author Expansion Suggestions */}
          {(expansionSuggestions.length > 0 || liveExpansionHits.length > 0 || onScoutLiveExpansion) && (
            <div className="space-y-2 rounded-lg border border-dashed border-neutral-300 bg-neutral-50/70 p-3 dark:border-neutral-800 dark:bg-neutral-900/40">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-neutral-600 dark:text-neutral-300">
                  <CompassIcon className="size-3.5 text-cyan-500" />
                  <span>Expand Your Orbit</span>
                </div>
                {onScoutLiveExpansion && (
                  <Button
                    type="button"
                    data-variant="ghost"
                    disabled={scoutingExpansion}
                    onClick={onScoutLiveExpansion}
                    className="h-6 gap-1 px-2 text-[11px]"
                  >
                    <GlobeIcon className={`size-3 ${scoutingExpansion ? "animate-spin" : ""}`} />
                    <span>{scoutingExpansion ? "Scouting…" : "Scout Open Library"}</span>
                  </Button>
                )}
              </div>
              <p className="text-[11px] leading-snug text-neutral-500">
                Optional suggestions based on your tastes and under-explored subgenres—never added unless you choose them.
              </p>

              <div className="space-y-1.5">
                {expansionSuggestions.map((s) => (
                  <div
                    key={s.id}
                    className="flex items-center justify-between gap-2 rounded-md border border-neutral-200 bg-white px-2.5 py-2 dark:border-neutral-800 dark:bg-neutral-950"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-xs font-medium">{s.name}</div>
                      <div className="truncate text-[10.5px] text-neutral-500">{s.reason}</div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <Button
                        type="button"
                        data-variant="outline"
                        className="h-6 px-2 text-[10.5px]"
                        onClick={() =>
                          onAddAuthor(s.name, "watchlist", s.tags, {
                            notable_works: s.notableWork ? [s.notableWork] : undefined,
                          })
                        }
                      >
                        + Watch
                      </Button>
                      <Button
                        type="button"
                        data-variant="ghost"
                        className="h-6 px-1.5 text-[10.5px]"
                        onClick={() =>
                          onAddAuthor(s.name, "core", s.tags, {
                            notable_works: s.notableWork ? [s.notableWork] : undefined,
                          })
                        }
                      >
                        + Core
                      </Button>
                      {onDismissSuggestion && (
                        <button
                          type="button"
                          onClick={() => onDismissSuggestion(s.id)}
                          aria-label={`Dismiss suggestion ${s.name}`}
                          className="cursor-pointer rounded p-1 text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200"
                        >
                          <XIcon className="size-3" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}

                {liveExpansionHits.map((hit) => (
                  <div
                    key={`live-${hit.key}`}
                    className="flex items-center justify-between gap-2 rounded-md border border-cyan-500/25 bg-cyan-950/10 px-2.5 py-2"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-xs font-medium">{hit.name}</div>
                      <div className="truncate text-[10.5px] text-neutral-500">
                        Open Library · {taste?.tag_weights?.[hit.matchedTag]?.label ?? hit.matchedTag.replace(/-/g, " ")}
                        {hit.topWork ? ` · ${hit.topWork}` : ""}
                      </div>
                    </div>
                    <Button
                      type="button"
                      data-variant="outline"
                      className="h-6 shrink-0 px-2 text-[10.5px]"
                      onClick={() =>
                        onAddAuthor(hit.name, "watchlist", mapSubjectsToTags(hit.subjects, knownTagKeys), {
                          key: hit.key,
                          notable_works: hit.topWork ? [hit.topWork] : undefined,
                          aliases: hit.alternateNames,
                        })
                      }
                    >
                      + Watch
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </DrawerContent>
    </Drawer>
  )
}

interface TasteDrawerProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  taste: TasteData
  onChangeThreshold: (val: number) => void
  onChangeWeight: (tagKey: string, val: number) => void
  /** The model's theme distribution for the radar (themeDistribution). */
  axes?: ThemeAxis[]
  /** Candidate themes waiting for a decision (model.themes with status "candidate"). */
  themeCandidates?: ResolvedTheme[]
  /** Merge targets for a candidate: active themes and subgenres. */
  themeTargets?: ThemeOption[]
  dynamicThemes?: DynamicTheme[]
  horizonNudges?: HorizonNudge[]
  scoutingThemeKey?: string | null
  onThemeDecision?: (args: ThemeDecisionArgs) => void
  onScoutTheme?: (themeKey: string, label: string) => void
  onSelectTheme?: (themeKey: string) => void
  onOpenBook?: (book: ScoredBook) => void
  onWatchAuthor?: (name: string, tags: string[]) => void
}

export function TasteDrawer({
  open,
  onOpenChange,
  taste,
  onChangeThreshold,
  onChangeWeight,
  axes,
  themeCandidates = [],
  themeTargets = [],
  dynamicThemes = [],
  horizonNudges = [],
  scoutingThemeKey = null,
  onThemeDecision,
  onScoutTheme,
  onSelectTheme,
  onOpenBook,
  onWatchAuthor,
}: TasteDrawerProps) {
  const themeByKey = React.useMemo(
    () => new Map(dynamicThemes.map((t) => [t.key, t])),
    [dynamicThemes]
  )
  const tagEntries = Object.entries(taste.tag_weights ?? {})
  const coreEntries = tagEntries.filter(([k]) => !FRONTIER_THEME_KEYS.has(k))
  const frontierEntries = tagEntries.filter(([k]) => FRONTIER_THEME_KEYS.has(k))

  return (
    <Drawer open={open} onOpenChange={onOpenChange} side="right">
      <DrawerBackdrop className="bg-black/30" />
      <DrawerContent className="flex h-full w-full max-w-md flex-col gap-4 border-l border-neutral-200 bg-white p-6 dark:border-neutral-800 dark:bg-neutral-950">
        <div className="flex items-start justify-between gap-4">
          <div>
            <DrawerTitle className="text-lg font-semibold">
              Taste Engine
            </DrawerTitle>
            <DrawerDescription className="text-xs text-neutral-500">
              Live subgenre weights re-score every book and steer Tuesday&apos;s
              Antigravity discovery run.
            </DrawerDescription>
          </div>
          <DrawerClose data-variant="ghost" className="h-8 px-2 text-xs">
            Done
          </DrawerClose>
        </div>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto pr-1">
          <div className="rounded-lg border border-neutral-200 bg-neutral-50/60 p-3 dark:border-neutral-800 dark:bg-neutral-900/30">
            <TasteRadar taste={taste} axes={axes} />
          </div>

          {onThemeDecision && (
            <ThemeCandidates
              candidates={themeCandidates}
              labelOf={(key) => taste.tag_weights[key]?.label ?? themeTargets.find((o) => o.key === key)?.label ?? key}
              mergeTargets={themeTargets}
              onDecide={onThemeDecision}
            />
          )}

          <div className="rounded-lg border border-neutral-200 bg-neutral-50/70 p-3.5 dark:border-neutral-800 dark:bg-neutral-900/40">
            <div className="mb-2 flex items-center justify-between text-xs">
              <span className="font-medium">Watchlist Email Threshold</span>
              <span className="font-mono font-semibold" title="Email when the chance you'd rate a book 4★ or more reaches this">
                {taste.email_threshold}% P(≥4★)
              </span>
            </div>
            <Slider
              min={60}
              max={95}
              step={1}
              value={taste.email_threshold}
              onValueChange={(v) =>
                onChangeThreshold(Array.isArray(v) ? v[0] : v)
              }
            >
              <SliderControl>
                <SliderTrack>
                  <SliderIndicator />
                  <SliderThumb aria-label="Email threshold" />
                </SliderTrack>
              </SliderControl>
            </Slider>
          </div>

          {horizonNudges.length > 0 && (
            <div className="rounded-lg border border-fuchsia-500/30 bg-fuchsia-950/10 p-3.5 dark:border-fuchsia-500/30 dark:bg-fuchsia-950/15">
              <div className="mb-1 flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-mono text-[10.5px] font-semibold tracking-wider text-fuchsia-700 uppercase dark:text-fuchsia-300">
                  <CompassIcon className="size-3.5" />
                  &lt;75% Horizon Nudges
                </span>
                <span className="font-mono text-[10px] text-neutral-500">
                  New genres &amp; voices
                </span>
              </div>
              <p className="mb-2.5 text-[11px] leading-snug text-neutral-500">
                Gentle stretches outside your comfort orbit. Electing any book automatically adds its author to your
                roster.
              </p>
              <div className="space-y-2">
                {horizonNudges.slice(0, 4).map((n) => (
                  <div
                    key={n.book.id}
                    className="rounded-md border border-neutral-200/80 bg-white/70 p-2.5 dark:border-neutral-800 dark:bg-neutral-950/60"
                    style={{ borderLeftWidth: 2, borderLeftColor: n.themeHex }}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="truncate text-xs font-semibold">{n.book.title}</div>
                        <div className="truncate text-[11px] text-neutral-500">{n.book.author}</div>
                      </div>
                      <span
                        className="shrink-0 rounded border px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase"
                        style={{ borderColor: `${n.themeHex}55`, color: n.themeHex }}
                      >
                        {n.badge}
                      </span>
                    </div>
                    <p className="mt-1 text-[10.5px] leading-snug text-neutral-500">{n.reason}</p>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {onOpenBook && (
                        <Button
                          data-variant="outline"
                          className="h-6 px-2 text-[10.5px]"
                          onClick={() => onOpenBook(n.book)}
                        >
                          Inspect
                        </Button>
                      )}
                      {onWatchAuthor && n.isNewAuthor && (
                        <Button
                          data-variant="ghost"
                          className="h-6 gap-1 px-2 text-[10.5px]"
                          onClick={() => onWatchAuthor(n.book.author, n.book.tags ?? [])}
                        >
                          <PlusIcon className="size-3" />
                          Watch {n.book.author.split(" ").slice(-1)[0]}
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="space-y-4">
            <div className="font-mono text-[10.5px] font-semibold tracking-wider text-neutral-500 uppercase">
              Core Subgenres ({coreEntries.length})
            </div>
            {coreEntries.map(([key, item]) => {
              const st = getSubgenreStyle(key)
              const meta = themeByKey.get(key)
              return (
                <div key={key} className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="inline-flex items-center gap-1.5 font-medium">
                      <span
                        className="size-2 rounded-full"
                        style={{ backgroundColor: st.hex }}
                      />
                      {item.label}
                      {meta && meta.count > 0 && (
                        <span className="font-mono text-[10px] text-neutral-400">({meta.count})</span>
                      )}
                    </span>
                    <span className="font-mono text-neutral-500">
                      {Number(item.weight).toFixed(2)}×
                    </span>
                  </div>
                  <Slider
                    min={0.2}
                    max={2.0}
                    step={0.05}
                    value={item.weight}
                    onValueChange={(v) =>
                      onChangeWeight(key, Array.isArray(v) ? v[0] : v)
                    }
                  >
                    <SliderControl>
                      <SliderTrack>
                        <SliderIndicator />
                        <SliderThumb aria-label={item.label} />
                      </SliderTrack>
                    </SliderControl>
                  </Slider>
                </div>
              )
            })}
          </div>

          {frontierEntries.length > 0 && (
            <div className="space-y-4 border-t border-neutral-200 pt-4 dark:border-neutral-800">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[10.5px] font-semibold tracking-wider text-fuchsia-600 uppercase dark:text-fuchsia-300">
                  Frontier &amp; Adjacent Genres ({frontierEntries.length})
                </span>
                <span className="font-mono text-[9.5px] text-neutral-500">&lt;75% Nudges</span>
              </div>
              {frontierEntries.map(([key, item]) => {
                const st = getSubgenreStyle(key)
                const meta = themeByKey.get(key)
                return (
                  <div key={key} className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="inline-flex min-w-0 items-center gap-1.5 font-medium">
                        <span
                          className="size-2 shrink-0 rounded-full"
                          style={{ backgroundColor: st.hex }}
                        />
                        <span className="truncate">{item.label}</span>
                        {meta && (
                          <span className="shrink-0 font-mono text-[10px] text-neutral-400">
                            {meta.frontierCount} &lt;75%
                          </span>
                        )}
                      </span>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {onSelectTheme && (
                          <button
                            type="button"
                            onClick={() => onSelectTheme(key)}
                            className="cursor-pointer rounded border border-neutral-300 px-1.5 py-0.5 font-mono text-[9px] text-neutral-600 uppercase hover:border-cyan-400 hover:text-cyan-400 dark:border-neutral-700 dark:text-neutral-300"
                          >
                            View
                          </button>
                        )}
                        {onScoutTheme && (
                          <button
                            type="button"
                            disabled={scoutingThemeKey !== null}
                            onClick={() => onScoutTheme(key, item.label)}
                            className="inline-flex cursor-pointer items-center gap-1 rounded border border-fuchsia-400/40 bg-fuchsia-500/10 px-1.5 py-0.5 font-mono text-[9px] text-fuchsia-600 uppercase hover:border-fuchsia-400 dark:text-fuchsia-300 disabled:opacity-50"
                          >
                            {scoutingThemeKey === key ? (
                              <Loader2Icon className="size-2.5 animate-spin" />
                            ) : (
                              <SparklesIcon className="size-2.5" />
                            )}
                            Scout
                          </button>
                        )}
                        <span className="font-mono text-neutral-500">
                          {Number(item.weight).toFixed(2)}×
                        </span>
                      </div>
                    </div>
                    {item.description && (
                      <p className="text-[10.5px] leading-snug text-neutral-500">{item.description}</p>
                    )}
                    <Slider
                      min={0.2}
                      max={2.0}
                      step={0.05}
                      value={item.weight}
                      onValueChange={(v) =>
                        onChangeWeight(key, Array.isArray(v) ? v[0] : v)
                      }
                    >
                      <SliderControl>
                        <SliderTrack>
                          <SliderIndicator />
                          <SliderThumb aria-label={item.label} />
                        </SliderTrack>
                      </SliderControl>
                    </Slider>
                  </div>
                )
              })}
            </div>
          )}

          {taste.feedback_history.length > 0 && (
            <div className="border-t border-neutral-200 pt-4 dark:border-neutral-800">
              <div className="mb-2 font-mono text-[11px] uppercase text-neutral-500">
                Recent Calibration Log
              </div>
              <div className="space-y-1.5">
                {taste.feedback_history.slice(0, 8).map((entry, idx) => (
                  <div
                    key={`${entry.date}-${idx}`}
                    className="rounded-md bg-neutral-50 px-2.5 py-2 text-xs text-neutral-600 dark:bg-neutral-900 dark:text-neutral-400"
                  >
                    <span className="font-mono text-[10px] text-neutral-400">
                      {entry.date}
                    </span>{" "}
                    · {entry.note || entry.target}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </DrawerContent>
    </Drawer>
  )
}

interface SyncDrawerProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCommitGitHub: () => void
  onCopyUrl: (url: string) => void
  onSaveSettings: (repo: string, branch: string, token: string) => void
  onClearToken: () => void
  initialRepo: string
  initialBranch: string
  initialToken: string
}

export function SyncDrawer({
  open,
  onOpenChange,
  onCommitGitHub,
  onCopyUrl,
  onSaveSettings,
  onClearToken,
  initialRepo,
  initialBranch,
  initialToken,
}: SyncDrawerProps) {
  const [repo, setRepo] = React.useState(initialRepo)
  const [branch, setBranch] = React.useState(initialBranch)
  const [token, setToken] = React.useState(initialToken)

  // Reset the form from saved settings each time the drawer opens.
  const [wasOpen, setWasOpen] = React.useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) {
      setRepo(initialRepo)
      setBranch(initialBranch)
      setToken(initialToken)
    }
  }

  const feeds = [
    { path: "api/upcoming.json", label: "Upcoming Releases JSON" },
    { path: "api/authors.json", label: "Authors JSON" },
    { path: "api/taste.json", label: "Taste Profile JSON" },
    { path: "releases.ics", label: "Calendar Subscription (.ics)" },
    { path: "feed.xml", label: "RSS Feed (.xml)" },
  ]

  return (
    <Drawer open={open} onOpenChange={onOpenChange} side="right">
      <DrawerBackdrop className="bg-black/30" />
      <DrawerContent className="flex h-full w-full max-w-md flex-col gap-4 border-l border-neutral-200 bg-white p-6 dark:border-neutral-800 dark:bg-neutral-950">
        <div className="flex items-start justify-between gap-4">
          <div>
            <DrawerTitle className="text-lg font-semibold">
              GitHub Sync &amp; Feeds
            </DrawerTitle>
            <DrawerDescription className="text-xs text-neutral-500">
              Commit calibration changes to{" "}
              <code>drphagefordays/perihelion</code> so Tuesday&apos;s
              Antigravity run picks them up.
            </DrawerDescription>
          </div>
          <DrawerClose data-variant="ghost" className="h-8 px-2 text-xs">
            Done
          </DrawerClose>
        </div>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto pr-1">
          <div className="space-y-2.5">
            <label className="block space-y-1 text-xs">
              <span className="font-mono text-[10px] uppercase text-neutral-500">
                Repository (owner/repo)
              </span>
              <input
                type="text"
                value={repo}
                onChange={(e) => setRepo(e.target.value)}
                className="h-9 w-full rounded-md border border-neutral-200 bg-transparent px-3 text-sm dark:border-neutral-800"
              />
            </label>
            <label className="block space-y-1 text-xs">
              <span className="font-mono text-[10px] uppercase text-neutral-500">
                Branch
              </span>
              <input
                type="text"
                value={branch}
                onChange={(e) => setBranch(e.target.value)}
                className="h-9 w-full rounded-md border border-neutral-200 bg-transparent px-3 text-sm dark:border-neutral-800"
              />
            </label>
            <label className="block space-y-1 text-xs">
              <span className="font-mono text-[10px] uppercase text-neutral-500">
                Fine-Grained GitHub PAT (stored only in browser)
              </span>
              <input
                type="password"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="github_pat_..."
                className="h-9 w-full rounded-md border border-neutral-200 bg-transparent px-3 text-sm dark:border-neutral-800"
              />
            </label>
            <div className="flex gap-2 pt-1">
              <Button
                data-variant="solid"
                className="h-8 flex-1 justify-center text-xs"
                onClick={() => onSaveSettings(repo, branch, token)}
              >
                Save Token
              </Button>
              <Button
                data-variant="outline"
                className="h-8 text-xs"
                onClick={onCommitGitHub}
              >
                Commit Now
              </Button>
              <Button
                data-variant="ghost"
                className="h-8 text-xs text-neutral-500"
                onClick={() => {
                  setToken("")
                  onClearToken()
                }}
              >
                Clear
              </Button>
            </div>
          </div>

          <div className="border-t border-neutral-200 pt-4 dark:border-neutral-800">
            <div className="mb-2 font-mono text-[11px] uppercase text-neutral-500">
              API &amp; Feeds
            </div>
            <div className="space-y-1.5">
              {feeds.map((f) => {
                const fullUrl = `${GITHUB_PAGES_BASE}${f.path}`
                return (
                  <div
                    key={f.path}
                    className="flex items-center justify-between gap-2 rounded-md border border-neutral-200 px-3 py-2 text-xs dark:border-neutral-800"
                  >
                    <span>{f.label}</span>
                    <div className="flex items-center gap-1">
                      <a
                        href={fullUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex h-7 items-center px-1.5 text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-100"
                        aria-label={`Open ${f.label}`}
                      >
                        <ExternalLinkIcon className="size-3.5" />
                      </a>
                      <Button
                        data-variant="ghost"
                        className="h-7 px-1.5"
                        aria-label={`Copy ${f.label}`}
                        onClick={() => onCopyUrl(fullUrl)}
                      >
                        <CopyIcon className="size-3.5" />
                      </Button>
                    </div>
                  </div>
                )
              })}
            </div>
          </div>

          <div className="border-t border-neutral-200 pt-4 dark:border-neutral-800">
            <div className="mb-1.5 font-mono text-[11px] uppercase text-neutral-500">
              Gmail Reply Commands
            </div>
            <pre className="rounded-lg bg-neutral-900 p-3 font-mono text-xs text-neutral-100 dark:bg-neutral-900">
{`promote Martha Wells
watch Suzanne Palmer
add Ted Chiang
mute Some Author`}
            </pre>
          </div>
        </div>
      </DrawerContent>
    </Drawer>
  )
}

export interface LogBookInput {
  title: string
  author: string
  reading_status: ReadingStatus
  rating: number
  tags: string[]
  user_note: string
}

interface LogBookDrawerProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  authors: Author[]
  taste: TasteData
  onLogBook: (input: LogBookInput) => void
}

export function LogBookDrawer({
  open,
  onOpenChange,
  authors,
  taste,
  onLogBook,
}: LogBookDrawerProps) {
  const [title, setTitle] = React.useState("")
  const [author, setAuthor] = React.useState("")
  const [status, setStatus] = React.useState<ReadingStatus>("read")
  // A1: no rating (0) and no tags until the reader picks them; recordLog
  // keeps a rating only for status "read".
  const [rating, setRating] = React.useState<number>(0)
  const [selectedTags, setSelectedTags] = React.useState<string[]>([])
  const [note, setNote] = React.useState("")

  const toggleTag = (tag: string) => {
    setSelectedTags((prev) =>
      prev.includes(tag)
        ? prev.filter((t) => t !== tag)
        : prev.length < 4
          ? [...prev, tag]
          : prev
    )
  }

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!title.trim() || !author.trim()) return
    onLogBook({
      title: title.trim(),
      author: author.trim(),
      reading_status: status,
      rating,
      tags: selectedTags,
      user_note: note.trim(),
    })
    setTitle("")
    setAuthor("")
    setNote("")
    setRating(0)
    onOpenChange(false)
  }

  return (
    <Drawer open={open} onOpenChange={onOpenChange} side="right">
      <DrawerBackdrop className="bg-black/30" />
      <DrawerContent className="flex h-full w-full max-w-md flex-col gap-4 border-l border-neutral-200 bg-white p-6 dark:border-neutral-800 dark:bg-neutral-950">
        <div className="flex items-start justify-between gap-4">
          <div>
            <DrawerTitle className="text-lg font-semibold">
              Catalog a Book
            </DrawerTitle>
            <DrawerDescription className="text-xs text-neutral-500">
              Log a book you&apos;ve read or are reading. Your star rating feeds
              directly into your Taste Radar.
            </DrawerDescription>
          </div>
          <DrawerClose data-variant="ghost" className="h-8 px-2 text-xs">
            Cancel
          </DrawerClose>
        </div>

        <form
          onSubmit={handleSubmit}
          className="min-h-0 flex-1 space-y-4 overflow-y-auto pr-1"
        >
          <label className="block space-y-1 text-xs">
            <span className="font-mono text-[10px] uppercase text-neutral-500">
              Book Title
            </span>
            <input
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Children of Time, House of Suns"
              className="h-9 w-full rounded-md border border-neutral-200 bg-transparent px-3 text-sm outline-none focus:border-neutral-500 dark:border-neutral-800"
            />
          </label>

          <label className="block space-y-1 text-xs">
            <span className="font-mono text-[10px] uppercase text-neutral-500">
              Author
            </span>
            <input
              type="text"
              required
              list="known-authors-datalist"
              value={author}
              onChange={(e) => setAuthor(e.target.value)}
              placeholder="e.g. Adrian Tchaikovsky"
              className="h-9 w-full rounded-md border border-neutral-200 bg-transparent px-3 text-sm outline-none focus:border-neutral-500 dark:border-neutral-800"
            />
            <datalist id="known-authors-datalist">
              {authors.map((a) => (
                <option key={a.id} value={a.name} />
              ))}
            </datalist>
          </label>

          <div className="space-y-1.5">
            <span className="font-mono text-[10px] uppercase text-neutral-500">
              Shelf Status
            </span>
            <div>
              <SegmentedControl
                aria-label="Shelf status"
                value={status}
                onValueChange={(v) => {
                  if (v) setStatus(v as ReadingStatus)
                }}
              >
                <SegmentedControlIndicator />
                <SegmentedControlItem value="read">Read</SegmentedControlItem>
                <SegmentedControlItem value="reading">Reading</SegmentedControlItem>
                <SegmentedControlItem value="want">Want to Read</SegmentedControlItem>
              </SegmentedControl>
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-mono text-[10px] uppercase text-neutral-500">
                Star Rating
              </span>
              <span className="font-mono font-semibold text-amber-600 dark:text-amber-400">
                {rating.toFixed(1)} / 5.0 ★
              </span>
            </div>
            <Rating
              aria-label="Book rating"
              step={0.5}
              value={rating}
              onValueChange={(val) => {
                if (typeof val === "number") setRating(val)
              }}
              className="flex items-center gap-1"
            >
              <RatingItem>
                {({ fill }) => (
                  <StarIcon
                    aria-hidden="true"
                    className={`size-5 transition-transform hover:scale-110 ${
                      fill > 0
                        ? "text-amber-500"
                        : "text-neutral-300 dark:text-neutral-700"
                    }`}
                    fill={fill >= 0.5 ? "currentColor" : "none"}
                  />
                )}
              </RatingItem>
            </Rating>
          </div>

          <div className="space-y-1.5">
            <span className="font-mono text-[10px] uppercase text-neutral-500">
              Subgenres (pick up to 4 — tunes Taste Radar)
            </span>
            <div className="flex flex-wrap gap-1.5">
              {Object.entries(taste.tag_weights).map(([key, item]) => {
                const st = getSubgenreStyle(key)
                const active = selectedTags.includes(key)
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => toggleTag(key)}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[11px] transition-colors ${
                      active
                        ? "font-medium"
                        : "border-neutral-200 text-neutral-500 hover:border-neutral-400 dark:border-neutral-800"
                    }`}
                    style={
                      active
                        ? {
                            borderColor: st.border,
                            backgroundColor: st.softBg,
                            color: st.hex,
                          }
                        : undefined
                    }
                  >
                    <span
                      className="size-1.5 rounded-full"
                      style={{ backgroundColor: st.hex }}
                    />
                    {item.label}
                  </button>
                )
              })}
            </div>
          </div>

          <label className="block space-y-1 text-xs">
            <span className="font-mono text-[10px] uppercase text-neutral-500">
              Short Note (optional)
            </span>
            <textarea
              rows={2}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="What stood out about it?"
              className="w-full rounded-md border border-neutral-200 bg-transparent p-2.5 text-sm outline-none focus:border-neutral-500 dark:border-neutral-800"
            />
          </label>

          <Button
            type="submit"
            data-variant="solid"
            className="h-9 w-full justify-center text-xs"
          >
            <PlusIcon className="size-3.5" />
            Save to Reading List
          </Button>
        </form>
      </DrawerContent>
    </Drawer>
  )
}

export interface SoftProfileMeta {
  id: string
  name: string
  createdAt: string
  patchId?: string
}

interface ProfileDrawerProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  profiles: SoftProfileMeta[]
  activeProfileId: string
  progression?: ProgressionSummary
  onOpenRankDrawer?: () => void
  preferredLanguage?: EditionLanguage
  cloudSyncKey?: string
  cloudSyncStatus?: CloudSyncState
  cloudSyncVersion?: number
  cloudSyncLastAt?: string | null
  cloudSyncError?: string | null
  onSyncCloudNow?: () => void
  onLinkCloudKey?: (rawKey: string) => Promise<boolean>
  linkedFileName?: string | null
  linkedFileNeedsReconnect?: boolean
  supportsDiskMemory?: boolean
  onSwitchProfile: (profileId: string) => void
  onCreateProfile: (name: string, mode: "starter" | "blank", patchId: string) => void
  onUpdateProfilePatch?: (profileId: string, patchId: string) => void
  onChangePreferredLanguage?: (lang: EditionLanguage) => void
  onDeleteProfile: (profileId: string) => void
  onExportProfile: () => void
  onImportProfile: (jsonText: string) => void
  onLinkNewMemoryFile?: () => void
  onOpenMemoryFile?: () => void
  onReconnectMemoryFile?: () => void
  onUnlinkMemoryFile?: () => void
  onMergeUpstreamCatalog?: () => void
  onOpenWelcomeWizard?: () => void
}

export function ProfileDrawer({
  open,
  onOpenChange,
  profiles,
  activeProfileId,
  progression,
  onOpenRankDrawer,
  preferredLanguage = DEFAULT_EDITION_LANGUAGE,
  cloudSyncKey = "",
  cloudSyncStatus = "idle",
  cloudSyncVersion = 0,
  cloudSyncLastAt = null,
  cloudSyncError = null,
  onSyncCloudNow,
  onLinkCloudKey,
  linkedFileName = null,
  linkedFileNeedsReconnect = false,
  supportsDiskMemory = false,
  onSwitchProfile,
  onCreateProfile,
  onUpdateProfilePatch,
  onChangePreferredLanguage,
  onDeleteProfile,
  onExportProfile,
  onImportProfile,
  onLinkNewMemoryFile,
  onOpenMemoryFile,
  onReconnectMemoryFile,
  onUnlinkMemoryFile,
  onMergeUpstreamCatalog,
  onOpenWelcomeWizard,
}: ProfileDrawerProps) {
  const [name, setName] = React.useState("")
  const [mode, setMode] = React.useState<"starter" | "blank">("starter")
  const [newPatchId, setNewPatchId] = React.useState<string>("patch-2")
  const [copiedCloud, setCopiedCloud] = React.useState<"key" | "link" | null>(null)
  const [cloudKeyInput, setCloudKeyInput] = React.useState("")
  const [linkingCloud, setLinkingCloud] = React.useState(false)
  const [cloudInputErr, setCloudInputErr] = React.useState<string | null>(null)
  const fileRef = React.useRef<HTMLInputElement>(null)
  const activeProfile = profiles.find((p) => p.id === activeProfileId) ?? profiles[0]

  const copyCloudValue = (text: string, which: "key" | "link") => {
    if (!text) return
    void navigator.clipboard?.writeText(text).then(() => {
      setCopiedCloud(which)
      window.setTimeout(() => setCopiedCloud((cur) => (cur === which ? null : cur)), 1800)
    })
  }

  const handleLinkCloudSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!onLinkCloudKey) return
    if (!isValidSyncKey(cloudKeyInput)) {
      setCloudInputErr("Paste a valid Sync Key or Magic Sync Link.")
      return
    }
    setLinkingCloud(true)
    setCloudInputErr(null)
    const ok = await onLinkCloudKey(cloudKeyInput)
    setLinkingCloud(false)
    if (ok) {
      setCloudKeyInput("")
    } else {
      setCloudInputErr("Could not unlock vault with that key.")
    }
  }

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault()
    if (!name.trim()) return
    onCreateProfile(name.trim(), mode, newPatchId)
    setName("")
  }

  return (
    <Drawer open={open} onOpenChange={onOpenChange} side="right">
      <DrawerBackdrop className="bg-black/30" />
      <DrawerContent className="flex h-full w-full max-w-md flex-col gap-4 border-l border-neutral-200 bg-white p-6 dark:border-neutral-800 dark:bg-neutral-950">
        <div className="flex items-start justify-between gap-4">
          <div>
            <DrawerTitle className="text-lg font-semibold">
              Profiles (Soft Login)
            </DrawerTitle>
            <DrawerDescription className="text-xs text-neutral-500">
              Switch or create a local profile with its own authors, reading
              list, star ratings, Orbital Rank &amp; Telemetry, and Taste Radar.
              Saved together in Cloud Sync.
            </DrawerDescription>
          </div>
          <DrawerClose data-variant="ghost" className="h-8 px-2 text-xs">
            Done
          </DrawerClose>
        </div>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto pr-1">
          <div className="space-y-2">
            <div className="font-mono text-[10px] uppercase text-neutral-500">
              Active &amp; Saved Profiles
            </div>
            <div className="space-y-1.5">
              {profiles.map((p) => {
                const isActive = p.id === activeProfileId
                const savedProg = !isActive && open ? loadProgressionRecord(p.id) : null
                const profileRank = isActive && progression
                  ? progression.rank
                  : savedProg
                    ? getOrbitalRankByIndex(savedProg.rank_index)
                    : null
                const profilePoints = isActive && progression ? progression.points : savedProg?.points ?? null
                return (
                  <div
                    key={p.id}
                    className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2.5 ${
                      isActive
                        ? "border-neutral-400 bg-neutral-100/80 dark:border-neutral-600 dark:bg-neutral-900"
                        : "border-neutral-200 dark:border-neutral-800"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => onSwitchProfile(p.id)}
                      className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                    >
                      <span className="neuro-socket inline-flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-lg p-0.5">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={patchSrcById(p.patchId)}
                          alt=""
                          aria-hidden="true"
                          className="size-full object-contain"
                        />
                      </span>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 text-sm font-medium">
                          <span className="truncate">{p.name}</span>
                          {p.id === "default" && (
                            <span className="rounded bg-neutral-200 px-1.5 py-0.5 font-mono text-[9px] uppercase text-neutral-600 dark:bg-neutral-800 dark:text-neutral-400">
                              Default
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5 font-mono text-[10px] text-neutral-500">
                          {profileRank && profilePoints !== null ? (
                            <>
                              <span
                                className="inline-block size-1.5 rounded-full"
                                style={{ backgroundColor: profileRank.accentHex }}
                              />
                              <span className="truncate text-neutral-600 dark:text-neutral-300">
                                {profileRank.shortTitle} · {profilePoints.toLocaleString()} TP
                              </span>
                            </>
                          ) : (
                            <span>{isActive ? "Active session" : "Click to switch"}</span>
                          )}
                        </div>
                      </div>
                    </button>

                    {isActive ? (
                      <UserCheckIcon className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                    ) : p.id !== "default" ? (
                      <Button
                        data-variant="ghost"
                        className="h-7 px-1.5 text-neutral-400 hover:text-rose-500"
                        aria-label={`Delete ${p.name}`}
                        onClick={() => onDeleteProfile(p.id)}
                      >
                        <Trash2Icon className="size-3.5" />
                      </Button>
                    ) : null}
                  </div>
                )
              })}
            </div>
          </div>

          {progression && (
            <div
              className="space-y-2.5 rounded-lg border p-3"
              style={{
                borderColor: `${progression.rank.accentHex}44`,
                background: `linear-gradient(135deg, ${progression.rank.accentHex}14, transparent 70%)`,
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 font-mono text-[10px] uppercase text-neutral-500 dark:text-neutral-400">
                  <OrbitIcon className="size-3.5" style={{ color: progression.rank.accentHex }} />
                  <span>Profile Standing ({activeProfile?.name ?? "Active"})</span>
                </div>
                <span
                  className="font-mono text-[10.5px] font-semibold"
                  style={{ color: progression.rank.accentHex }}
                >
                  {progression.points.toLocaleString()} TP
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="truncate text-sm font-semibold">
                    Rank {progression.rank.index + 1} · {progression.rank.title}
                  </div>
                  <div className="text-[11px] text-neutral-500">
                    {progression.pointsToNextRank.toLocaleString()} TP to {progression.nextRank.title}
                  </div>
                </div>
                {onOpenRankDrawer && (
                  <Button
                    type="button"
                    data-variant="outline"
                    className="h-7 shrink-0 gap-1 px-2 text-[11px]"
                    onClick={() => {
                      onOpenChange(false)
                      onOpenRankDrawer()
                    }}
                  >
                    <TrophyIcon className="size-3" />
                    <span>Rank Ledger</span>
                  </Button>
                )}
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-neutral-200 dark:bg-neutral-800">
                <div
                  className="h-full rounded-full transition-all duration-500"
                  style={{
                    width: `${progression.progressPct}%`,
                    backgroundColor: progression.rank.accentHex,
                  }}
                />
              </div>
            </div>
          )}

          {activeProfile && onUpdateProfilePatch && (
            <div className="space-y-2 rounded-lg border border-neutral-200 bg-neutral-50/70 p-3 dark:border-neutral-800 dark:bg-neutral-900/40">
              <div className="font-mono text-[10px] uppercase text-neutral-500">
                Mission Insignia ({activeProfile.name})
              </div>
              <div className="grid grid-cols-6 gap-1.5">
                {REBEL_PATCHES.map((patch) => {
                  const selected = (activeProfile.patchId ?? "patch-1") === patch.id
                  return (
                    <button
                      key={patch.id}
                      type="button"
                      title={patch.label}
                      aria-label={`Select ${patch.label} insignia`}
                      aria-pressed={selected}
                      onClick={() => onUpdateProfilePatch(activeProfile.id, patch.id)}
                      className={`neuro-socket flex aspect-square items-center justify-center overflow-hidden rounded-lg p-1 transition-all ${
                        selected
                          ? "ring-2 ring-cyan-400 ring-offset-1 ring-offset-background"
                          : "opacity-75 hover:opacity-100"
                      }`}
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={patch.src}
                        alt={patch.label}
                        className="size-full object-contain"
                      />
                    </button>
                  )
                })}
              </div>
            </div>
          )}

          {onChangePreferredLanguage && (
            <div className="space-y-2 rounded-lg border border-neutral-200 bg-neutral-50/70 p-3 dark:border-neutral-800 dark:bg-neutral-900/40">
              <label
                htmlFor="perihelion-settings-language"
                className="flex items-center gap-1.5 font-mono text-[10px] uppercase text-neutral-500"
              >
                <GlobeIcon className="size-3" />
                <span>Reading &amp; Edition Language</span>
              </label>
              <select
                id="perihelion-settings-language"
                aria-describedby="perihelion-settings-language-help"
                value={preferredLanguage}
                onChange={(e) => onChangePreferredLanguage(e.target.value as EditionLanguage)}
                className="h-9 w-full cursor-pointer rounded-md border border-neutral-200 bg-white px-2.5 text-xs outline-none focus:border-neutral-500 dark:border-neutral-800 dark:bg-neutral-950"
              >
                <option value="eng">English (Default)</option>
                <optgroup label="Nordic Languages">
                  {EDITION_LANGUAGES.filter((l) => l.group === "nordic").map((l) => (
                    <option key={l.code} value={l.code}>
                      {l.label}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="More Languages">
                  {EDITION_LANGUAGES.filter((l) => l.group === "more").map((l) => (
                    <option key={l.code} value={l.code}>
                      {l.label}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="Multi-language">
                  {EDITION_LANGUAGES.filter((l) => l.group === "all").map((l) => (
                    <option key={l.code} value={l.code}>
                      {l.label}
                    </option>
                  ))}
                </optgroup>
              </select>
              <p id="perihelion-settings-language-help" className="text-[11px] leading-snug text-neutral-500">
                Filters live Open Library &amp; Apple Books lookups and cleans up untouched foreign-edition duplicates.
              </p>
            </div>
          )}

          <form
            onSubmit={handleCreate}
            className="space-y-3 rounded-lg border border-neutral-200 bg-neutral-50/70 p-3.5 dark:border-neutral-800 dark:bg-neutral-900/40"
          >
            <div className="font-mono text-[10px] uppercase text-neutral-500">
              Create New Profile
            </div>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Display name (e.g. Alex, Guest)"
              className="h-9 w-full rounded-md border border-neutral-200 bg-white px-3 text-sm outline-none focus:border-neutral-500 dark:border-neutral-800 dark:bg-neutral-950"
            />
            <div className="space-y-1.5">
              <span className="font-mono text-[10px] uppercase text-neutral-500">
                Choose Rebel Patch
              </span>
              <div className="grid grid-cols-6 gap-1.5">
                {REBEL_PATCHES.map((patch) => {
                  const selected = newPatchId === patch.id
                  return (
                    <button
                      key={patch.id}
                      type="button"
                      title={patch.label}
                      aria-label={patch.label}
                      aria-pressed={selected}
                      onClick={() => setNewPatchId(patch.id)}
                      className={`neuro-socket flex aspect-square items-center justify-center overflow-hidden rounded-lg p-1 transition-all ${
                        selected
                          ? "ring-2 ring-amber-400 ring-offset-1 ring-offset-background"
                          : "opacity-70 hover:opacity-100"
                      }`}
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={patch.src}
                        alt={patch.label}
                        className="size-full object-contain"
                      />
                    </button>
                  )
                })}
              </div>
            </div>
            <SegmentedControl
              aria-label="Starting library"
              value={mode}
              onValueChange={(v) => {
                if (v) setMode(v as "starter" | "blank")
              }}
            >
              <SegmentedControlIndicator />
              <SegmentedControlItem value="starter">
                Sci-Fi Starter List
              </SegmentedControlItem>
              <SegmentedControlItem value="blank">
                Blank Library
              </SegmentedControlItem>
            </SegmentedControl>
            <Button
              type="submit"
              data-variant="solid"
              className="h-8 w-full justify-center text-xs"
            >
              <PlusIcon className="size-3.5" />
              Create &amp; Switch
            </Button>
          </form>

          {cloudSyncKey && (
            <div className="space-y-3 border-t border-neutral-200 pt-4 dark:border-neutral-800">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 font-mono text-[10px] uppercase text-neutral-500">
                  <LockIcon className="size-3 text-emerald-500" />
                  <span>Encrypted Cloud Sync</span>
                </div>
                <span className="inline-flex items-center gap-1 rounded bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[9.5px] text-emerald-600 dark:text-emerald-300">
                  {cloudSyncStatus === "syncing" ? (
                    <Loader2Icon className="size-2.5 animate-spin" />
                  ) : cloudSyncStatus === "offline" || cloudSyncStatus === "error" ? (
                    <CloudOffIcon className="size-2.5 text-amber-500" />
                  ) : (
                    <CloudIcon className="size-2.5" />
                  )}
                  {cloudSyncStatus === "syncing"
                    ? "Syncing…"
                    : cloudSyncStatus === "offline"
                      ? "Offline"
                      : cloudSyncVersion > 0
                        ? `Synced v${cloudSyncVersion}`
                        : "Ready"}
                </span>
              </div>

              <div className="space-y-2.5 rounded-lg border border-emerald-500/25 bg-emerald-950/10 p-3 dark:bg-emerald-950/20">
                <p className="text-[11px] leading-relaxed text-neutral-500 dark:text-neutral-400">
                  Your profile—including authors, ratings, reviews, and Orbital Rank &amp; Telemetry—auto-saves
                  end-to-end encrypted to Cloudflare Workers—no account or file needed. Copy your Sync Key or Magic
                  Link to sync another device
                  {cloudSyncLastAt
                    ? ` (last synced ${new Date(cloudSyncLastAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })})`
                    : ""}
                  .
                </p>
                {cloudSyncError && (
                  <p className="text-[10.5px] text-amber-600 dark:text-amber-300">{cloudSyncError}</p>
                )}

                <div className="flex items-center justify-between gap-1.5 rounded border border-neutral-200 bg-white px-2.5 py-1.5 dark:border-neutral-800 dark:bg-neutral-950">
                  <code className="truncate font-mono text-[10.5px] tracking-wider select-all">
                    {cloudSyncKey}
                  </code>
                  <Button
                    type="button"
                    data-variant="ghost"
                    className="h-6 shrink-0 gap-1 px-1.5 text-[10px]"
                    onClick={() => copyCloudValue(cloudSyncKey, "key")}
                  >
                    {copiedCloud === "key" ? <CheckIcon className="size-3 text-emerald-500" /> : <CopyIcon className="size-3" />}
                    {copiedCloud === "key" ? "Copied" : "Copy"}
                  </Button>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  <Button
                    type="button"
                    data-variant="outline"
                    className="h-7 flex-1 justify-center gap-1.5 text-xs"
                    onClick={() => copyCloudValue(buildMagicSyncLink(cloudSyncKey), "link")}
                  >
                    {copiedCloud === "link" ? <CheckIcon className="size-3 text-emerald-500" /> : <Link2Icon className="size-3" />}
                    {copiedCloud === "link" ? "Link Copied" : "Copy Magic Sync Link"}
                  </Button>
                  {onSyncCloudNow && (
                    <Button
                      type="button"
                      data-variant="outline"
                      disabled={cloudSyncStatus === "syncing"}
                      className="h-7 gap-1 px-2.5 text-xs"
                      onClick={onSyncCloudNow}
                    >
                      <RefreshCwIcon className={`size-3 ${cloudSyncStatus === "syncing" ? "animate-spin" : ""}`} />
                      Sync Now
                    </Button>
                  )}
                </div>

                {onLinkCloudKey && (
                  <form onSubmit={handleLinkCloudSubmit} className="space-y-1.5 border-t border-neutral-200/70 pt-2.5 dark:border-neutral-800">
                    <div className="flex items-center gap-1 font-mono text-[9.5px] uppercase text-neutral-500">
                      <KeyRoundIcon className="size-3" />
                      <span>Restore From Another Device</span>
                    </div>
                    <div className="flex gap-1.5">
                      <input
                        type="text"
                        value={cloudKeyInput}
                        onChange={(e) => {
                          setCloudKeyInput(e.target.value)
                          setCloudInputErr(null)
                        }}
                        placeholder="Paste Sync Key or Magic Link"
                        className="h-8 min-w-0 flex-1 rounded-md border border-neutral-200 bg-white px-2.5 font-mono text-[11px] outline-none focus:border-neutral-500 dark:border-neutral-800 dark:bg-neutral-950"
                      />
                      <Button
                        type="submit"
                        data-variant="solid"
                        disabled={linkingCloud || !cloudKeyInput.trim()}
                        className="h-8 shrink-0 px-3 text-xs"
                      >
                        {linkingCloud ? "Loading…" : "Restore"}
                      </Button>
                    </div>
                    {cloudInputErr && <p className="text-[10.5px] text-rose-500">{cloudInputErr}</p>}
                  </form>
                )}
              </div>
            </div>
          )}

          <div className="space-y-3 border-t border-neutral-200 pt-4 dark:border-neutral-800">
            <div className="flex items-center justify-between gap-2">
              <div className="font-mono text-[10px] uppercase text-neutral-500">
                Offline File Backup &amp; Safe Updates
              </div>
              {linkedFileName && (
                <span className="inline-flex items-center gap-1 rounded bg-neutral-100 px-1.5 py-0.5 font-mono text-[9.5px] text-neutral-700 dark:bg-neutral-900 dark:text-neutral-300">
                  <HardDriveIcon className="size-3" />
                  {linkedFileName}
                </span>
              )}
            </div>

            {supportsDiskMemory && (
              <div className="space-y-2 rounded-lg border border-neutral-200 bg-neutral-50/70 p-3 dark:border-neutral-800 dark:bg-neutral-900/40">
                <p className="text-[11px] leading-relaxed text-neutral-500">
                  Link a <code className="font-mono">.json</code> file on your computer (or iCloud/Dropbox) to
                  auto-save your ratings, authors, and notes across browser clears and app updates.
                </p>
                {linkedFileName ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {linkedFileNeedsReconnect && onReconnectMemoryFile ? (
                      <Button
                        data-variant="solid"
                        className="h-7 gap-1.5 px-2.5 text-xs"
                        onClick={onReconnectMemoryFile}
                      >
                        <HardDriveIcon className="size-3" />
                        Resume Auto-Save
                      </Button>
                    ) : (
                      <span className="font-mono text-[10px] text-emerald-600 dark:text-emerald-400">
                        ● Auto-saving live
                      </span>
                    )}
                    {onOpenMemoryFile && (
                      <Button
                        data-variant="outline"
                        className="h-7 gap-1 px-2 text-xs"
                        onClick={onOpenMemoryFile}
                      >
                        <FolderOpenIcon className="size-3" />
                        Switch
                      </Button>
                    )}
                    {onUnlinkMemoryFile && (
                      <Button
                        data-variant="ghost"
                        className="h-7 gap-1 px-2 text-xs text-rose-500"
                        onClick={onUnlinkMemoryFile}
                      >
                        <Link2OffIcon className="size-3" />
                        Unlink
                      </Button>
                    )}
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {onLinkNewMemoryFile && (
                      <Button
                        data-variant="solid"
                        className="h-7 flex-1 justify-center gap-1.5 text-xs"
                        onClick={onLinkNewMemoryFile}
                      >
                        <HardDriveIcon className="size-3" />
                        Link Memory File
                      </Button>
                    )}
                    {onOpenMemoryFile && (
                      <Button
                        data-variant="outline"
                        className="h-7 flex-1 justify-center gap-1.5 text-xs"
                        onClick={onOpenMemoryFile}
                      >
                        <FolderOpenIcon className="size-3" />
                        Open File
                      </Button>
                    )}
                  </div>
                )}
              </div>
            )}

            {onOpenWelcomeWizard && (
              <Button
                data-variant="outline"
                className="h-8 w-full justify-center gap-1.5 text-xs"
                onClick={() => {
                  onOpenChange(false)
                  onOpenWelcomeWizard()
                }}
              >
                <SparklesIcon className="size-3.5" />
                Run Welcome Setup Wizard (Profile, Quiz &amp; Authors)
              </Button>
            )}

            {onMergeUpstreamCatalog && (
              <Button
                data-variant="outline"
                className="h-8 w-full justify-center gap-1.5 text-xs"
                onClick={onMergeUpstreamCatalog}
              >
                <RefreshCwIcon className="size-3.5" />
                Merge Upstream Catalog Updates (Keeps Memory)
              </Button>
            )}

            <div className="flex gap-2">
              <Button
                data-variant="outline"
                className="h-8 flex-1 justify-center gap-1.5 text-xs"
                onClick={onExportProfile}
              >
                <DownloadIcon className="size-3.5" />
                Export JSON
              </Button>
              <Button
                data-variant="outline"
                className="h-8 flex-1 justify-center gap-1.5 text-xs"
                onClick={() => fileRef.current?.click()}
              >
                <UploadIcon className="size-3.5" />
                Import JSON
              </Button>
              <input
                ref={fileRef}
                type="file"
                accept="application/json"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  if (!file) return
                  file.text().then((text) => onImportProfile(text))
                  e.target.value = ""
                }}
              />
            </div>
          </div>
        </div>
      </DrawerContent>
    </Drawer>
  )
}
