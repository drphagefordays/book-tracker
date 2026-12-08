"use client"

import * as React from "react"
import type { TasteData } from "@/lib/types"
import { getSubgenreStyle } from "@/lib/subgenres"
import { useSpringValues } from "@/lib/use-spring-values"

interface TasteRadarProps {
  taste: TasteData
  compact?: boolean
  /** Weights to draw as a faint outline behind the shape (e.g. today's, during drift replay). */
  ghost?: Record<string, number>
}

export function TasteRadar({ taste, compact = false, ghost }: TasteRadarProps) {
  const [hoveredKey, setHoveredKey] = React.useState<string | null>(null)

  const axes = React.useMemo(() => {
    return Object.entries(taste.tag_weights ?? {}).slice(0, 8)
  }, [taste.tag_weights])

  const size = compact ? 220 : 260
  const cx = size / 2
  const cy = size / 2
  const maxR = compact ? 74 : 90
  const rings = [0.33, 0.66, 1]

  // Each vertex springs to its new weight, so calibration visibly reshapes
  // the silhouette instead of snapping.
  const targetNorms = axes.map(([, item]) =>
    Math.max(0.1, Math.min(1, Number(item.weight) / 2.0))
  )
  const norms = useSpringValues(targetNorms)

  const points = axes.map(([key, item], i) => {
    const angle = (Math.PI * 2 * i) / axes.length - Math.PI / 2
    const norm = Math.max(0.02, norms[i] ?? targetNorms[i])
    const r = norm * maxR
    const x = cx + Math.cos(angle) * r
    const y = cy + Math.sin(angle) * r
    const lx = cx + Math.cos(angle) * (maxR + 18)
    const ly = cy + Math.sin(angle) * (maxR + 18)
    const style = getSubgenreStyle(key)
    const shortLabel = item.label.split(" ")[0]
    return { key, item, x, y, lx, ly, angle, style, shortLabel }
  })

  const polygonStr = points
    .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
    .join(" ")

  const ghostStr = ghost
    ? axes
        .map(([key], i) => {
          const angle = (Math.PI * 2 * i) / axes.length - Math.PI / 2
          const r = Math.max(0.1, Math.min(1, (ghost[key] ?? 0) / 2.0)) * maxR
          return `${(cx + Math.cos(angle) * r).toFixed(1)},${(cy + Math.sin(angle) * r).toFixed(1)}`
        })
        .join(" ")
    : null

  const activeAxis = points.find((p) => p.key === hoveredKey)

  return (
    <div className="flex flex-col items-center">
      <svg
        viewBox={`0 0 ${size} ${size}`}
        className="w-full max-w-[260px] overflow-visible"
        role="img"
        aria-label="Sci-fi taste radar chart"
      >
        {rings.map((ratio) => (
          <circle
            key={ratio}
            cx={cx}
            cy={cy}
            r={maxR * ratio}
            fill="none"
            className="stroke-neutral-200 dark:stroke-neutral-800"
            strokeWidth={1}
            strokeDasharray={ratio < 1 ? "2 3" : undefined}
          />
        ))}

        {points.map((p) => (
          <line
            key={`axis-${p.key}`}
            x1={cx}
            y1={cy}
            x2={cx + Math.cos(p.angle) * maxR}
            y2={cy + Math.sin(p.angle) * maxR}
            className="stroke-neutral-200 dark:stroke-neutral-800"
            strokeWidth={1}
          />
        ))}

        {ghostStr && (
          <polygon
            points={ghostStr}
            fill="none"
            stroke="currentColor"
            strokeWidth={1}
            strokeDasharray="3 3"
            className="text-neutral-400 dark:text-neutral-500"
            aria-hidden="true"
          />
        )}

        <polygon
          points={polygonStr}
          fill="rgba(99, 102, 241, 0.16)"
          stroke="#6366f1"
          strokeWidth={1.75}
          strokeLinejoin="round"
          className="radar-shape"
        />

        {/* A satellite orbits the silhouette's outer ring. */}
        <g className="radar-orbit" style={{ transformOrigin: `${cx}px ${cy}px` }} aria-hidden="true">
          <circle cx={cx} cy={cy - maxR - 6} r={2.5} className="radar-satellite" />
        </g>

        {points.map((p) => (
          <g
            key={`node-${p.key}`}
            onMouseEnter={() => setHoveredKey(p.key)}
            onMouseLeave={() => setHoveredKey(null)}
            className="cursor-pointer"
          >
            <circle
              cx={p.x}
              cy={p.y}
              r={hoveredKey === p.key ? 5 : 3.5}
              fill={p.style.hex}
              className="radar-node"
              style={{ filter: `drop-shadow(0 0 3px ${p.style.hex})` }}
            />
            <text
              x={p.lx}
              y={p.ly}
              textAnchor="middle"
              dominantBaseline="middle"
              className="fill-neutral-500 font-mono text-[9px] dark:fill-neutral-400"
            >
              {p.shortLabel}
            </text>
          </g>
        ))}
      </svg>

      <div className="mt-1 min-h-4 text-center font-mono text-[11px] text-neutral-500">
        {activeAxis
          ? `${activeAxis.item.label}: ${Number(activeAxis.item.weight).toFixed(2)}×`
          : "Hover any vertex to inspect weight"}
      </div>
    </div>
  )
}
