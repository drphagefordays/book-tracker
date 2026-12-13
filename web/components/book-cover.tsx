"use client"

import * as React from "react"
import { getPrimarySubgenre } from "@/lib/subgenres"
import { spritePath } from "@/lib/assets"
import { SpriteAnimation } from "./sprite-animation"
import { usePrefersReducedMotion } from "@/lib/use-reduced-motion"
import { COVER_CACHE_KEY, lookupCoverCandidates, looksLikeCover } from "@/lib/covers"
import type { BookHonor } from "@/lib/types"
import { HonorSeal } from "./honor-badge"

// v3: entries hold a candidate list and a timestamp. An empty result is
// retried after MISS_TTL_MS, so a cover that appears after the first lookup
// (common for new releases) is picked up instead of being "TBA" forever.
// v4: lookups are ISBN-first (lib/covers.ts) and stricter about author and
// title matches, so v3 entries (text-search only) are dropped.
const MISS_TTL_MS = 2 * 24 * 60 * 60 * 1000
const HIT_TTL_MS = 30 * 24 * 60 * 60 * 1000

interface CacheEntry {
  urls: string[]
  at: number
}

function readCache(): Record<string, CacheEntry> {
  try {
    return JSON.parse(localStorage.getItem(COVER_CACHE_KEY) || "{}")
  } catch {
    return {}
  }
}

function writeCache(key: string, urls: string[]) {
  try {
    const cur = readCache()
    cur[key] = { urls, at: Date.now() }
    localStorage.setItem(COVER_CACHE_KEY, JSON.stringify(cur))
  } catch {
    // Ignore storage errors
  }
}

function freshEntry(key: string): CacheEntry | null {
  const entry = readCache()[key]
  if (!entry || !Array.isArray(entry.urls)) return null
  const ttl = entry.urls.length ? HIT_TTL_MS : MISS_TTL_MS
  return Date.now() - entry.at < ttl ? entry : null
}

interface BookCoverProps {
  bookId: string
  title: string
  author: string
  coverUrl?: string
  /** ISBN of the tracked edition (13 or 10 digits); tried first for an exact cover. */
  isbn13?: string
  /** Every ISBN the book carries (bookIsbns); each valid one is tried. */
  isbns?: string[]
  imprint?: string
  releaseDate?: string
  tags?: string[]
  honors?: BookHonor[]
  size?: "sm" | "md"
}

export function BookCover({
  bookId,
  title,
  author,
  coverUrl: explicitCoverUrl,
  isbn13,
  isbns,
  imprint,
  releaseDate,
  tags,
  honors,
  size = "md",
}: BookCoverProps) {
  // Candidates are tried in order: the stored cover first, then verified
  // lookups. A URL that errors or loads as a placeholder moves to the next.
  const [looked, setLooked] = React.useState<string[] | null>(null)
  const [index, setIndex] = React.useState(0)
  const { style } = getPrimarySubgenre(tags)
  const Icon = style.icon

  // A different book (or explicit cover) resets the image state during render,
  // rather than in an effect, so the old cover never flashes.
  const sourceKey = `${bookId}|${explicitCoverUrl ?? ""}`
  const [prevSourceKey, setPrevSourceKey] = React.useState(sourceKey)
  if (sourceKey !== prevSourceKey) {
    setPrevSourceKey(sourceKey)
    setLooked(null)
    setIndex(0)
  }

  const candidates = React.useMemo(() => {
    const list = explicitCoverUrl ? [explicitCoverUrl] : []
    for (const u of looked ?? []) if (!list.includes(u)) list.push(u)
    return list
  }, [explicitCoverUrl, looked])

  // Look up only when nothing is left to try: no stored cover, or the
  // stored cover (and anything after it) failed.
  const needLookup = looked === null && index >= candidates.length

  React.useEffect(() => {
    if (!needLookup) return
    const cached = freshEntry(bookId)
    if (cached) {
      // localStorage is only readable after hydration, so this sync is intended.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setLooked(cached.urls)
      return
    }
    const controller = new AbortController()
    lookupCoverCandidates({ title, author, releaseDate, isbn13, isbns }, controller.signal).then((found) => {
      if (!controller.signal.aborted) {
        writeCache(bookId, found)
        setLooked(found)
      }
    })
    return () => controller.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- joined key: the array is new each render
  }, [needLookup, bookId, title, author, releaseDate, isbn13, isbns?.join(",")])

  const resolvedUrl = candidates[index] ?? null
  const next = () => setIndex((i) => i + 1)

  const face =
    resolvedUrl ? (
      <div key={resolvedUrl} className="book3d-face docking overflow-hidden bg-neutral-100 dark:bg-neutral-900">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          key={resolvedUrl}
          src={resolvedUrl}
          alt={`${title} cover`}
          onError={next}
          ref={(img) => {
            // Already decoded before hydration: dock at once.
            if (img?.complete && img.naturalWidth > 0 && looksLikeCover(img)) {
              img.parentElement?.setAttribute("data-docked", "")
            }
          }}
          onLoad={(e) => {
            if (!looksLikeCover(e.currentTarget)) next()
            else e.currentTarget.parentElement?.setAttribute("data-docked", "")
          }}
          className="h-full w-full object-cover"
          draggable={false}
        />
      </div>
    ) : (
      <div
        className="book3d-face neuro-socket relative flex flex-col justify-between overflow-hidden border"
        style={{
          borderColor: style.border,
        }}
      >
        <SpriteAnimation
          src={spritePath("cover-tba-3d-codex.webp")}
          alt={`${title} cover TBA holographic scanner`}
          frames={8}
          durationMs={1400}
          mode="loop"
          className="pointer-events-none absolute inset-0 h-full w-full"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-8 bg-gradient-to-b from-black/80 via-black/40 to-transparent"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-3/5 bg-gradient-to-t from-black/95 via-black/70 to-transparent"
        />
        <div className="relative z-10 flex items-center justify-between gap-1 p-2">
          <span
            className="rounded border border-white/15 bg-black/75 px-1.5 py-0.5 font-mono text-[8px] font-semibold uppercase tracking-wider backdrop-blur-[2px]"
            style={{ color: style.hex }}
          >
            Cover TBA
          </span>
          <Icon
            className={size === "sm" ? "size-3 opacity-85" : "size-3.5 opacity-90"}
            style={{ color: style.hex }}
          />
        </div>
        <div className="relative z-10 mt-auto p-2 pt-0">
          <div
            className={`font-semibold leading-tight tracking-tight text-neutral-50 drop-shadow-[0_1px_3px_rgba(0,0,0,0.95)] ${
              size === "sm" ? "line-clamp-2 text-[9.5px]" : "line-clamp-3 text-xs"
            }`}
          >
            {title}
          </div>
          {size === "md" && (
            <div className="mt-1 font-mono text-[9px] uppercase tracking-wider text-cyan-300/80">
              Art scan pending
            </div>
          )}
          <div className="mt-1 flex items-center justify-between gap-1 font-mono text-[8px] uppercase text-neutral-300/80">
            <span className="truncate">{imprint || "Forthcoming"}</span>
            <span>{(releaseDate || "TBA").slice(0, 4)}</span>
          </div>
        </div>
      </div>
    )

  return (
    <Book3D size={size} spineColor={style.hex} seal={<HonorSeal honors={honors} size={size} />}>
      {face}
    </Book3D>
  )
}

/*
 * A book as a small 3D object: front cover, spine (in the subgenre colour),
 * page block and back, with a glare that follows the pointer. It rests
 * turned so the spine shows, and tilts toward the pointer; on leave it
 * springs back (overshooting ease). Reduced motion keeps the rest pose.
 */
function Book3D({
  size,
  spineColor,
  seal,
  children,
}: {
  size: "sm" | "md"
  spineColor: string
  seal?: React.ReactNode
  children: React.ReactNode
}) {
  const reducedMotion = usePrefersReducedMotion()
  const bodyRef = React.useRef<HTMLDivElement>(null)

  const track = (event: React.PointerEvent<HTMLDivElement>) => {
    const body = bodyRef.current
    if (reducedMotion || !body || event.pointerType === "touch") return
    const r = event.currentTarget.getBoundingClientRect()
    const x = (event.clientX - r.left) / r.width - 0.5 // -0.5 … 0.5
    const y = (event.clientY - r.top) / r.height - 0.5
    body.dataset.tracking = ""
    body.style.setProperty("--book-ry", `${(8 + x * 44).toFixed(1)}deg`)
    body.style.setProperty("--book-rx", `${(-y * 22).toFixed(1)}deg`)
    body.style.setProperty("--glare-x", `${((x + 0.5) * 100).toFixed(0)}%`)
    body.style.setProperty("--glare-y", `${((y + 0.5) * 100).toFixed(0)}%`)
  }
  const release = () => {
    const body = bodyRef.current
    if (!body) return
    delete body.dataset.tracking
    body.style.removeProperty("--book-ry")
    body.style.removeProperty("--book-rx")
    body.style.removeProperty("--glare-x")
    body.style.removeProperty("--glare-y")
  }

  return (
    <div
      className="book3d shrink-0"
      data-size={size}
      onPointerMove={track}
      onPointerLeave={release}
    >
      <div
        ref={bodyRef}
        className="book3d-body"
        style={{ "--spine": spineColor } as React.CSSProperties}
      >
        <div className="book3d-back" aria-hidden="true" />
        <div className="book3d-pages" aria-hidden="true" />
        <div className="book3d-spine" aria-hidden="true" />
        <div className="book3d-front">
          {children}
          <div className="book3d-glare" aria-hidden="true" />
          {seal}
        </div>
      </div>
      <div className="book3d-shadow" aria-hidden="true" />
    </div>
  )
}
