"use client"

import * as React from "react"
import { getPrimarySubgenre } from "@/lib/subgenres"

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

  const dimensions =
    size === "sm" ? "h-24 w-16 rounded-md" : "h-44 w-30 rounded-lg"

  if (resolvedUrl && !imgFailed) {
    return (
      <div
        className={`relative shrink-0 overflow-hidden border border-neutral-200 bg-neutral-100 shadow-sm transition-transform duration-300 hover:scale-[1.02] dark:border-neutral-800 dark:bg-neutral-900 ${dimensions}`}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={resolvedUrl}
          alt={`${title} cover`}
          onError={() => setImgFailed(true)}
          className="h-full w-full object-cover"
        />
      </div>
    )
  }

  return (
    <div
      className={`relative flex shrink-0 flex-col justify-between overflow-hidden border border-dashed p-2.5 transition-transform duration-300 hover:scale-[1.02] ${dimensions}`}
      style={{
        background: `linear-gradient(155deg, ${style.softBg}, rgba(15,15,18,0.02))`,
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
}
