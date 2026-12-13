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
  CopyIcon,
  DownloadIcon,
  ExternalLinkIcon,
  FolderOpenIcon,
  GlobeIcon,
  HardDriveIcon,
  Link2OffIcon,
  Loader2Icon,
  PlusIcon,
  RefreshCwIcon,
  SparklesIcon,
  StarIcon,
  Trash2Icon,
  UploadIcon,
  UserCheckIcon,
} from "lucide-react"
import { Rating, RatingItem } from "@ui-sdk/react/rating"
import type { Author, AuthorTier, ReadingStatus, TasteData } from "@/lib/types"
import { getSubgenreStyle } from "@/lib/subgenres"
import { REBEL_PATCHES, patchSrcById } from "@/lib/assets"
import type { ResolvedTheme, ThemeDecisionArgs } from "@/lib/model"
import type { ThemeAxis } from "@/lib/themes"
import { type LiveAuthorHit, mapSubjectsToTags, searchAuthorsLive } from "@/lib/live-catalog"
import { TasteRadar } from "./taste-radar"
import { ThemeCandidates, type ThemeOption } from "./theme-candidates"

const GITHUB_PAGES_BASE = "https://perihelion.davidparker.se/"

interface AuthorsDrawerProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  authors: Author[]
  knownTagKeys?: string[]
  fetchingReleases?: boolean
  onAddAuthor: (name: string, tier: AuthorTier, tags?: string[]) => void
  onMoveAuthor: (authorId: string, tier: AuthorTier) => void
  onRefreshReleases?: () => void
  onOpenOnboarding?: () => void
}

export function AuthorsDrawer({
  open,
  onOpenChange,
  authors,
  knownTagKeys = [],
  fetchingReleases = false,
  onAddAuthor,
  onMoveAuthor,
  onRefreshReleases,
  onOpenOnboarding,
}: AuthorsDrawerProps) {
  const [tierFilter, setTierFilter] = React.useState<string>("all")
  const [newName, setNewName] = React.useState("")
  const [newTier, setNewTier] = React.useState<AuthorTier>("watchlist")
  const [liveHits, setLiveHits] = React.useState<LiveAuthorHit[]>([])
  const [searching, setSearching] = React.useState(false)

  const trimmedNewName = newName.trim()
  React.useEffect(() => {
    if (!open || trimmedNewName.length < 2) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      setSearching(true)
      searchAuthorsLive(trimmedNewName, controller.signal)
        .then((hits) => {
          if (!controller.signal.aborted) {
            setLiveHits(hits)
            setSearching(false)
          }
        })
        .catch(() => {
          if (!controller.signal.aborted) setSearching(false)
        })
    }, 240)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [trimmedNewName, open])

  const shownLiveHits = trimmedNewName.length >= 2 ? liveHits : []
  const showSpinner = trimmedNewName.length >= 2 && searching

  const filtered = React.useMemo(() => {
    const order: Record<string, number> = { core: 0, watchlist: 1, muted: 2 }
    return authors
      .filter((a) => tierFilter === "all" || a.tier === tierFilter)
      .sort(
        (a, b) =>
          (order[a.tier] ?? 9) - (order[b.tier] ?? 9) ||
          a.name.localeCompare(b.name)
      )
  }, [authors, tierFilter])

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!newName.trim()) return
    onAddAuthor(newName.trim(), newTier)
    setNewName("")
    setLiveHits([])
  }

  return (
    <Drawer open={open} onOpenChange={onOpenChange} side="right">
      <DrawerBackdrop className="bg-black/30" />
      <DrawerContent className="flex h-full w-full max-w-md flex-col gap-4 border-l border-neutral-200 bg-white p-6 dark:border-neutral-800 dark:bg-neutral-950">
        <div className="flex items-start justify-between gap-4">
          <div>
            <DrawerTitle className="text-lg font-semibold">
              Author Roster
            </DrawerTitle>
            <DrawerDescription className="text-xs text-neutral-500">
              Search any author worldwide to add them and pull their books live,
              or promote, watch, and mute authors.
            </DrawerDescription>
          </div>
          <DrawerClose data-variant="ghost" className="h-8 px-2 text-xs">
            Done
          </DrawerClose>
        </div>

        <div className="space-y-2">
          <form onSubmit={handleSubmit} className="flex gap-2">
            <div className="relative flex-1">
              <input
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Search any author (e.g. Iain M. Banks)"
                className="h-9 w-full rounded-md border border-neutral-200 bg-transparent pr-8 pl-3 text-sm outline-none focus:border-neutral-500 dark:border-neutral-800"
              />
              {showSpinner && (
                <Loader2Icon className="absolute top-1/2 right-2.5 size-3.5 -translate-y-1/2 animate-spin text-neutral-400" />
              )}
            </div>
            <select
              value={newTier}
              onChange={(e) => setNewTier(e.target.value as AuthorTier)}
              aria-label="Tier"
              className="h-9 rounded-md border border-neutral-200 bg-transparent px-2 text-xs dark:border-neutral-800"
            >
              <option value="core">Core</option>
              <option value="watchlist">Watchlist</option>
            </select>
            <Button type="submit" data-variant="solid" className="h-9 px-3 text-xs">
              <PlusIcon className="size-3.5" />
              Add
            </Button>
          </form>

          {shownLiveHits.length > 0 && (
            <div className="max-h-52 overflow-y-auto rounded-md border border-neutral-200 bg-neutral-50 p-1 shadow-lg dark:border-neutral-800 dark:bg-neutral-900">
              <div className="flex items-center gap-1.5 px-2 py-1 font-mono text-[10px] uppercase text-neutral-500">
                <GlobeIcon className="size-3" />
                <span>Open Library Global Matches (adds &amp; fetches books)</span>
              </div>
              {shownLiveHits.map((hit) => (
                <button
                  key={hit.key}
                  type="button"
                  onClick={() => {
                    const mapped = mapSubjectsToTags(hit.subjects, knownTagKeys)
                    onAddAuthor(hit.name, newTier, mapped)
                    setNewName("")
                    setLiveHits([])
                  }}
                  className="flex w-full cursor-pointer items-center justify-between gap-2 rounded px-2 py-1.5 text-left text-xs transition-colors hover:bg-neutral-200/70 dark:hover:bg-neutral-800"
                >
                  <div className="min-w-0">
                    <div className="truncate font-medium">{hit.name}</div>
                    <div className="truncate text-[11px] text-neutral-500">
                      {hit.topWork ? `Known for: ${hit.topWork}` : "Published author"}
                      {hit.workCount > 0 ? ` · ${hit.workCount} works` : ""}
                    </div>
                  </div>
                  <PlusIcon className="size-3.5 shrink-0 text-neutral-400" />
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-2">
          <SegmentedControl
            aria-label="Filter authors by tier"
            value={tierFilter}
            onValueChange={(v) => setTierFilter(v ?? "all")}
          >
            <SegmentedControlIndicator />
            <SegmentedControlItem value="all">All</SegmentedControlItem>
            <SegmentedControlItem value="core">Core</SegmentedControlItem>
            <SegmentedControlItem value="watchlist">Watchlist</SegmentedControlItem>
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
                title="Pick up to 20 favorite authors with the onboarding picker"
              >
                <SparklesIcon className="size-3" />
                <span>Wizard</span>
              </Button>
            )}
            {onRefreshReleases && (
              <Button
                type="button"
                data-variant="outline"
                disabled={fetchingReleases}
                onClick={onRefreshReleases}
                className="h-8 shrink-0 gap-1.5 px-2.5 text-xs"
              >
                <RefreshCwIcon className={`size-3 ${fetchingReleases ? "animate-spin" : ""}`} />
                <span>{fetchingReleases ? "Fetching…" : "Fetch Live"}</span>
              </Button>
            )}
          </div>
        </div>

        <div className="min-h-0 flex-1 space-y-2 overflow-y-auto pr-1">
          {filtered.map((author) => (
            <div
              key={author.id}
              className="flex flex-col gap-2 rounded-lg border border-neutral-200 p-3 dark:border-neutral-800"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium">{author.name}</span>
                <span className="rounded bg-neutral-100 px-1.5 py-0.5 font-mono text-[10px] uppercase text-neutral-600 dark:bg-neutral-900 dark:text-neutral-400">
                  {author.tier}
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {author.tier !== "core" && (
                  <Button
                    data-variant="outline"
                    className="h-7 px-2 text-xs"
                    onClick={() => onMoveAuthor(author.id, "core")}
                  >
                    Promote to Core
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
              </div>
            </div>
          ))}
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
  onThemeDecision?: (args: ThemeDecisionArgs) => void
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
  onThemeDecision,
}: TasteDrawerProps) {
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

          <div className="space-y-4">
            {Object.entries(taste.tag_weights).map(([key, item]) => {
              const st = getSubgenreStyle(key)
              return (
                <div key={key} className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="inline-flex items-center gap-1.5 font-medium">
                      <span
                        className="size-2 rounded-full"
                        style={{ backgroundColor: st.hex }}
                      />
                      {item.label}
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
  linkedFileName?: string | null
  linkedFileNeedsReconnect?: boolean
  supportsDiskMemory?: boolean
  onSwitchProfile: (profileId: string) => void
  onCreateProfile: (name: string, mode: "starter" | "blank", patchId: string) => void
  onUpdateProfilePatch?: (profileId: string, patchId: string) => void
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
  linkedFileName = null,
  linkedFileNeedsReconnect = false,
  supportsDiskMemory = false,
  onSwitchProfile,
  onCreateProfile,
  onUpdateProfilePatch,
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
  const fileRef = React.useRef<HTMLInputElement>(null)
  const activeProfile = profiles.find((p) => p.id === activeProfileId) ?? profiles[0]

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
              list, star ratings, and Taste Radar. No password required.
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
                        <div className="font-mono text-[10px] text-neutral-500">
                          {isActive ? "Active session" : "Click to switch"}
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

          <div className="space-y-3 border-t border-neutral-200 pt-4 dark:border-neutral-800">
            <div className="flex items-center justify-between gap-2">
              <div className="font-mono text-[10px] uppercase text-neutral-500">
                Local Memory File &amp; Safe Updates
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
