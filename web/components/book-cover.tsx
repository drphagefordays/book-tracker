"use client"

import * as React from "react"
import { getPrimarySubgenre } from "@/lib/subgenres"
import { usePrefersReducedMotion } from "@/lib/use-reduced-motion"

const COVER_CACHE_KEY = "perihelion_cover_cache_v2"

function readCache(): Record<string, string | null> {
  try {
    return JSON.parse(localStorage.getItem(COVER_CACHE_KEY) || "{}")
  } catch {
    return {}
  }
}

function writeCache(key: string, url: string | null) {
  try {
    const cur = readCache()
    cur[key] = url
    localStorage.setItem(COVER_CACHE_KEY, JSON.stringify(cur))
  } catch {
    // Ignore storage errors
  }
}

async function lookupCoverUrl(
  title: string,
  author: string,
  signal: AbortSignal
): Promise<string | null> {
  const shortTitle = title.split(":")[0].trim()
  try {
    const olUrl = `https://openlibrary.org/search.json?title=${encodeURIComponent(
      shortTitle
    )}&author=${encodeURIComponent(author)}&limit=3&fields=cover_i,title`
    const res = await fetch(olUrl, { signal })
    if (res.ok) {
      const data = await res.json()
      const hit = (data.docs ?? []).find(
        (d: { cover_i?: number }) => typeof d.cover_i === "number"
      )
      if (hit?.cover_i) {
        return `https://covers.openlibrary.org/b/id/${hit.cover_i}-L.jpg`
      }
    }
  } catch {
    // Fall through
  }

  try {
    const gbUrl = `https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(
      `intitle:${shortTitle} inauthor:${author}`
    )}&maxResults=1`
    const res = await fetch(gbUrl, { signal })
    if (res.ok) {
      const data = await res.json()
      const thumb: string | undefined =
        data.items?.[0]?.volumeInfo?.imageLinks?.thumbnail ||
        data.items?.[0]?.volumeInfo?.imageLinks?.smallThumbnail
      if (thumb) {
        return thumb.replace(/^http:/, "https:").replace("zoom=1", "zoom=2")
      }
    }
  } catch {
    // Use proof jacket
  }

  return null
}

interface BookCoverProps {
  bookId: string
  title: string
  author: string
  coverUrl?: string
  imprint?: string
  releaseDate?: string
  tags?: string[]
  size?: "sm" | "md"
}

export function BookCover({
  bookId,
  title,
  author,
  coverUrl: explicitCoverUrl,
  imprint,
  releaseDate,
  tags,
  size = "md",
}: BookCoverProps) {
  const [resolvedUrl, setResolvedUrl] = React.useState<string | null>(
    explicitCoverUrl ?? null
  )
  const [imgFailed, setImgFailed] = React.useState(false)
  const { style } = getPrimarySubgenre(tags)
  const Icon = style.icon

  // A different book (or explicit cover) resets the image state during render,
  // rather than in an effect, so the old cover never flashes.
  const sourceKey = `${bookId}|${explicitCoverUrl ?? ""}`
  const [prevSourceKey, setPrevSourceKey] = React.useState(sourceKey)
  if (sourceKey !== prevSourceKey) {
    setPrevSourceKey(sourceKey)
    setImgFailed(false)
    setResolvedUrl(explicitCoverUrl ?? null)
  }

  React.useEffect(() => {
    if (explicitCoverUrl) return
    const cache = readCache()
    if (bookId in cache) {
      // localStorage is only readable after hydration, so this sync is intended.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setResolvedUrl(cache[bookId])
      return
    }
    const controller = new AbortController()
    lookupCoverUrl(title, author, controller.signal).then((found) => {
      if (!controller.signal.aborted) {
        writeCache(bookId, found)
        setResolvedUrl(found)
      }
    })
    return () => controller.abort()
  }, [bookId, title, author, explicitCoverUrl])

  const face =
    resolvedUrl && !imgFailed ? (
      <div className="book3d-face overflow-hidden bg-neutral-100 dark:bg-neutral-900">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={resolvedUrl}
          alt={`${title} cover`}
          onError={() => setImgFailed(true)}
          className="h-full w-full object-cover"
          draggable={false}
        />
      </div>
    ) : (
      <div
        className="book3d-face flex flex-col justify-between overflow-hidden border border-dashed p-2.5"
        style={{
          background: `linear-gradient(155deg, ${style.softBg}, rgba(15,15,18,0.02)), var(--background)`,
          borderColor: style.border,
        }}
      >
        <div className="flex items-center justify-between gap-1">
          <span
            className="rounded px-1 py-0.5 font-mono text-[8px] font-semibold uppercase tracking-wider"
            style={{ backgroundColor: style.softBg, color: style.hex }}
          >
            Cover TBA
          </span>
          <Icon
            className={size === "sm" ? "size-3 opacity-70" : "size-3.5 opacity-75"}
            style={{ color: style.hex }}
          />
        </div>
        <div className="my-auto">
          <div
            className={`font-semibold leading-tight tracking-tight ${
              size === "sm" ? "line-clamp-2 text-[10px]" : "line-clamp-3 text-xs"
            }`}
          >
            {title}
          </div>
          {size === "md" && (
            <div className="mt-1.5 font-mono text-[9.5px] text-neutral-500">
              Cover art not yet released
            </div>
          )}
        </div>
        <div className="flex items-center justify-between font-mono text-[8.5px] uppercase text-neutral-500">
          <span className="truncate">{imprint || "Forthcoming"}</span>
          <span>{(releaseDate || "TBA").slice(0, 4)}</span>
        </div>
      </div>
    )

  return (
    <Book3D size={size} spineColor={style.hex}>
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
  children,
}: {
  size: "sm" | "md"
  spineColor: string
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
        </div>
      </div>
      <div className="book3d-shadow" aria-hidden="true" />
    </div>
  )
}
