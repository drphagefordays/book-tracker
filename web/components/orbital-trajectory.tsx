"use client"

import * as React from "react"
import { ArrowLeftIcon, CompassIcon, CrosshairIcon, Loader2Icon, SparklesIcon, StarIcon } from "lucide-react"
import type { Author, ScoredBook } from "@/lib/types"
import { formatPrediction } from "@/lib/scoring"
import { horizonCutoff, type DynamicTheme, primaryThemeForBook } from "@/lib/themes"
import { nearestNeighbours } from "@/lib/similarity"
import { spritePath } from "@/lib/assets"
import { cachedCoverUrls, COVER_CACHE_KEY, coverChain, looksLikeCover } from "@/lib/covers"
import { DecodedText } from "./decoded-text"
import { SpriteAnimation } from "./sprite-animation"

const MONTH_NAMES = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"]

const CARD_W = 210
const CARD_H = 82
const GAP_X = 16
const GAP_Y = 12
const EMPTY_COL_W = 72
const COL_PAD_X = 16
const HEADER_H = 44

interface MonthColSpec {
  key: string
  label: string
  year: string
  isNow: boolean
  isPast: boolean
  isTba: boolean
  isHorizon?: boolean
}

interface PlacedCard {
  book: ScoredBook
  theme: DynamicTheme
  band: 0 | 1 | 2
  x: number
  y: number
  cx: number
  cy: number
  monthKey: string
  isPast: boolean
}

interface ColLayout extends MonthColSpec {
  x: number
  width: number
  count: number
}

interface OrbitalTrajectoryProps {
  books: ScoredBook[]
  authors: Author[]
  themes: DynamicTheme[]
  selectedBookId: string | null
  dossierOpen: boolean
  activeThemeKey: string | null
  frontierOnly?: boolean
  scoutingThemeKey?: string | null
  todayIso: string | null
  fallbackIso: string
  boostWave: { bookId: string; seq: number } | null
  onSelectBook: (bookId: string) => void
  onDismissDossier: () => void
  onScoutTheme?: (themeKey: string, label: string) => void
  onClearFilter?: () => void
}

function buildMonthSpecs(referenceIso: string, books: ScoredBook[]): MonthColSpec[] {
  const refY = Number(referenceIso.slice(0, 4)) || 2026
  const refM = (Number(referenceIso.slice(5, 7)) || 12) - 1
  const nowTotal = refY * 12 + refM

  let minTotal = nowTotal - 3
  let maxTotal = nowTotal + 10
  let hasTba = false
  let hasHorizonBacklist = false

  for (const b of books) {
    if (!b.release_date || b.release_date.length < 7) {
      hasTba = true
      continue
    }
    const y = Number(b.release_date.slice(0, 4))
    const m = Number(b.release_date.slice(5, 7)) - 1
    if (!Number.isFinite(y) || !Number.isFinite(m)) {
      hasTba = true
      continue
    }
    const t = y * 12 + m
    if (t < nowTotal - 6) {
      hasHorizonBacklist = true
    } else if (t < minTotal) {
      minTotal = t
    }
    if (t <= nowTotal + 24 && t > maxTotal) maxTotal = t
  }

  const specs: MonthColSpec[] = []
  if (hasHorizonBacklist) {
    specs.push({
      key: "horizon",
      label: "HORIZON",
      year: "STRETCH",
      isNow: false,
      isPast: true,
      isTba: false,
      isHorizon: true,
    })
  }
  for (let t = minTotal; t <= maxTotal; t++) {
    const y = Math.floor(t / 12)
    const m = t % 12
    specs.push({
      key: `${y}-${String(m + 1).padStart(2, "0")}`,
      label: MONTH_NAMES[m],
      year: String(y),
      isNow: t === nowTotal,
      isPast: t < nowTotal,
      isTba: false,
    })
  }
  if (hasTba) {
    specs.push({
      key: "tba",
      label: "TBA",
      year: "HORIZON",
      isNow: false,
      isPast: false,
      isTba: true,
    })
  }
  return specs
}

function bandForBook(book: ScoredBook, cutoff: number): 0 | 1 | 2 {
  if (book.match_score >= 90 || book.user_signal === "liked") return 0
  if (book.match_score >= cutoff) return 1
  return 2
}

function terseCountdown(days: number | null, date?: string): string {
  if (days === null) return date ? date.slice(0, 7) : "TBA"
  if (days === 0) return "TODAY"
  if (days > 0) return `T-${days}d`
  return `${-days}d ago`
}

function readCoverCache(): string | null {
  try {
    return localStorage.getItem(COVER_CACHE_KEY)
  } catch {
    return null
  }
}

export function OrbitalTrajectory({
  books,
  authors,
  themes,
  selectedBookId,
  dossierOpen,
  activeThemeKey,
  frontierOnly = false,
  scoutingThemeKey = null,
  todayIso,
  fallbackIso,
  boostWave,
  onSelectBook,
  onDismissDossier,
  onScoutTheme,
  onClearFilter,
}: OrbitalTrajectoryProps) {
  const scrollerRef = React.useRef<HTMLDivElement>(null)
  const minimapRef = React.useRef<HTMLDivElement>(null)
  const didInitialScroll = React.useRef(false)
  const dragState = React.useRef<{ x: number; sl: number; moved: boolean } | null>(null)
  const [dragging, setDragging] = React.useState(false)
  const [stageSize, setStageSize] = React.useState({ w: 1280, h: 640 })
  const [scrollLeft, setScrollLeft] = React.useState(0)
  // Cached lookup candidates per book (same cache and order as BookCover) and
  // how far each thumbnail has advanced through [cover_url, ...cached] after
  // a 404 or a placeholder image; past the end shows the Cover TBA sprite.
  const [cachedCovers, setCachedCovers] = React.useState<Record<string, string[]>>({})
  const [coverStep, setCoverStep] = React.useState<Record<string, number>>({})
  const advanceCover = React.useCallback((bookId: string, from: number) => {
    setCoverStep((s) => ((s[bookId] ?? 0) === from ? { ...s, [bookId]: from + 1 } : s))
  }, [])
  const [hovered, setHovered] = React.useState<{
    book: ScoredBook
    clientX: number
    clientY: number
  } | null>(null)

  // Hydrate cached cover thumbnails from localStorage once mounted (zero SSR mismatch)
  React.useEffect(() => {
    const raw = readCoverCache()
    const map: Record<string, string[]> = {}
    for (const b of books) {
      const urls = cachedCoverUrls(raw, b.id)
      if (urls.length) map[b.id] = urls
    }
    // localStorage is only readable after hydration (static export), so
    // syncing from it in an effect is intended.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setCachedCovers(map)
    setCoverStep({})
  }, [books])

  // Observe viewport dimensions
  React.useEffect(() => {
    const el = scrollerRef.current
    if (!el) return
    const update = () => setStageSize({ w: el.clientWidth, h: el.clientHeight })
    update()
    const obs = new ResizeObserver(update)
    obs.observe(el)
    return () => obs.disconnect()
  }, [])

  const referenceIso = todayIso ?? fallbackIso

  // Band vertical geometry computed cleanly from stage height — balanced so <75% Deep Radar shines
  // Stretch-lane cut-off (lib/themes.ts horizonCutoff): 75, raised only when
  // fewer than a fifth of the unread books sit under 75%.
  const horizonCut = React.useMemo(() => horizonCutoff(books), [books])

  const bands = React.useMemo(() => {
    const usableH = Math.max(440, stageSize.h - HEADER_H - 18)
    const h0 = Math.round(usableH * 0.34)
    const h1 = Math.round(usableH * 0.31)
    const h2 = Math.max(132, usableH - h0 - h1)
    return [
      {
        id: 0 as const,
        top: HEADER_H,
        height: h0,
        label: "PERIHELION · P(4★+) ≥ 90%",
        accent: "#fb923c",
        railStroke: "rgba(249, 115, 22, 0.28)",
      },
      {
        id: 1 as const,
        top: HEADER_H + h0,
        height: h1,
        label: `HIGH SIGNAL · P(4★+) ${horizonCut}–89%`,
        accent: "#22d3ee",
        railStroke: "rgba(34, 211, 238, 0.22)",
      },
      {
        id: 2 as const,
        top: HEADER_H + h0 + h1,
        height: h2,
        label: `DEEP RADAR · < ${horizonCut}% HORIZON`,
        accent: "#e879f9",
        railStroke: "rgba(217, 70, 239, 0.32)",
      },
    ]
  }, [stageSize.h, horizonCut])

  // Compute elastic columns and guaranteed non-overlapping card placements
  const layout = React.useMemo(() => {
    const specs = buildMonthSpecs(referenceIso, books)
    const validKeys = new Set(specs.map((s) => s.key))
    const byMonth = new Map<string, ScoredBook[]>()
    for (const s of specs) byMonth.set(s.key, [])

    const firstMonthSpec = specs.find((s) => !s.isHorizon && !s.isTba) ?? specs[0]
    for (const b of books) {
      const ym = b.release_date && b.release_date.length >= 7 ? b.release_date.slice(0, 7) : "tba"
      if (validKeys.has(ym)) {
        byMonth.get(ym)!.push(b)
      } else if (ym !== "tba" && firstMonthSpec && ym < firstMonthSpec.key) {
        // Essential <75% horizon stretch & archive picks land in the dedicated HORIZON column
        if (validKeys.has("horizon")) byMonth.get("horizon")!.push(b)
        else byMonth.get(firstMonthSpec.key)!.push(b)
      } else if (validKeys.has("tba")) {
        byMonth.get("tba")!.push(b)
      } else {
        byMonth.get(specs[specs.length - 1].key)!.push(b)
      }
    }

    const cols: ColLayout[] = []
    const cards: PlacedCard[] = []
    let cursorX = 124 // leave breathing room for left altitude legend
    let nowX = cursorX

    for (const spec of specs) {
      const list = (byMonth.get(spec.key) ?? []).slice().sort(
        (a, b) =>
          b.match_score - a.match_score ||
          (a.release_date ?? "9999").localeCompare(b.release_date ?? "9999")
      )

      if (spec.isNow) nowX = cursorX

      if (list.length === 0) {
        cols.push({ ...spec, x: cursorX, width: EMPTY_COL_W, count: 0 })
        cursorX += EMPTY_COL_W
        continue
      }

      const byBand: [ScoredBook[], ScoredBook[], ScoredBook[]] = [[], [], []]
      for (const b of list) byBand[bandForBook(b, horizonCut)].push(b)

      let maxSubCols = 1
      const bandMaxRows = bands.map((bn) =>
        Math.max(1, Math.floor((bn.height - 20) / (CARD_H + GAP_Y)))
      )
      for (let bi = 0; bi < 3; bi++) {
        const subCols = Math.ceil(byBand[bi].length / bandMaxRows[bi])
        if (subCols > maxSubCols) maxSubCols = subCols
      }

      const colW = COL_PAD_X * 2 + maxSubCols * CARD_W + (maxSubCols - 1) * GAP_X
      cols.push({ ...spec, x: cursorX, width: colW, count: list.length })

      for (let bi = 0 as 0 | 1 | 2; bi < 3; bi = (bi + 1) as 0 | 1 | 2) {
        const group = byBand[bi]
        const bn = bands[bi]
        const maxRows = bandMaxRows[bi]
        const rowsUsed = Math.min(group.length, maxRows)
        const groupH = rowsUsed * CARD_H + Math.max(0, rowsUsed - 1) * GAP_Y
        const startY = bn.top + Math.max(10, Math.round((bn.height - groupH) / 2))

        group.forEach((book, idx) => {
          const subCol = Math.floor(idx / maxRows)
          const row = idx % maxRows
          const x = cursorX + COL_PAD_X + subCol * (CARD_W + GAP_X)
          const y = startY + row * (CARD_H + GAP_Y)
          const theme = primaryThemeForBook(book, themes)
          cards.push({
            book,
            theme,
            band: bi,
            x,
            y,
            cx: x + CARD_W / 2,
            cy: y + CARD_H / 2,
            monthKey: spec.key,
            isPast: spec.isPast,
          })
        })
      }

      cursorX += colW + 10
    }

    // Extra right padding so the rightmost TBA cards stay clear when Dossier HUD opens
    const totalW = Math.max(stageSize.w + 160, cursorX + 460)
    return { cols, cards, totalW, nowX }
  }, [referenceIso, books, bands, themes, stageSize.w, horizonCut])

  // On first load (once todayIso & dimensions resolve), lock camera cleanly onto the NOW Meridian
  React.useEffect(() => {
    const el = scrollerRef.current
    if (!el || didInitialScroll.current || !todayIso || stageSize.w <= 0) return
    const target = Math.max(0, layout.nowX - 156)
    const raf = requestAnimationFrame(() => {
      el.scrollLeft = target
      setScrollLeft(target)
      didInitialScroll.current = true
    })
    return () => cancelAnimationFrame(raf)
  }, [layout.nowX, todayIso, stageSize.w])

  // When a book is selected externally (e.g. Next Perihelion chip, Command Palette), glide to it smoothly
  React.useEffect(() => {
    if (!selectedBookId || !dossierOpen) return
    const el = scrollerRef.current
    const card = layout.cards.find((c) => c.book.id === selectedBookId)
    if (!el || !card) return
    const visibleW = el.clientWidth - (el.clientWidth >= 960 ? 480 : 0)
    const desiredLeft = Math.max(0, card.cx - visibleW * 0.5)
    if (card.x < el.scrollLeft + 80 || card.x + CARD_W > el.scrollLeft + visibleW - 24) {
      el.scrollTo({ left: desiredLeft, behavior: "smooth" })
    }
  }, [selectedBookId, dossierOpen, layout.cards])

  const cardById = React.useMemo(
    () => new Map(layout.cards.map((c) => [c.book.id, c])),
    [layout.cards]
  )

  const focusBookId = hovered?.book.id ?? (dossierOpen ? selectedBookId : null)

  // Live curved constellation arcs for hovered or locked book
  const focusArcs = React.useMemo(() => {
    if (!focusBookId) return []
    const src = cardById.get(focusBookId)
    if (!src) return []
    const neighbors = nearestNeighbours(src.book, books, authors, 5)
    return neighbors
      .map((n) => {
        const dst = cardById.get(n.book.id)
        if (!dst) return null
        const mx = (src.cx + dst.cx) / 2
        const dist = Math.hypot(dst.cx - src.cx, dst.cy - src.cy)
        const lift = Math.min(95, Math.max(28, dist * 0.16))
        const my = Math.min(src.cy, dst.cy) - lift
        return {
          key: `${src.book.id}->${dst.book.id}`,
          targetId: dst.book.id,
          d: `M ${src.cx.toFixed(1)} ${src.cy.toFixed(1)} Q ${mx.toFixed(1)} ${my.toFixed(1)} ${dst.cx.toFixed(1)} ${dst.cy.toFixed(1)}`,
          color: dst.theme.hex,
        }
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x))
  }, [focusBookId, cardById, books, authors])

  const connectedIds = React.useMemo(() => {
    const s = new Set<string>()
    if (focusBookId) s.add(focusBookId)
    for (const a of focusArcs) s.add(a.targetId)
    return s
  }, [focusBookId, focusArcs])

  // Continuous chronological spline curve when a Theme is selected in the Dynamic Theme Ribbon
  const activeThemeObj = activeThemeKey ? themes.find((t) => t.key === activeThemeKey) ?? null : null
  const themeTrajectory = React.useMemo(() => {
    if (!activeThemeKey) return { matchedIds: null as Set<string> | null, pathD: null as string | null }
    const matching = layout.cards
      .filter(
        (c) =>
          c.book.matched_tags.includes(activeThemeKey) ||
          (c.book.tags ?? []).includes(activeThemeKey)
      )
      .sort((a, b) => a.cx - b.cx || a.cy - b.cy)
    const matchedIds = new Set(matching.map((c) => c.book.id))
    if (matching.length < 2) return { matchedIds, pathD: null }

    let d = `M ${matching[0].cx.toFixed(1)} ${matching[0].cy.toFixed(1)}`
    for (let i = 1; i < matching.length; i++) {
      const p0 = matching[i - 1]
      const p1 = matching[i]
      const cpx = (p0.cx + p1.cx) / 2
      d += ` C ${cpx.toFixed(1)} ${p0.cy.toFixed(1)}, ${cpx.toFixed(1)} ${p1.cy.toFixed(1)}, ${p1.cx.toFixed(1)} ${p1.cy.toFixed(1)}`
    }
    return { matchedIds, pathD: d }
  }, [activeThemeKey, layout.cards])

  // Smooth horizontal wheel scroll + drag-to-pan on empty space
  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    const el = scrollerRef.current
    if (!el) return
    const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY
    if (delta !== 0) {
      el.scrollLeft += delta
      setScrollLeft(el.scrollLeft)
    }
  }

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("button")) return
    const el = scrollerRef.current
    if (!el) return
    setDragging(true)
    dragState.current = { x: e.clientX, sl: el.scrollLeft, moved: false }
    e.currentTarget.setPointerCapture(e.pointerId)
  }

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragState.current
    const el = scrollerRef.current
    if (!d || !el) return
    const dx = e.clientX - d.x
    if (Math.abs(dx) > 4) d.moved = true
    el.scrollLeft = d.sl - dx
    setScrollLeft(el.scrollLeft)
  }

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragState.current
    dragState.current = null
    setDragging(false)
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
    if (d && !d.moved && dossierOpen) {
      onDismissDossier()
    }
  }

  // Minimap scrub helper
  const scrubMinimap = (clientX: number) => {
    const bar = minimapRef.current
    const el = scrollerRef.current
    if (!bar || !el) return
    const rect = bar.getBoundingClientRect()
    const frac = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width))
    const nextLeft = Math.max(0, Math.min(layout.totalW - el.clientWidth, frac * layout.totalW - el.clientWidth / 2))
    el.scrollLeft = nextLeft
    setScrollLeft(nextLeft)
  }

  const jumpToNow = () => {
    const el = scrollerRef.current
    if (!el) return
    el.scrollTo({ left: Math.max(0, layout.nowX - 190), behavior: "smooth" })
  }

  const jumpToPast = () => {
    const el = scrollerRef.current
    if (!el) return
    el.scrollTo({ left: 0, behavior: "smooth" })
  }

  const frontierCount = React.useMemo(
    () => books.filter((b) => bandForBook(b, horizonCut) === 2).length,
    [books, horizonCut]
  )

  const bracketLeftPct = Math.min(100, (scrollLeft / Math.max(1, layout.totalW)) * 100)
  const bracketWidthPct = Math.min(100 - bracketLeftPct, (stageSize.w / Math.max(1, layout.totalW)) * 100)
  const nowPct = (layout.nowX / Math.max(1, layout.totalW)) * 100

  // Safe whisper tooltip position for hovered book's synopsis
  const whisperPos = React.useMemo(() => {
    if (!hovered || !hovered.book.synopsis) return null
    const left = Math.max(16, Math.min(window.innerWidth - 300, hovered.clientX - 140))
    const above = hovered.clientY > window.innerHeight * 0.62
    const top = above ? hovered.clientY - 126 : hovered.clientY + 46
    return { left, top }
  }, [hovered])

  return (
    <div
      className="trajectory-stage relative h-full w-full"
      style={{ "--scroll": `${scrollLeft.toFixed(1)}px` } as React.CSSProperties}
    >
      {/* Parallax deep space starfield + scrolling 3D cyberpunk perspective grid floor */}
      <div
        aria-hidden="true"
        className="orbital-stars-far"
        style={{ transform: `translate3d(${(-scrollLeft * 0.06).toFixed(1)}px, 0, 0)` }}
      />
      <div
        aria-hidden="true"
        className="orbital-stars-near"
        style={{ transform: `translate3d(${(-scrollLeft * 0.14).toFixed(1)}px, 0, 0)` }}
      />
      <div aria-hidden="true" className="trajectory-cyber-limb" />
      <div aria-hidden="true" className="trajectory-cyber-grid" />

      {/* Sticky Left Altitude Lane Labels */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 left-0 z-20 w-[118px] bg-gradient-to-r from-[#04060d] via-[#04060d]/80 to-transparent"
      >
        {bands.map((bn) => (
          <div
            key={bn.id}
            style={{ top: bn.top + 10, height: bn.height - 16 }}
            className="absolute left-3 flex flex-col justify-between"
          >
            <div className="flex items-center gap-1.5">
              <span
                className="size-1.5 rounded-full"
                style={{ backgroundColor: bn.accent, boxShadow: `0 0 8px ${bn.accent}` }}
              />
              <span
                className="font-mono text-[8.5px] font-semibold tracking-[0.14em] uppercase"
                style={{ color: bn.accent }}
              >
                {bn.label}
              </span>
            </div>
          </div>
        ))}
      </div>

      {/* Horizontal Space-Time Trajectory Scroller */}
      <div
        ref={scrollerRef}
        onScroll={(e) => setScrollLeft(e.currentTarget.scrollLeft)}
        onWheel={handleWheel}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        className={`trajectory-scroller relative h-full w-full overflow-x-auto overflow-y-hidden ${
          dragging ? "cursor-grabbing" : "cursor-grab"
        }`}
      >
        <div
          className="relative h-full"
          style={{ width: layout.totalW, minHeight: Math.max(480, stageSize.h) }}
        >
          {/* Past 90d subtle atmospheric tint to the left of NOW */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute top-0 bottom-0 left-0 bg-gradient-to-r from-slate-950/60 via-cyan-950/15 to-transparent"
            style={{ width: layout.nowX }}
          />

          {/* Elastic Month Columns & Header Waypoints */}
          {layout.cols.map((col) => (
            <div
              key={col.key}
              style={{ left: col.x, width: col.width }}
              className="pointer-events-none absolute inset-y-0 border-l border-slate-800/55"
            >
              <div
                className={`flex h-[44px] items-center justify-between border-b border-slate-800/60 pr-2.5 ${
                  col.isNow ? "pl-7" : "pl-2.5"
                }`}
              >
                <div className="flex items-baseline gap-1.5">
                  <span
                    className={`font-display text-xs font-bold tracking-[0.14em] uppercase ${
                      col.isNow
                        ? "text-amber-300"
                        : col.isHorizon
                          ? "text-fuchsia-300"
                          : col.isPast
                            ? "text-slate-500"
                            : col.isTba
                              ? "text-cyan-300/80"
                              : "text-slate-200"
                    }`}
                  >
                    {col.isNow ? "NOW" : col.label}
                  </span>
                  {(col.label === "JAN" || col.isNow || col.isTba || col.isHorizon || col.count > 0) && (
                    <span className="font-mono text-[9px] text-slate-500">
                      {col.isTba ? "" : col.year}
                    </span>
                  )}
                </div>
                {col.count > 0 ? (
                  <span className="rounded bg-slate-900/90 px-1.5 py-0.5 font-mono text-[9px] text-slate-400">
                    {col.count}
                  </span>
                ) : (
                  <span className="font-mono text-[9px] text-slate-700">·</span>
                )}
              </div>
            </div>
          ))}

          {/* Altitude Band Horizon Tracks + Constellation Arcs + Chronological Theme Spline SVG */}
          <svg
            width={layout.totalW}
            height={Math.max(480, stageSize.h)}
            className="pointer-events-none absolute inset-0 overflow-visible"
            aria-hidden="true"
          >
            {/* Horizontal altitude dividers */}
            {bands.map((bn) => (
              <g key={bn.id}>
                <line
                  x1={0}
                  y1={bn.top}
                  x2={layout.totalW}
                  y2={bn.top}
                  stroke={bn.railStroke}
                  strokeWidth={1}
                  strokeDasharray="4 8"
                />
              </g>
            ))}

            {/* Chronological Theme Trajectory Spline when a theme pill is active */}
            {themeTrajectory.pathD && activeThemeObj && (
              <g>
                <path
                  d={themeTrajectory.pathD}
                  fill="none"
                  stroke={activeThemeObj.hex}
                  strokeOpacity={0.22}
                  strokeWidth={7}
                  strokeLinecap="round"
                />
                <path
                  d={themeTrajectory.pathD}
                  fill="none"
                  stroke={activeThemeObj.hex}
                  strokeOpacity={0.9}
                  strokeWidth={2}
                  strokeDasharray="6 5"
                  strokeLinecap="round"
                />
              </g>
            )}

            {/* Live Constellation Arcs for Hovered or Locked Book */}
            {focusArcs.map((arc) => (
              <g key={arc.key}>
                <path
                  d={arc.d}
                  fill="none"
                  stroke={arc.color}
                  strokeOpacity={0.25}
                  strokeWidth={5}
                  strokeLinecap="round"
                />
                <path
                  d={arc.d}
                  fill="none"
                  stroke={arc.color}
                  strokeOpacity={0.92}
                  strokeWidth={1.6}
                  strokeLinecap="round"
                />
              </g>
            ))}
          </svg>

          {/* Blazing Vertical NOW Perihelion Meridian + Spinning 3D Orrery Crown */}
          <div style={{ left: layout.nowX }} className="pointer-events-none absolute inset-y-0 z-15">
            <div className="perihelion-meridian-glow" />
            <div className="perihelion-meridian-beam" />
            <div className="absolute top-[2px] left-0 -translate-x-1/2">
              <span className="neuro-socket flex size-10 items-center justify-center overflow-hidden rounded-full border-amber-400/70 p-0.5 shadow-[0_0_24px_rgba(249,115,22,0.7)]">
                <SpriteAnimation
                  src={spritePath("perihelion-emblem.webp")}
                  alt="NOW Perihelion Meridian"
                  frames={8}
                  durationMs={1400}
                  mode="loop"
                  className="size-8 rounded-full"
                />
              </span>
            </div>
          </div>

          {/* Sculpted Chamfered Orbital Beacon Cards */}
          {layout.cards.map((c) => {
            const isSelected = dossierOpen && selectedBookId === c.book.id
            const isHovered = hovered?.book.id === c.book.id
            const isConnected = connectedIds.has(c.book.id)
            const matchesTheme =
              !themeTrajectory.matchedIds || themeTrajectory.matchedIds.has(c.book.id)
            const matchesFrontier = !frontierOnly || c.book.match_score < horizonCut
            const dimmed =
              !matchesTheme ||
              !matchesFrontier ||
              (Boolean(focusBookId) && !isConnected && !isSelected && !isHovered)
            const isBoosted = c.book.user_signal === "liked"
            const isRead = c.book.reading_status === "read"
            const isReading = c.book.reading_status === "reading"
            const isNewVoice = c.book.tier === "discovered" && c.band === 2
            const hasHonor = (c.book.honors?.length ?? 0) > 0
            const coverIdx = coverStep[c.book.id] ?? 0
            const coverSrc = coverChain(c.book.cover_url, cachedCovers[c.book.id] ?? [])[coverIdx] ?? null
            const ThemeIcon = c.theme.style.icon

            return (
              <div
                key={c.book.id}
                className="beacon-card-wrap"
                style={{
                  transform: `translate3d(${c.x}px, ${c.y}px, 0)`,
                  opacity: dimmed ? 0.22 : c.isPast && !isSelected && !isHovered ? 0.8 : 1,
                  zIndex: isSelected || isHovered ? 35 : isConnected ? 25 : 16,
                }}
              >
                {/* Star-lock Boost shockwave ripple right from the card */}
                {boostWave && boostWave.bookId === c.book.id && (
                  <span
                    key={boostWave.seq}
                    aria-hidden="true"
                    className="star-boost-shockwave"
                  />
                )}

                <button
                  type="button"
                  data-active={isSelected || undefined}
                  data-boosted={isBoosted || undefined}
                  style={{ "--card-hex": c.theme.hex } as React.CSSProperties}
                  onClick={(e) => {
                    e.stopPropagation()
                    setHovered(null)
                    onSelectBook(c.book.id)
                  }}
                  onPointerEnter={(e) =>
                    setHovered({ book: c.book, clientX: e.clientX, clientY: e.clientY })
                  }
                  onPointerMove={(e) =>
                    setHovered({ book: c.book, clientX: e.clientX, clientY: e.clientY })
                  }
                  onPointerLeave={() => setHovered(null)}
                  className="beacon-card"
                >
                  {/* Cover Thumbnail OR Live Animated 3D Holographic Codex */}
                  <span className="neuro-socket relative h-[64px] w-[44px] shrink-0 overflow-hidden rounded-[3px]">
                    {coverSrc ? (
                      /* eslint-disable-next-line @next/next/no-img-element */
                      <img
                        key={coverSrc}
                        src={coverSrc}
                        alt=""
                        draggable={false}
                        onError={() => advanceCover(c.book.id, coverIdx)}
                        onLoad={(e) => {
                          if (!looksLikeCover(e.currentTarget)) advanceCover(c.book.id, coverIdx)
                        }}
                        ref={(img) => {
                          // Settled before hydration: onLoad/onError already fired unseen.
                          if (img?.complete && (img.naturalWidth === 0 || !looksLikeCover(img)))
                            advanceCover(c.book.id, coverIdx)
                        }}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <SpriteAnimation
                        src={spritePath("cover-tba-3d-codex.webp")}
                        alt="Cover TBA scan"
                        frames={8}
                        durationMs={1400}
                        mode="loop"
                        className="h-full w-full"
                      />
                    )}
                    {hasHonor && (
                      <span
                        aria-hidden="true"
                        className="absolute top-0.5 right-0.5 size-2 rounded-full bg-amber-400 shadow-[0_0_8px_#fbbf24]"
                      />
                    )}
                  </span>

                  {/* Title + Author + Compact Telemetry Row */}
                  <span className="flex min-w-0 flex-1 flex-col justify-between self-stretch overflow-hidden py-0.5">
                    <span className="min-w-0">
                      <span className="font-display line-clamp-2 text-[11.5px] leading-[1.2] font-semibold tracking-wide text-slate-100">
                        {c.book.title}
                      </span>
                      <span className="mt-0.5 block truncate text-[10px] text-slate-400">
                        {c.book.author}
                      </span>
                    </span>

                    <span className="flex items-center justify-between gap-1 font-mono text-[9.5px]">
                      <span
                        className={
                          c.book.days_until_release !== null &&
                          c.book.days_until_release >= 0 &&
                          c.book.days_until_release <= 95
                            ? "font-semibold text-amber-300"
                            : c.isPast
                              ? "text-slate-500"
                              : "text-cyan-300/85"
                        }
                      >
                        {terseCountdown(c.book.days_until_release, c.book.release_date)}
                      </span>

                      <span className="flex items-center gap-1">
                        {isNewVoice && !isRead && !isReading && (
                          <span className="rounded border border-fuchsia-400/45 bg-fuchsia-500/15 px-1 py-px text-[8px] font-semibold tracking-wider text-fuchsia-200 uppercase">
                            NEW
                          </span>
                        )}
                        {isRead && <span className="text-[8.5px] text-emerald-400">READ</span>}
                        {isReading && <span className="text-[8.5px] text-cyan-300">NOW</span>}
                        {isBoosted && !isRead && !isReading && (
                          <StarIcon className="size-2.5 fill-amber-400 text-amber-400" />
                        )}
                        <span className="rounded bg-black/75 px-1 py-0.5 text-[9.5px] font-semibold text-slate-100">
                          {formatPrediction(c.book.prediction)}
                        </span>
                        <span className="neuro-socket inline-flex size-4 shrink-0 items-center justify-center overflow-hidden rounded-full">
                          {c.theme.emblemSrc ? (
                            /* eslint-disable-next-line @next/next/no-img-element */
                            <img
                              src={c.theme.emblemSrc}
                              alt=""
                              aria-hidden="true"
                              className="size-full object-contain"
                            />
                          ) : (
                            <ThemeIcon className="size-2.5" style={{ color: c.theme.hex }} />
                          )}
                        </span>
                      </span>
                    </span>
                  </span>
                </button>
              </div>
            )
          })}
        </div>
      </div>

      {/* Quick Jump Micro-Controls (Horizon / NOW) */}
      <div className="fixed bottom-[70px] left-4 z-32 hidden items-center gap-1.5 sm:flex">
        <button
          type="button"
          onClick={jumpToPast}
          className="inline-flex h-[30px] cursor-pointer items-center gap-1 rounded border border-fuchsia-400/45 bg-[#120918]/90 px-2.5 font-mono text-[10px] tracking-wider text-fuchsia-200 uppercase backdrop-blur-md hover:border-fuchsia-300 hover:bg-fuchsia-500/20"
          title={`Jump to <${horizonCut}% Horizon Stretch & Past 90d column`}
        >
          <ArrowLeftIcon className="size-3" />
          <span>Horizon · {frontierCount}</span>
        </button>
        <button
          type="button"
          onClick={jumpToNow}
          className="inline-flex h-[30px] cursor-pointer items-center gap-1 rounded border border-amber-400/45 bg-[#120e10]/90 px-2.5 font-mono text-[10px] font-semibold tracking-wider text-amber-300 uppercase backdrop-blur-md hover:border-amber-400 hover:bg-amber-500/20"
        >
          <CrosshairIcon className="size-3" />
          <span>NOW</span>
        </button>
      </div>

      {/* Live Radar Minimap Scrubber */}
      <div
        ref={minimapRef}
        role="slider"
        tabIndex={0}
        aria-label="Timeline minimap scrubber"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(bracketLeftPct)}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId)
          scrubMinimap(e.clientX)
        }}
        onPointerMove={(e) => {
          if (e.buttons === 1) scrubMinimap(e.clientX)
        }}
        className="radar-minimap"
      >
        {/* Amber NOW meridian hairline */}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-0 bottom-0 w-[2px] bg-amber-400 shadow-[0_0_8px_#f59e0b]"
          style={{ left: `${nowPct.toFixed(2)}%` }}
        />

        {/* Book pips across the year */}
        {layout.cards.map((c) => {
          const leftPct = (c.cx / Math.max(1, layout.totalW)) * 100
          const topPct = Math.max(14, Math.min(86, (c.cy / Math.max(1, stageSize.h)) * 100))
          const active = c.book.id === selectedBookId
          return (
            <span
              key={c.book.id}
              aria-hidden="true"
              className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded-full"
              style={{
                left: `${leftPct.toFixed(2)}%`,
                top: `${topPct.toFixed(1)}%`,
                width: active ? 6 : 4,
                height: active ? 6 : 4,
                backgroundColor: active ? "#ffffff" : c.theme.hex,
                boxShadow: `0 0 6px ${c.theme.hex}`,
              }}
            />
          )
        })}

        {/* Active Viewport Bracket */}
        <div
          className="radar-minimap-bracket"
          style={{
            left: `${bracketLeftPct.toFixed(2)}%`,
            width: `${Math.max(8, bracketWidthPct).toFixed(2)}%`,
          }}
        />
      </div>

      {/* Active Theme / <75% Horizon Signal-Lock Bar (with one-click Live Scouting) */}
      {(activeThemeObj || frontierOnly) && (
        <div
          className="pointer-events-auto fixed top-[112px] left-1/2 z-25 flex max-w-[92vw] -translate-x-1/2 flex-wrap items-center justify-center gap-2 rounded-lg border px-3 py-1.5 font-mono text-[10px] backdrop-blur-md"
          style={{
            borderColor: activeThemeObj ? activeThemeObj.border : "rgba(232, 121, 249, 0.45)",
            background: "rgba(6, 9, 18, 0.92)",
            color: activeThemeObj ? activeThemeObj.hex : "#f0abfc",
            boxShadow: `0 0 24px -6px ${activeThemeObj ? activeThemeObj.hex : "#e879f9"}`,
          }}
        >
          <span className="inline-flex items-center gap-1.5 tracking-[0.14em] uppercase">
            <CompassIcon className="size-3 shrink-0" />
            <DecodedText
              text={
                activeThemeObj
                  ? `${activeThemeObj.horizonKind === "frontier" ? "FRONTIER LOCK" : "TRAJECTORY LOCK"} // ${activeThemeObj.label.toUpperCase()} · ${themeTrajectory.matchedIds?.size ?? 0} SIGNALS${activeThemeObj.frontierCount > 0 ? ` (${activeThemeObj.frontierCount} <${horizonCut}%)` : ""}`
                  : `DEEP RADAR // <${horizonCut}% HORIZON · ${frontierCount} STRETCH SIGNALS`
              }
              durationMs={360}
              triggerKey={activeThemeObj ? activeThemeObj.key : "frontier-only"}
            />
          </span>
          {activeThemeObj && onScoutTheme && (
            <button
              type="button"
              disabled={scoutingThemeKey !== null}
              onClick={() => onScoutTheme(activeThemeObj.key, activeThemeObj.label)}
              className="inline-flex cursor-pointer items-center gap-1 rounded border border-cyan-400/50 bg-cyan-500/15 px-2 py-0.5 text-[9.5px] font-semibold tracking-wider text-cyan-200 uppercase transition-colors hover:border-cyan-300 hover:bg-cyan-500/25 disabled:opacity-50"
            >
              {scoutingThemeKey === activeThemeObj.key ? (
                <Loader2Icon className="size-2.5 animate-spin" />
              ) : (
                <SparklesIcon className="size-2.5" />
              )}
              <span>
                {scoutingThemeKey === activeThemeObj.key ? "Scouting…" : "Scout Fresh Books & Authors"}
              </span>
            </button>
          )}
          {onClearFilter && (
            <button
              type="button"
              onClick={onClearFilter}
              className="cursor-pointer rounded border border-slate-700/80 px-1.5 py-0.5 text-[9.5px] text-slate-300 hover:border-slate-500 hover:text-white"
            >
              Clear
            </button>
          )}
        </div>
      )}

      {/* Hover Synopsis Whisper Card (Only when not dragging & book has synopsis) */}
      {!dragging && hovered && whisperPos && hovered.book.synopsis && (
        <div
          className="beacon-whisper p-2.5"
          style={{ left: whisperPos.left, top: whisperPos.top }}
        >
          <div className="mb-0.5 flex items-center justify-between gap-2 font-mono text-[9.5px] tracking-wider uppercase">
            <span style={{ color: primaryThemeForBook(hovered.book, themes).hex }}>
              {primaryThemeForBook(hovered.book, themes).label}
            </span>
            <span className="text-slate-400">
              {hovered.book.release_date || "Date TBA"}
            </span>
          </div>
          <div className="font-display mb-1 truncate text-xs font-semibold text-white">
            <DecodedText text={hovered.book.title} durationMs={320} triggerKey={hovered.book.id} />
          </div>
          <p className="line-clamp-3 text-[11px] leading-relaxed text-slate-300">
            {hovered.book.synopsis}
          </p>
        </div>
      )}
    </div>
  )
}
