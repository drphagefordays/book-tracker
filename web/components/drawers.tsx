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
import { CopyIcon, ExternalLinkIcon, PlusIcon, StarIcon } from "lucide-react"
import { Rating, RatingItem } from "@ui-sdk/react/rating"
import type { Author, AuthorTier, ReadingStatus, TasteData } from "@/lib/types"
import { getSubgenreStyle } from "@/lib/subgenres"
import { TasteRadar } from "./taste-radar"

const GITHUB_PAGES_BASE = "https://drphagefordays.github.io/book-tracker/"

interface AuthorsDrawerProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  authors: Author[]
  onAddAuthor: (name: string, tier: AuthorTier) => void
  onMoveAuthor: (authorId: string, tier: AuthorTier) => void
}

export function AuthorsDrawer({
  open,
  onOpenChange,
  authors,
  onAddAuthor,
  onMoveAuthor,
}: AuthorsDrawerProps) {
  const [tierFilter, setTierFilter] = React.useState<string>("all")
  const [newName, setNewName] = React.useState("")
  const [newTier, setNewTier] = React.useState<AuthorTier>("watchlist")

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
              Promote, watch, or mute authors. Tier changes nudge Taste Engine
              weights automatically.
            </DrawerDescription>
          </div>
          <DrawerClose data-variant="ghost" className="h-8 px-2 text-xs">
            Done
          </DrawerClose>
        </div>

        <form onSubmit={handleSubmit} className="flex gap-2">
          <input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="Add author (e.g. Iain M. Banks)"
            className="h-9 flex-1 rounded-md border border-neutral-200 bg-transparent px-3 text-sm outline-none focus:border-neutral-500 dark:border-neutral-800"
          />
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
}

export function TasteDrawer({
  open,
  onOpenChange,
  taste,
  onChangeThreshold,
  onChangeWeight,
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
            <TasteRadar taste={taste} />
          </div>

          <div className="rounded-lg border border-neutral-200 bg-neutral-50/70 p-3.5 dark:border-neutral-800 dark:bg-neutral-900/40">
            <div className="mb-2 flex items-center justify-between text-xs">
              <span className="font-medium">Watchlist Email Threshold</span>
              <span className="font-mono font-semibold">
                {taste.email_threshold} / 100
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

  React.useEffect(() => {
    if (open) {
      setRepo(initialRepo)
      setBranch(initialBranch)
      setToken(initialToken)
    }
  }, [open, initialRepo, initialBranch, initialToken])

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
              <code>drphagefordays/book-tracker</code> so Tuesday&apos;s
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
  const [rating, setRating] = React.useState<number>(4.5)
  const [selectedTags, setSelectedTags] = React.useState<string[]>([
    "hard-sf",
    "space-opera",
  ])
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
    setRating(4.5)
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
