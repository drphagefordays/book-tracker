"use client"

import * as React from "react"
import { getPrimarySubgenre } from "@/lib/subgenres"

const COVER_CACHE_KEY = "perihelion_cover_cache_v1"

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
  // 1. Open Library Search API
  try {
    const olUrl = `https://openlibrary.org/search.json?title=${encodeURIComponent(
      title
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
    // Fall through to Google Books
  }

  // 2. Google Books API fallback
  try {
    const gbUrl = `https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(
      `intitle:${title} inauthor:${author}`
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
    // Use typographic proof fallback
  }

  return null
}

interface BookCoverProps {
  bookId: string
  title: string
  author: string
  imprint?: string
  releaseDate?: string
  tags?: string[]
  size?: "sm" | "md"
}

export function BookCover({
  bookId,
  title,
  author,
  imprint,
  releaseDate,
  tags,
  size = "md",
}: BookCoverProps) {
  const [coverUrl, setCoverUrl] = React.useState<string | null>(null)
  const [imgFailed, setImgFailed] = React.useState(false)
  const { style } = getPrimarySubgenre(tags)

  React.useEffect(() => {
    setImgFailed(false)
    const cache = readCache()
    if (bookId in cache) {
      setCoverUrl(cache[bookId])
      return
    }
    setCoverUrl(null)
    const controller = new AbortController()
    lookupCoverUrl(title, author, controller.signal).then((found) => {
      if (!controller.signal.aborted) {
        writeCache(bookId, found)
        setCoverUrl(found)
      }
    })
    return () => controller.abort()
  }, [bookId, title, author])

  const dimensions =
    size === "sm" ? "h-24 w-16 rounded-md" : "h-44 w-30 rounded-lg"

  if (coverUrl && !imgFailed) {
    return (
      <div
        className={`relative shrink-0 overflow-hidden border border-neutral-200 bg-neutral-100 shadow-sm dark:border-neutral-800 dark:bg-neutral-900 ${dimensions}`}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={coverUrl}
          alt={`${title} cover`}
          onError={() => setImgFailed(true)}
          className="h-full w-full object-cover"
        />
      </div>
    )
  }

  // Refined minimalist publisher proof jacket (no clip-art)
  return (
    <div
      className={`relative flex shrink-0 flex-col justify-between overflow-hidden border p-2.5 shadow-sm ${dimensions}`}
      style={{
        background: `linear-gradient(155deg, ${style.softBg}, rgba(15,15,18,0.03))`,
        borderColor: style.border,
      }}
    >
      <div
        className="h-1 w-6 rounded-full"
        style={{ backgroundColor: style.hex }}
      />
      <div className="my-auto">
        <div
          className={`font-semibold leading-tight tracking-tight ${
            size === "sm" ? "line-clamp-3 text-[10px]" : "line-clamp-4 text-xs"
          }`}
        >
          {title}
        </div>
        {size === "md" && (
          <div className="mt-1 truncate text-[10px] text-neutral-500">
            {author}
          </div>
        )}
      </div>
      <div className="flex items-center justify-between font-mono text-[8.5px] uppercase text-neutral-500">
        <span className="truncate">{imprint || "Proof"}</span>
        <span>{(releaseDate || "TBA").slice(0, 4)}</span>
      </div>
    </div>
  )
}
