"use client"

import * as React from "react"
import { CrosshairIcon, MinusIcon, PlusIcon, RotateCcwIcon } from "lucide-react"
import type { Author, ScoredBook } from "@/lib/types"
import { formatRelativeDate } from "@/lib/scoring"
import { getPrimarySubgenre, getSubgenreStyle } from "@/lib/subgenres"
import { bookVector, cosine, hash01, nearestNeighbours } from "@/lib/similarity"
import { spritePath, subgenreEmblemPath } from "@/lib/assets"
import { SpriteAnimation } from "./sprite-animation"

export type BridgeLens = "orbital" | "cluster"

export const ORBITAL_SECTORS = [
  { key: "hard-sf", code: "SEC-01", label: "Hard SF", angleDeg: -90 },
  { key: "space-opera", code: "SEC-02", label: "Space Opera", angleDeg: -45 },
  { key: "first-contact", code: "SEC-03", label: "First Contact", angleDeg: 0 },
  { key: "political-imperial-sf", code: "SEC-04", label: "Imperial", angleDeg: 45 },
  { key: "post-human-ai", code: "SEC-05", label: "Post-Human AI", angleDeg: 90 },
  { key: "alien-biology-uplift", code: "SEC-06", label: "Xeno-Uplift", angleDeg: 135 },
  { key: "climate-sf", code: "SEC-07", label: "Biosphere", angleDeg: 180 },
  { key: "near-future-tech", code: "SEC-08", label: "Cybernetics", angleDeg: -135 },
] as const

const SECTOR_KEYS = new Set<string>(ORBITAL_SECTORS.map((s) => s.key))

const SECTOR_FALLBACK: Record<string, string> = {
  cosmology: "hard-sf",
  "cozy-humanist-sf": "first-contact",
  "speculative-history": "political-imperial-sf",
}

export function resolveSectorKey(tags?: string[]): string {
  if (tags) {
    for (const t of tags) {
      if (SECTOR_KEYS.has(t)) return t
    }
    for (const t of tags) {
      if (SECTOR_FALLBACK[t]) return SECTOR_FALLBACK[t]
    }
  }
  return "hard-sf"
}

const RINGS = [
  { id: "perihelion", r: 134, label: "PERIHELION · ≤90D", stroke: "rgba(249, 115, 22, 0.62)", dash: "6 5" },
  { id: "near", r: 214, label: "NEAR ORBIT · 3–6 MO", stroke: "rgba(34, 211, 238, 0.36)", dash: "3 6" },
  { id: "far", r: 292, label: "FAR ORBIT · 6M+ / TBA", stroke: "rgba(212, 163, 89, 0.3)", dash: "2 7" },
  { id: "archive", r: 368, label: "RECENT & ARCHIVE", stroke: "rgba(148, 174, 214, 0.22)", dash: "2 8" },
] as const

const BEACON_R = 450

function ringIndexForBook(book: ScoredBook): number {
  const d = book.days_until_release
  if (d === null) return 2
  if (d >= 0 && d <= 95) return 0
  if (d > 95 && d <= 195) return 1
  if (d > 195) return 2
  return 3
}

function terseCountdown(days: number | null): string {
  if (days === null) return "TBA"
  if (days === 0) return "TODAY"
  if (days > 0) return `T-${days}d`
  return `${-days}d ago`
}

interface StarCoord {
  book: ScoredBook
  x: number
  y: number
  sectorKey: string
  color: string
  radius: number
  isImminent: boolean
  hasHonor: boolean
  wonHonor: boolean
}

interface OrbitalBridgeProps {
  books: ScoredBook[]
  authors: Author[]
  selectedBookId: string | null
  dossierOpen: boolean
  lens: BridgeLens
  activeSector: string | null
  boostWave: { bookId: string; seq: number } | null
  onSelectBook: (bookId: string) => void
  onDismissDossier: () => void
  onToggleSector: (sectorKey: string | null) => void
}

export function OrbitalBridge({
  books,
  authors,
  selectedBookId,
  dossierOpen,
  lens,
  activeSector,
  boostWave,
  onSelectBook,
  onDismissDossier,
  onToggleSector,
}: OrbitalBridgeProps) {
  const stageRef = React.useRef<HTMLDivElement>(null)
  const [viewport, setViewport] = React.useState({ w: 1280, h: 800 })
  const [pan, setPan] = React.useState({ x: 0, y: 0 })
  const [zoom, setZoom] = React.useState(1)
  const [guideOpen, setGuideOpen] = React.useState(true)
  const [dragging, setDragging] = React.useState(false)
  const dragOrigin = React.useRef<{ x: number; y: number; px: number; py: number; moved: boolean } | null>(null)

  const [hovered, setHovered] = React.useState<{
    book: ScoredBook
    clientX: number
    clientY: number
  } | null>(null)

  React.useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const update = () => setViewport({ w: el.clientWidth, h: el.clientHeight })
    update()
    const obs = new ResizeObserver(update)
    obs.observe(el)
    return () => obs.disconnect()
  }, [])

  // Fit the ~980px astrolabe comfortably inside any screen height/width
  const baseScale = React.useMemo(() => {
    const usableH = Math.max(420, viewport.h - 148)
    const usableW = Math.max(360, viewport.w - 48)
    return Math.min(1.06, Math.max(0.48, Math.min(usableW / 980, usableH / 980)))
  }, [viewport])

  const effectiveZoom = baseScale * zoom

  // Gently frame the chart slightly left when the floating right Dossier HUD is open on desktop
  const dossierShiftX = dossierOpen && viewport.w >= 960 ? -185 : 0

  // Sector counts for badges
  const sectorCounts = React.useMemo(() => {
    const map: Record<string, number> = {}
    for (const s of ORBITAL_SECTORS) map[s.key] = 0
    for (const b of books) {
      const k = resolveSectorKey(b.matched_tags)
      map[k] = (map[k] ?? 0) + 1
    }
    return map
  }, [books])

  // Compute collision-free coordinates for every book in both ORBITAL and CLUSTER lenses
  const stars = React.useMemo<StarCoord[]>(() => {
    const sectorByKey = new Map<string, (typeof ORBITAL_SECTORS)[number]>(
      ORBITAL_SECTORS.map((s) => [s.key, s])
    )
    const buckets = new Map<string, ScoredBook[]>()

    for (const book of books) {
      const sk = resolveSectorKey(book.matched_tags)
      const rIdx = ringIndexForBook(book)
      const bKey = lens === "orbital" ? `${sk}:${rIdx}` : sk
      const list = buckets.get(bKey) ?? []
      list.push(book)
      buckets.set(bKey, list)
    }

    const raw: StarCoord[] = []
    for (const book of books) {
      const sk = resolveSectorKey(book.matched_tags)
      const sector = sectorByKey.get(sk) ?? ORBITAL_SECTORS[0]
      const rIdx = ringIndexForBook(book)
      const bKey = lens === "orbital" ? `${sk}:${rIdx}` : sk
      const siblings = buckets.get(bKey) ?? [book]
      const idx = siblings.findIndex((x) => x.id === book.id)
      const count = siblings.length

      let x = 0
      let y = 0

      if (lens === "orbital") {
        const spreadDeg = Math.min(34, Math.max(10, count * 9))
        const frac = count === 1 ? 0 : idx / (count - 1) - 0.5
        const jitterDeg = (hash01(`${book.id}:a`) - 0.5) * 6
        const angleRad = ((sector.angleDeg + frac * spreadDeg + jitterDeg) * Math.PI) / 180
        const baseR = RINGS[rIdx].r
        const radialOffset = (hash01(`${book.id}:r`) - 0.5) * 28
        const r = Math.max(92, baseR + radialOffset)
        x = Math.cos(angleRad) * r
        y = Math.sin(angleRad) * r
      } else {
        // Cluster lens: group tightly around each Subgenre Relic anchor at r=265
        const anchorRad = (sector.angleDeg * Math.PI) / 180
        const cx = Math.cos(anchorRad) * 265
        const cy = Math.sin(anchorRad) * 265
        const golden = Math.PI * (3 - Math.sqrt(5))
        const localAngle = idx * golden + hash01(`${book.id}:ca`) * 0.9
        const localR = count === 1 ? 0 : 28 + Math.sqrt(idx + 0.5) * 30
        x = cx + Math.cos(localAngle) * localR
        y = cy + Math.sin(localAngle) * localR
      }

      const { style } = getPrimarySubgenre(book.matched_tags)
      const scoreNorm = Math.max(0, Math.min(1, (book.match_score - 35) / 65))
      const radius = Math.round(8 + scoreNorm * 7)
      const isImminent =
        book.days_until_release !== null &&
        book.days_until_release >= 0 &&
        book.days_until_release <= 95
      const hasHonor = (book.honors?.length ?? 0) > 0
      const wonHonor = Boolean(book.honors?.some((h) => h.result === "won"))

      raw.push({
        book,
        x,
        y,
        sectorKey: sk,
        color: style.hex,
        radius,
        isImminent,
        hasHonor,
        wonHonor,
      })
    }

    // Fast pairwise repulsion so stars never stack on top of one another
    const minDist = 58
    for (let pass = 0; pass < 18; pass++) {
      for (let i = 0; i < raw.length; i++) {
        for (let j = i + 1; j < raw.length; j++) {
          const dx = raw[j].x - raw[i].x
          const dy = raw[j].y - raw[i].y
          const dist = Math.hypot(dx, dy) || 0.01
          if (dist < minDist) {
            const push = (minDist - dist) * 0.44
            const nx = dx / dist
            const ny = dy / dist
            raw[i].x -= nx * push
            raw[i].y -= ny * push
            raw[j].x += nx * push
            raw[j].y += ny * push
          }
        }
        // Keep safely inside the astrolabe and outside the central 3D Orrery hub
        const r = Math.hypot(raw[i].x, raw[i].y) || 0.01
        if (r < 92) {
          raw[i].x = (raw[i].x / r) * 92
          raw[i].y = (raw[i].y / r) * 92
        } else if (r > BEACON_R - 58) {
          raw[i].x = (raw[i].x / r) * (BEACON_R - 58)
          raw[i].y = (raw[i].y / r) * (BEACON_R - 58)
        }
      }
    }

    return raw
  }, [books, lens])

  // Headline star per sector so default resting view shows crisp, non-overlapping labels
  const sectorLeadIds = React.useMemo(() => {
    const best = new Map<string, StarCoord>()
    for (const s of stars) {
      const cur = best.get(s.sectorKey)
      const sPriority = (s.isImminent ? 200 : 0) + s.book.match_score
      const curPriority = cur ? (cur.isImminent ? 200 : 0) + cur.book.match_score : -1
      if (!cur || sPriority > curPriority) best.set(s.sectorKey, s)
    }
    return new Set([...best.values()].map((s) => s.book.id))
  }, [stars])

  // Top 4 soonest upcoming dated releases for 1-click quick navigation in the top-left HUD
  const upcomingQuick = React.useMemo(() => {
    return books
      .filter((b) => b.days_until_release !== null && b.days_until_release >= 0)
      .sort((a, b) => (a.days_until_release ?? 9999) - (b.days_until_release ?? 9999))
      .slice(0, 4)
  }, [books])

  const starById = React.useMemo(() => new Map(stars.map((s) => [s.book.id, s])), [stars])

  // Background ambient constellation filaments (in CLUSTER lens or shared-author links)
  const ambientFilaments = React.useMemo(() => {
    const lines: { key: string; x1: number; y1: number; x2: number; y2: number; color: string }[] = []
    if (stars.length > 60) return lines
    const vecs = stars.map((s) => bookVector(s.book, authors))
    for (let i = 0; i < stars.length; i++) {
      for (let j = i + 1; j < stars.length; j++) {
        const sameAuthor = stars[i].book.author_id === stars[j].book.author_id
        const sim = lens === "cluster" ? cosine(vecs[i], vecs[j]) : 0
        if (sameAuthor || (lens === "cluster" && sim >= 0.78)) {
          lines.push({
            key: `${stars[i].book.id}-${stars[j].book.id}`,
            x1: stars[i].x,
            y1: stars[i].y,
            x2: stars[j].x,
            y2: stars[j].y,
            color: stars[i].color,
          })
        }
      }
    }
    return lines
  }, [stars, authors, lens])

  // Active focus star (hovered takes priority, else locked dossier book)
  const focusBookId = hovered?.book.id ?? (dossierOpen ? selectedBookId : null)

  // Live glowing similarity filaments for the focused star
  const focusFilaments = React.useMemo(() => {
    if (!focusBookId) return []
    const src = starById.get(focusBookId)
    if (!src) return []
    const neighbors = nearestNeighbours(src.book, books, authors, 5)
    return neighbors
      .map((n) => {
        const target = starById.get(n.book.id)
        if (!target) return null
        return {
          key: `${src.book.id}->${target.book.id}`,
          x1: src.x,
          y1: src.y,
          x2: target.x,
          y2: target.y,
          color: target.color,
          similarity: n.similarity,
        }
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x))
  }, [focusBookId, starById, books, authors])

  const connectedIds = React.useMemo(() => {
    const set = new Set<string>()
    if (focusBookId) set.add(focusBookId)
    for (const f of focusFilaments) {
      const targetId = f.key.split("->")[1]
      if (targetId) set.add(targetId)
    }
    return set
  }, [focusBookId, focusFilaments])

  // Pointer drag pan handlers
  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("button")) return
    setDragging(true)
    dragOrigin.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y, moved: false }
    e.currentTarget.setPointerCapture(e.pointerId)
  }

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const orig = dragOrigin.current
    if (!orig) return
    const dx = e.clientX - orig.x
    const dy = e.clientY - orig.y
    if (Math.hypot(dx, dy) > 4) orig.moved = true
    setPan({
      x: Math.max(-420, Math.min(420, orig.px + dx)),
      y: Math.max(-360, Math.min(360, orig.py + dy)),
    })
  }

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const orig = dragOrigin.current
    dragOrigin.current = null
    setDragging(false)
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
    if (orig && !orig.moved && dossierOpen) {
      onDismissDossier()
    }
  }

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    e.preventDefault()
    const factor = e.deltaY > 0 ? 0.92 : 1.09
    setZoom((z) => Math.max(0.65, Math.min(2.2, Number((z * factor).toFixed(3)))))
  }

  const resetCamera = () => {
    setPan({ x: 0, y: 0 })
    setZoom(1)
    if (activeSector) onToggleSector(null)
  }

  // Active sector wedge geometry (45° slice)
  const activeSectorObj = activeSector
    ? ORBITAL_SECTORS.find((s) => s.key === activeSector) ?? null
    : null
  const activeSectorPath = React.useMemo(() => {
    if (!activeSectorObj) return null
    const a1 = ((activeSectorObj.angleDeg - 22.5) * Math.PI) / 180
    const a2 = ((activeSectorObj.angleDeg + 22.5) * Math.PI) / 180
    const r = BEACON_R - 14
    const x1 = Math.cos(a1) * r
    const y1 = Math.sin(a1) * r
    const x2 = Math.cos(a2) * r
    const y2 = Math.sin(a2) * r
    return `M 0 0 L ${x1.toFixed(1)} ${y1.toFixed(1)} A ${r} ${r} 0 0 1 ${x2.toFixed(1)} ${y2.toFixed(1)} Z`
  }, [activeSectorObj])

  // Hover card safe screen coordinates
  const hoverCardPos = React.useMemo(() => {
    if (!hovered) return null
    const cardW = 284
    const cardH = 136
    const preferRight = hovered.clientX + 24 + cardW < viewport.w - (dossierOpen ? 490 : 16)
    const left = preferRight
      ? hovered.clientX + 20
      : Math.max(16, hovered.clientX - cardW - 20)
    const top = Math.max(76, Math.min(viewport.h - cardH - 92, hovered.clientY - cardH / 2))
    return { left, top }
  }, [hovered, viewport, dossierOpen])

  return (
    <div
      ref={stageRef}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onWheel={handleWheel}
      className={`orbital-stage relative h-full w-full ${dragging ? "cursor-grabbing" : "cursor-grab"}`}
      aria-label="Perihelion Orbital Star Chart"
    >
      {/* Parallax deep space starfield layers */}
      <div
        aria-hidden="true"
        className="orbital-stars-far"
        style={{ transform: `translate3d(${(pan.x * 0.08).toFixed(1)}px, ${(pan.y * 0.08).toFixed(1)}px, 0)` }}
      />
      <div
        aria-hidden="true"
        className="orbital-stars-near"
        style={{ transform: `translate3d(${(pan.x * 0.18).toFixed(1)}px, ${(pan.y * 0.18).toFixed(1)}px, 0)` }}
      />

      {/* World-space camera layer */}
      <div
        className="orbital-world"
        data-dragging={dragging || undefined}
        style={{
          transform: `translate3d(${(pan.x + dossierShiftX).toFixed(1)}px, ${(pan.y - 6).toFixed(1)}px, 0) scale(${effectiveZoom.toFixed(4)})`,
        }}
      >
        {/* Slow radar sweep + fiery solar core glow */}
        <div aria-hidden="true" className="orbital-sweep" />
        <div aria-hidden="true" className="perihelion-core-halo" />

        {/* Astrolabe rings, sector dividers, degree ticks & constellation filaments SVG */}
        <svg
          viewBox="-520 -520 1040 1040"
          width={1040}
          height={1040}
          className="pointer-events-none absolute -top-[520px] -left-[520px] overflow-visible"
          aria-hidden="true"
        >
          <defs>
            <radialGradient id="sector-spotlight" cx="0" cy="0" r={BEACON_R} gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor={activeSectorObj ? getSubgenreStyle(activeSectorObj.key).hex : "#22d3ee"} stopOpacity="0.22" />
              <stop offset="70%" stopColor={activeSectorObj ? getSubgenreStyle(activeSectorObj.key).hex : "#22d3ee"} stopOpacity="0.06" />
              <stop offset="100%" stopColor={activeSectorObj ? getSubgenreStyle(activeSectorObj.key).hex : "#22d3ee"} stopOpacity="0" />
            </radialGradient>
          </defs>

          {/* Highlighted subgenre sector wedge */}
          {activeSectorPath && (
            <path
              d={activeSectorPath}
              fill="url(#sector-spotlight)"
              stroke={activeSectorObj ? getSubgenreStyle(activeSectorObj.key).hex : "#22d3ee"}
              strokeOpacity={0.35}
              strokeWidth={1}
            />
          )}

          {/* 8 subtle radial sector boundary lines */}
          {ORBITAL_SECTORS.map((s) => {
            const rad = ((s.angleDeg - 22.5) * Math.PI) / 180
            return (
              <line
                key={s.key}
                x1={Math.cos(rad) * 74}
                y1={Math.sin(rad) * 74}
                x2={Math.cos(rad) * (BEACON_R - 18)}
                y2={Math.sin(rad) * (BEACON_R - 18)}
                stroke="rgba(148, 174, 214, 0.1)"
                strokeWidth={1}
                strokeDasharray="2 6"
              />
            )
          })}

          {/* Outer astronomical brass astrolabe rim + 72 degree ticks */}
          <circle
            cx={0}
            cy={0}
            r={BEACON_R - 26}
            fill="none"
            stroke="rgba(212, 163, 89, 0.22)"
            strokeWidth={1}
          />
          {Array.from({ length: 72 }, (_, i) => {
            const deg = i * 5
            const rad = (deg * Math.PI) / 180
            const major = deg % 45 === 0
            const r1 = BEACON_R - 26
            const r2 = r1 - (major ? 10 : 4.5)
            return (
              <line
                key={deg}
                x1={Math.cos(rad) * r1}
                y1={Math.sin(rad) * r1}
                x2={Math.cos(rad) * r2}
                y2={Math.sin(rad) * r2}
                stroke={major ? "rgba(251, 191, 36, 0.48)" : "rgba(148, 174, 214, 0.18)"}
                strokeWidth={major ? 1.3 : 0.8}
              />
            )
          })}

          {/* Concentric orbital time horizon rings */}
          {RINGS.map((ring) => (
            <g key={ring.id} opacity={lens === "orbital" ? 1 : 0.25}>
              <circle
                cx={0}
                cy={0}
                r={ring.r}
                fill="none"
                stroke={ring.stroke}
                strokeWidth={ring.id === "perihelion" ? 1.4 : 1}
                strokeDasharray={ring.dash}
              />
              {lens === "orbital" && (
                <text
                  x={8}
                  y={-ring.r + 12}
                  fill={ring.id === "perihelion" ? "#fb923c" : "#8f9db6"}
                  fontSize="9"
                  fontFamily="var(--font-geist-mono), monospace"
                  letterSpacing="0.14em"
                  opacity={ring.id === "perihelion" ? 0.92 : 0.68}
                >
                  {ring.label}
                </text>
              )}
            </g>
          ))}

          {/* Ambient similarity / shared-author filaments */}
          {ambientFilaments.map((f) => (
            <line
              key={f.key}
              x1={f.x1}
              y1={f.y1}
              x2={f.x2}
              y2={f.y2}
              stroke={f.color}
              strokeOpacity={lens === "cluster" ? 0.24 : 0.16}
              strokeWidth={1}
              strokeDasharray={lens === "cluster" ? undefined : "3 4"}
            />
          ))}

          {/* Live glowing constellation filaments for hovered / locked star */}
          {focusFilaments.map((f) => (
            <g key={f.key}>
              <line
                x1={f.x1}
                y1={f.y1}
                x2={f.x2}
                y2={f.y2}
                stroke={f.color}
                strokeOpacity={0.28}
                strokeWidth={4}
              />
              <line
                x1={f.x1}
                y1={f.y1}
                x2={f.x2}
                y2={f.y2}
                stroke={f.color}
                strokeOpacity={0.92}
                strokeWidth={1.4}
              />
            </g>
          ))}
        </svg>

        {/* Central Fiery 3D Perihelion Orrery Core (click to recenter) */}
        <button
          type="button"
          onClick={resetCamera}
          title="Perihelion Core — click to recenter orbital bridge"
          className="group absolute top-0 left-0 z-20 -translate-x-1/2 -translate-y-1/2 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
        >
          <span className="neuro-socket relative flex size-[88px] items-center justify-center overflow-hidden rounded-full border-amber-400/50 p-1.5 shadow-[0_0_40px_rgba(249,115,22,0.45)] transition-transform duration-300 group-hover:scale-105">
            <SpriteAnimation
              src={spritePath("perihelion-emblem.webp")}
              alt="Perihelion 3D Orbital Orrery Core"
              frames={8}
              durationMs={1400}
              mode="loop"
              className="size-[74px] rounded-full"
            />
          </span>
          <span className="pointer-events-none absolute top-full left-1/2 mt-1.5 -translate-x-1/2 whitespace-nowrap rounded bg-black/75 px-1.5 py-0.5 font-mono text-[8.5px] tracking-[0.18em] text-amber-300/90 uppercase backdrop-blur-xs">
            PERIHELION CORE
          </span>
        </button>

        {/* 8 Clickable 3D Subgenre Relic Sector Beacons on the outer astrolabe rim */}
        {ORBITAL_SECTORS.map((s) => {
          const rad = (s.angleDeg * Math.PI) / 180
          const bx = Math.cos(rad) * BEACON_R
          const by = Math.sin(rad) * BEACON_R
          const style = getSubgenreStyle(s.key)
          const emblem = subgenreEmblemPath(s.key)
          const selected = activeSector === s.key
          const dimmed = Boolean(activeSector && !selected)
          const count = sectorCounts[s.key] ?? 0
          return (
            <div
              key={s.key}
              className="sector-beacon z-20"
              style={{
                transform: `translate(${bx.toFixed(1)}px, ${by.toFixed(1)}px) translate(-50%, -50%)`,
                opacity: dimmed ? 0.42 : 1,
              }}
            >
              <button
                type="button"
                data-selected={selected || undefined}
                onClick={() => onToggleSector(selected ? null : s.key)}
                style={{ "--sector-hex": style.hex } as React.CSSProperties}
                className="sector-beacon-btn"
                title={`Filter sector: ${s.label} (${count})`}
              >
                <span className="sector-beacon-socket">
                  {emblem && (
                    /* eslint-disable-next-line @next/next/no-img-element */
                    <img
                      src={emblem}
                      alt={s.label}
                      draggable={false}
                      className="size-full rounded-full object-contain"
                    />
                  )}
                  <span
                    className="absolute -right-1 -bottom-1 flex min-w-5 items-center justify-center rounded-full border border-slate-700/90 bg-[#080c15] px-1 font-mono text-[9px] font-semibold text-slate-200"
                    style={selected ? { borderColor: style.hex, color: style.hex } : undefined}
                  >
                    {count}
                  </span>
                </span>
                <span className="flex flex-col items-center leading-tight whitespace-nowrap">
                  <span className="font-mono text-[8px] tracking-[0.16em] text-slate-400">
                    {s.code}
                  </span>
                  <span
                    className="font-display text-[10.5px] font-semibold tracking-wider uppercase"
                    style={{ color: selected ? style.hex : "#dde5f2" }}
                  >
                    {s.label}
                  </span>
                </span>
              </button>
            </div>
          )
        })}

        {/* Celestial Book Nodes */}
        {stars.map((s) => {
          const isSelected = dossierOpen && selectedBookId === s.book.id
          const isHovered = hovered?.book.id === s.book.id
          const inSector = !activeSector || s.sectorKey === activeSector
          const isConnected = connectedIds.has(s.book.id)
          const dimmed =
            !inSector || (Boolean(focusBookId) && !isConnected && !isSelected && !isHovered)
          const showLabel =
            isSelected ||
            isHovered ||
            isConnected ||
            (inSector && (Boolean(activeSector) || zoom >= 1.25 || s.isImminent || sectorLeadIds.has(s.book.id)))
          const isBoosted = s.book.user_signal === "liked"
          const isRead = s.book.reading_status === "read"
          const isReading = s.book.reading_status === "reading"
          const diameter = s.radius * 2

          return (
            <div
              key={s.book.id}
              className="star-node-wrap"
              style={{
                transform: `translate(${s.x.toFixed(1)}px, ${s.y.toFixed(1)}px) translate(-50%, -50%)`,
                opacity: dimmed ? 0.22 : 1,
                zIndex: isSelected || isHovered ? 32 : isConnected ? 24 : 15,
              }}
            >
              <button
                type="button"
                data-active={isSelected || undefined}
                aria-label={`${s.book.title} by ${s.book.author}, match ${s.book.match_score}`}
                onClick={(e) => {
                  e.stopPropagation()
                  setHovered(null)
                  onSelectBook(s.book.id)
                }}
                onPointerEnter={(e) =>
                  setHovered({ book: s.book, clientX: e.clientX, clientY: e.clientY })
                }
                onPointerMove={(e) =>
                  setHovered({ book: s.book, clientX: e.clientX, clientY: e.clientY })
                }
                onPointerLeave={() => setHovered(null)}
                onFocus={(e) => {
                  const r = e.currentTarget.getBoundingClientRect()
                  setHovered({ book: s.book, clientX: r.left + r.width / 2, clientY: r.top })
                }}
                onBlur={() => setHovered(null)}
                className="star-node-btn"
                style={{ width: diameter + 14, height: diameter + 14 }}
              >
                {/* Lock-on dashed cyan reticle */}
                <span aria-hidden="true" className="star-lock-reticle" />

                {/* Imminent perihelion launch pulse */}
                {s.isImminent && <span aria-hidden="true" className="star-imminent-ring" />}

                {/* Star-lock Boost shockwave ripple */}
                {boostWave && boostWave.bookId === s.book.id && (
                  <span
                    key={boostWave.seq}
                    aria-hidden="true"
                    className="star-boost-shockwave"
                  />
                )}

                {/* Golden award halo */}
                {s.hasHonor && (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute rounded-full"
                    style={{
                      inset: -3,
                      border: s.wonHonor
                        ? "1.5px solid rgba(251, 191, 36, 0.9)"
                        : "1px dashed rgba(251, 191, 36, 0.65)",
                      boxShadow: s.wonHonor ? "0 0 10px rgba(251, 191, 36, 0.55)" : undefined,
                    }}
                  />
                )}

                {/* Luminous celestial star body */}
                <span
                  aria-hidden="true"
                  className="relative block rounded-full"
                  style={{
                    width: diameter,
                    height: diameter,
                    background: `radial-gradient(circle at 35% 32%, #ffffff 0%, ${s.color} 46%, rgba(4,6,11,0.9) 100%)`,
                    boxShadow: `0 0 ${isSelected || isHovered ? 24 : 14}px ${s.color}, 0 0 4px #ffffff`,
                    outline: isRead
                      ? "2px solid #34d399"
                      : isReading
                        ? "2px solid #22d3ee"
                        : isBoosted
                          ? "2px solid #fb923c"
                          : undefined,
                    outlineOffset: 2,
                  }}
                />
              </button>

              {/* Crisp single-line floating tactical callout label */}
              {showLabel && (
                <div className="pointer-events-none absolute top-full left-1/2 mt-1 -translate-x-1/2 text-center whitespace-nowrap">
                  <div className="max-w-[148px] truncate rounded bg-[#050811]/90 px-1.5 py-0.5 font-display text-[10.5px] font-semibold tracking-wide text-slate-100 shadow-[0_2px_10px_rgba(0,0,0,0.85)] backdrop-blur-xs">
                    {s.book.title}
                  </div>
                  <div className="font-mono text-[8.5px] tracking-wider text-slate-400">
                    {terseCountdown(s.book.days_until_release)} · {s.book.match_score}
                  </div>
                </div>
              )}
            </div>
          )
        })}
      </div>

      {/* Top-Left Compact Quick-Jump Upcoming Rail + Orbital Key */}
      <aside aria-label="Upcoming approaches and chart key" className="bridge-guide-hud">
        <div className="flex items-center justify-between border-b border-slate-800/80 px-3 py-2">
          <span className="font-display text-[10.5px] font-bold tracking-[0.14em] text-amber-300 uppercase">
            Next Approaches
          </span>
          <button
            type="button"
            onClick={() => setGuideOpen((o) => !o)}
            className="font-mono text-[9.5px] tracking-wider text-slate-400 uppercase hover:text-cyan-300"
          >
            {guideOpen ? "Hide" : "Show"}
          </button>
        </div>

        {guideOpen && (
          <div className="space-y-2.5 p-2.5">
            {upcomingQuick.length > 0 ? (
              <ul className="space-y-1">
                {upcomingQuick.map((b) => {
                  const st = getPrimarySubgenre(b.matched_tags).style
                  const active = dossierOpen && selectedBookId === b.id
                  return (
                    <li key={b.id}>
                      <button
                        type="button"
                        onClick={() => onSelectBook(b.id)}
                        className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left transition-colors ${
                          active
                            ? "border border-cyan-400/50 bg-cyan-500/15"
                            : "border border-transparent hover:border-slate-700/80 hover:bg-slate-800/60"
                        }`}
                      >
                        <span
                          className="size-2 shrink-0 rounded-full"
                          style={{
                            backgroundColor: st.hex,
                            boxShadow: `0 0 8px ${st.hex}`,
                          }}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-display text-[11px] font-semibold text-slate-100">
                            {b.title}
                          </span>
                          <span className="block truncate font-mono text-[9px] text-slate-400">
                            {b.author}
                          </span>
                        </span>
                        <span className="shrink-0 font-mono text-[9.5px] font-semibold text-amber-300">
                          {terseCountdown(b.days_until_release)}
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            ) : (
              <p className="px-1 font-mono text-[10px] text-slate-400">
                Switch filter to All or Upcoming to see dated approaches.
              </p>
            )}

            <div className="space-y-1 border-t border-slate-800/80 pt-2 font-mono text-[9.5px] text-slate-400">
              <div className="flex items-center justify-between">
                <span className="text-amber-300/90">● Inner ring</span>
                <span>Soonest releases</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-cyan-300/90">◉ Orb size</span>
                <span>Taste match score</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-200">⬡ Outer Relics</span>
                <span>Click to filter sector</span>
              </div>
            </div>
          </div>
        )}
      </aside>

      {/* Left-Bottom Micro Camera Telemetry & Zoom Controls */}
      <div className="pointer-events-auto fixed bottom-20 left-4 z-30 flex flex-col gap-1.5 sm:bottom-5">
        <div className="bridge-cluster flex flex-col gap-1">
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(2.2, Number((z * 1.18).toFixed(3))))}
            aria-label="Zoom in"
            className="flex size-7 items-center justify-center rounded text-slate-300 transition-colors hover:bg-slate-800/80 hover:text-cyan-300"
          >
            <PlusIcon className="size-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(0.65, Number((z * 0.85).toFixed(3))))}
            aria-label="Zoom out"
            className="flex size-7 items-center justify-center rounded text-slate-300 transition-colors hover:bg-slate-800/80 hover:text-cyan-300"
          >
            <MinusIcon className="size-3.5" />
          </button>
          <button
            type="button"
            onClick={resetCamera}
            aria-label="Reset orbital view"
            title="Reset camera & sector filter"
            className="flex size-7 items-center justify-center rounded text-slate-300 transition-colors hover:bg-slate-800/80 hover:text-amber-300"
          >
            <RotateCcwIcon className="size-3.5" />
          </button>
        </div>

        {/* Active Sector Pill when filtered */}
        {activeSectorObj && (
          <button
            type="button"
            onClick={() => onToggleSector(null)}
            className="inline-flex items-center gap-1.5 rounded border border-cyan-400/40 bg-[#080d18]/90 px-2.5 py-1 font-mono text-[10px] tracking-wider text-cyan-300 uppercase backdrop-blur-md hover:border-amber-400/60 hover:text-amber-200"
          >
            <CrosshairIcon className="size-3" />
            {activeSectorObj.label} ×
          </button>
        )}
      </div>

      {/* Live Holographic Hover Card */}
      {hovered && hoverCardPos && (
        <div
          className="holo-hover-card p-3"
          style={{ left: hoverCardPos.left, top: hoverCardPos.top }}
        >
          <div className="flex items-start gap-3">
            <div className="neuro-socket relative h-[84px] w-[58px] shrink-0 overflow-hidden rounded">
              {hovered.book.cover_url ? (
                /* eslint-disable-next-line @next/next/no-img-element */
                <img
                  src={hovered.book.cover_url}
                  alt=""
                  className="h-full w-full object-cover"
                />
              ) : (
                <SpriteAnimation
                  src={spritePath("cover-tba-3d-codex.webp")}
                  alt="Cover TBA scan"
                  frames={8}
                  durationMs={1350}
                  mode="loop"
                  className="h-full w-full"
                />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-1.5 font-mono text-[9.5px] tracking-wider uppercase">
                <span style={{ color: getPrimarySubgenre(hovered.book.matched_tags).style.hex }}>
                  {hovered.book.tier}
                </span>
                <span className="rounded border border-amber-400/35 bg-amber-500/15 px-1.5 py-0.5 font-semibold text-amber-300">
                  {hovered.book.match_score}
                </span>
              </div>
              <div className="font-display mt-1 line-clamp-2 text-sm leading-snug font-semibold text-white">
                {hovered.book.title}
              </div>
              <div className="mt-0.5 truncate text-xs text-slate-400">
                {hovered.book.author}
              </div>
              <div className="mt-2 flex items-center justify-between border-t border-slate-800/90 pt-1.5 font-mono text-[10px] text-cyan-300/90">
                <span>
                  {formatRelativeDate(hovered.book.days_until_release, hovered.book.release_date)}
                </span>
                <span className="text-slate-400">CLICK TO LOCK →</span>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
