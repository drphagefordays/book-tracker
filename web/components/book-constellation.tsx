"use client"

import * as React from "react"
import { SparklesIcon } from "lucide-react"
import type { Author, ScoredBook } from "@/lib/types"
import { bookVector, cosine, hash01, nearestNeighbours } from "@/lib/similarity"
import { getPrimarySubgenre, getSubgenreStyle } from "@/lib/subgenres"

interface BookConstellationProps {
  book: ScoredBook | null
  books: ScoredBook[]
  authors: Author[]
  tagLabels: Record<string, string>
  onSelectBook: (book: ScoredBook) => void
}

const W = 520
const H = 280
const CX = W / 2
const CY = H / 2
// Radius from the centre star: similarity 1 → R_MIN, similarity 0 → R_MAX.
const R_MIN = 62
const R_MAX = 128
const GOLDEN = Math.PI * (3 - Math.sqrt(5))

/**
 * A star map of a book's nearest neighbours by subgenre mix. Distance from
 * the centre is 1 − cosine similarity; angles follow the golden angle so
 * stars spread evenly; neighbours that are also close to each other are
 * joined into a constellation.
 */
export function BookConstellation({
  book,
  books,
  authors,
  tagLabels,
  onSelectBook,
}: BookConstellationProps) {
  const [hovered, setHovered] = React.useState<string | null>(null)

  const layout = React.useMemo(() => {
    if (!book) return null
    const neighbours = nearestNeighbours(book, books, authors, 7)
    const rot = hash01(book.id) * Math.PI * 2
    const stars = neighbours.map((n, i) => {
      const angle = rot + i * GOLDEN
      const r = R_MIN + (1 - n.similarity) * (R_MAX - R_MIN)
      return {
        ...n,
        x: CX + Math.cos(angle) * r * 1.55,
        y: CY + Math.sin(angle) * r * 0.82,
        color: getPrimarySubgenre(n.book.tags).style.hex,
        size: 2.6 + (n.book.match_score / 100) * 3.2,
      }
    })
    // Labels go below or above each star, whichever doesn't collide with a
    // label already placed (≈6px per monospace character at 10px).
    const boxes: { x0: number; x1: number; y0: number; y1: number }[] = [
      { x0: CX - 80, x1: CX + 80, y0: CY - 32, y1: CY - 14 },
    ]
    const labelY = stars.map((st) => {
      const half = (Math.min(st.book.title.length, 20) * 6) / 2
      const below = st.y + st.size + 12
      const above = st.y - st.size - 6
      const options = st.y < CY ? [above, below] : [below, above]
      const fits = (y: number) => {
        const b = { x0: st.x - half, x1: st.x + half, y0: y - 10, y1: y + 2 }
        return boxes.every((o) => b.x1 < o.x0 || b.x0 > o.x1 || b.y1 < o.y0 || b.y0 > o.y1)
      }
      const y = options.find(fits) ?? options[0]
      boxes.push({ x0: st.x - half, x1: st.x + half, y0: y - 10, y1: y + 2 })
      return y
    })
    const vecs = stars.map((s) => bookVector(s.book, authors))
    const links: { a: number; b: number; s: number }[] = []
    for (let i = 0; i < stars.length; i++) {
      for (let j = i + 1; j < stars.length; j++) {
        const s = cosine(vecs[i], vecs[j])
        if (s >= 0.8) links.push({ a: i, b: j, s })
      }
    }
    // Faint background field, stable per book.
    const field = Array.from({ length: 46 }, (_, i) => ({
      x: hash01(`${book.id}:x${i}`) * W,
      y: hash01(`${book.id}:y${i}`) * H,
      r: 0.4 + hash01(`${book.id}:r${i}`) * 0.9,
      d: hash01(`${book.id}:d${i}`) * 4,
    }))
    return { stars, links, field, labelY }
  }, [book, books, authors])

  if (!book || !layout) return null
  const centre = getPrimarySubgenre(book.tags).style
  const active = layout.stars.find((s) => s.book.id === hovered)

  return (
    <section
      aria-labelledby="constellation-heading"
      className="constellation hull rounded-xl border border-neutral-200 bg-neutral-50/50 p-4 dark:border-neutral-800 dark:bg-neutral-900/30"
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3
          id="constellation-heading"
          className="flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-wider text-neutral-500"
        >
          <SparklesIcon className="size-3.5" />
          Constellation
        </h3>
        <span className="truncate font-mono text-[11px] text-neutral-500">
          {active
            ? `${Math.round(active.similarity * 100)}% similar · ${active.shared
                .slice(0, 2)
                .map((t) => tagLabels[t] ?? t)
                .join(", ")}`
            : layout.stars.length > 0
              ? "Nearest books by subgenre mix"
              : "No close neighbours yet"}
        </span>
      </div>

      <svg
        key={book.id}
        viewBox={`0 0 ${W} ${H}`}
        className="constellation-map w-full"
        role="group"
        aria-label={`Books similar to ${book.title}`}
      >
        <g aria-hidden="true">
          {layout.field.map((f, i) => (
            <circle
              key={i}
              cx={f.x}
              cy={f.y}
              r={f.r}
              className="constellation-dust"
              style={{ "--twinkle-delay": `${f.d}s` } as React.CSSProperties}
            />
          ))}
          {[R_MIN, (R_MIN + R_MAX) / 2, R_MAX].map((r) => (
            <ellipse
              key={r}
              cx={CX}
              cy={CY}
              rx={r * 1.55}
              ry={r * 0.82}
              className="constellation-ring"
            />
          ))}
          {layout.links.map((l) => (
            <line
              key={`${l.a}-${l.b}`}
              x1={layout.stars[l.a].x}
              y1={layout.stars[l.a].y}
              x2={layout.stars[l.b].x}
              y2={layout.stars[l.b].y}
              className="constellation-link"
              style={{ opacity: 0.15 + (l.s - 0.8) * 2 }}
            />
          ))}
          {layout.stars.map((s, i) => (
            <line
              key={s.book.id}
              x1={CX}
              y1={CY}
              x2={s.x}
              y2={s.y}
              pathLength={1}
              className="constellation-ray"
              data-hot={hovered === s.book.id || undefined}
              style={
                {
                  "--ray-color": s.color,
                  "--ray-delay": `${i * 70}ms`,
                  opacity: 0.2 + s.similarity * 0.6,
                } as React.CSSProperties
              }
            />
          ))}
        </g>

        {/* Centre: the selected book. */}
        <g aria-hidden="true">
          <circle cx={CX} cy={CY} r={14} fill={centre.hex} className="constellation-corona" />
          <circle cx={CX} cy={CY} r={6.5} fill={centre.hex} className="constellation-core" />
          <text x={CX} y={CY - 20} textAnchor="middle" className="constellation-label constellation-label-centre">
            {shorten(book.title, 26)}
          </text>
        </g>

        {layout.stars.map((s, i) => {
          return (
            <g
              key={s.book.id}
              role="button"
              tabIndex={0}
              aria-label={`${s.book.title} by ${s.book.author}, ${Math.round(s.similarity * 100)}% similar`}
              className="constellation-star"
              style={
                { "--star-color": s.color, "--star-delay": `${120 + i * 70}ms` } as React.CSSProperties
              }
              onMouseEnter={() => setHovered(s.book.id)}
              onMouseLeave={() => setHovered(null)}
              onFocus={() => setHovered(s.book.id)}
              onBlur={() => setHovered(null)}
              onClick={() => onSelectBook(s.book)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault()
                  onSelectBook(s.book)
                }
              }}
            >
              <circle cx={s.x} cy={s.y} r={14} fill="transparent" />
              <circle cx={s.x} cy={s.y} r={s.size * 2.4} fill={s.color} className="constellation-glow" />
              <circle cx={s.x} cy={s.y} r={s.size} fill={s.color} className="constellation-point" />
              <text
                x={s.x}
                y={layout.labelY[i]}
                textAnchor="middle"
                className="constellation-label"
              >
                {shorten(s.book.title, 20)}
              </text>
            </g>
          )
        })}
      </svg>

      {layout.stars.length > 0 && (
        <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 font-mono text-[10.5px] text-neutral-500">
          {[...new Set(layout.stars.map((s) => getPrimarySubgenre(s.book.tags).tag))].map((t) => (
            <span key={t} className="inline-flex items-center gap-1">
              <span className="size-1.5 rounded-full" style={{ backgroundColor: getSubgenreStyle(t).hex }} />
              {tagLabels[t] ?? t}
            </span>
          ))}
        </div>
      )}
    </section>
  )
}

function shorten(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text
}
