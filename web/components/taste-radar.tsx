"use client"

import * as React from "react"
import type { TasteData } from "@/lib/types"
import type { ThemeAxis } from "@/lib/themes"
import { resolveThemeStyle } from "@/lib/themes"
import { useSpringValues } from "@/lib/use-spring-values"

interface TasteRadarProps {
  taste: TasteData
  compact?: boolean
  /**
   * The model's theme distribution (themeDistribution, plan F6/I10): parents
   * with weight ± sd, children, frontier flags. Without it the radar falls back
   * to the first 8 taste.tag_weights entries (no band, no children).
   */
  axes?: ThemeAxis[]
  /** Weights by axis key to draw as a faint outline behind the shape (e.g. today's, during drift replay). */
  ghost?: Record<string, number>
}

/** Slider scale 0.2–2.0 → radius fraction (same mapping as before: weight / 2). */
const norm = (w: number) => Math.max(0.1, Math.min(1, w / 2.0))

function fallbackAxes(taste: TasteData): ThemeAxis[] {
  return Object.entries(taste.tag_weights ?? {})
    .slice(0, 8)
    .map(([key, item]) => ({
      key,
      label: item.label,
      kind: "parent" as const,
      feature: "tag" as const,
      parent: null,
      weight: Number(item.weight),
      sd: 0,
      support: 0,
      rated: 0,
      score: 0,
      frontier: false,
      children: [],
    }))
}

function describeAxis(a: ThemeAxis): string {
  const parts = [`${a.label}: ${a.weight.toFixed(2)}×`]
  if (a.sd > 0) parts[0] += ` ± ${a.sd.toFixed(2)}`
  if (a.support > 0) parts.push(`${a.support} book${a.support === 1 ? "" : "s"}, ${a.rated} rated`)
  if (a.frontier && a.support > 0) parts.push("frontier")
  return parts.join(" · ")
}

export function TasteRadar({ taste, compact = false, axes: axesProp, ghost }: TasteRadarProps) {
  const [activeKey, setActiveKey] = React.useState<string | null>(null)

  const axes = React.useMemo(() => axesProp ?? fallbackAxes(taste), [axesProp, taste])
  const withBand = Boolean(axesProp)

  const size = compact ? 220 : 260
  const cx = size / 2
  const cy = size / 2
  const maxR = compact ? 74 : 90
  const rings = [0.33, 0.66, 1]

  // Each vertex (and its ± sd band) springs to its new value, so calibration
  // visibly reshapes the silhouette instead of snapping. The spring settles
  // once per change; with reduced motion the targets are used as they are.
  const targets = axes.flatMap((a) => [norm(a.weight), norm(a.weight - a.sd), norm(a.weight + a.sd)])
  const sprung = useSpringValues(targets)
  const at = (i: number, j: number) => Math.max(0.02, sprung[i * 3 + j] ?? targets[i * 3 + j])

  const angleOf = (i: number) => (Math.PI * 2 * i) / Math.max(1, axes.length) - Math.PI / 2
  const pt = (angle: number, f: number) => [cx + Math.cos(angle) * f * maxR, cy + Math.sin(angle) * f * maxR] as const
  const fmt = (p: readonly [number, number]) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`

  const points = axes.map((a, i) => {
    const angle = angleOf(i)
    const [x, y] = pt(angle, at(i, 0))
    const lx = cx + Math.cos(angle) * (maxR + 18)
    const ly = cy + Math.sin(angle) * (maxR + 18)
    const style = resolveThemeStyle(a.key)
    const shortLabel = a.label.split(" ")[0]
    return { axis: a, i, x, y, lx, ly, angle, style, shortLabel }
  })

  const polygonStr = points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ")

  // ± sd band: the ring between the low and high polygons (even-odd fill).
  const bandPath =
    withBand && axes.some((a) => a.sd > 0)
      ? `M${axes.map((_, i) => fmt(pt(angleOf(i), at(i, 2)))).join("L")}Z` +
        `M${axes.map((_, i) => fmt(pt(angleOf(i), at(i, 1)))).join("L")}Z`
      : null

  const ghostStr = ghost
    ? axes.map((a, i) => fmt(pt(angleOf(i), norm(ghost[a.key] ?? a.weight)))).join(" ")
    : null

  const active = points.find((p) => p.axis.key === activeKey)
  const anyFrontier = withBand && axes.some((a) => a.frontier && a.support > 0)

  return (
    <div className="flex flex-col items-center">
      <svg
        viewBox={`0 0 ${size} ${size}`}
        className="w-full max-w-[260px] overflow-visible"
        role="group"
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
            key={`axis-${p.axis.key}`}
            x1={cx}
            y1={cy}
            x2={cx + Math.cos(p.angle) * maxR}
            y2={cy + Math.sin(p.angle) * maxR}
            className="stroke-neutral-200 dark:stroke-neutral-800"
            strokeWidth={1}
            // Frontier spokes (little evidence yet) are dashed.
            strokeDasharray={withBand && p.axis.frontier ? "1.5 3" : undefined}
          />
        ))}

        {bandPath && (
          <path
            d={bandPath}
            fillRule="evenodd"
            fill="rgba(99, 102, 241, 0.09)"
            stroke="none"
            className="radar-band"
            aria-hidden="true"
          />
        )}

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

        {/* Children of the inspected axis sit on its spoke at their own weight. */}
        {active &&
          active.axis.children.map((c) => {
            const [x, y] = pt(active.angle, norm(c.weight))
            const st = resolveThemeStyle(c.key)
            return (
              <circle
                key={`child-${c.key}`}
                cx={x}
                cy={y}
                r={2.5}
                fill="none"
                stroke={st.hex}
                strokeWidth={1.25}
                aria-hidden="true"
              />
            )
          })}

        {points.map((p) => {
          const frontier = withBand && p.axis.frontier
          const isActive = activeKey === p.axis.key
          return (
            <g
              key={`node-${p.axis.key}`}
              tabIndex={0}
              role="img"
              aria-label={
                describeAxis(p.axis) +
                (p.axis.children.length ? `; includes ${p.axis.children.map((c) => c.label).join(", ")}` : "")
              }
              onMouseEnter={() => setActiveKey(p.axis.key)}
              onMouseLeave={() => setActiveKey(null)}
              onFocus={() => setActiveKey(p.axis.key)}
              onBlur={() => setActiveKey(null)}
              className="radar-axis cursor-pointer outline-none"
            >
              {/* Larger invisible hit target. */}
              <circle cx={p.x} cy={p.y} r={9} fill="transparent" />
              <circle
                cx={p.x}
                cy={p.y}
                r={isActive ? 5 : 3.5}
                // Frontier axes: hollow node (the estimate is mostly prior).
                fill={frontier ? "var(--ui-background, #050811)" : p.style.hex}
                stroke={frontier ? p.style.hex : undefined}
                strokeWidth={frontier ? 1.5 : undefined}
                className="radar-node"
                style={{ filter: `drop-shadow(0 0 3px ${p.style.hex})` }}
              />
              <text
                x={p.lx}
                y={p.ly}
                textAnchor="middle"
                dominantBaseline="middle"
                className={`font-mono text-[9px] ${
                  isActive ? "fill-neutral-800 dark:fill-neutral-100" : "fill-neutral-500 dark:fill-neutral-400"
                }`}
              >
                {p.shortLabel}
                {p.axis.children.length > 0 ? ` +${p.axis.children.length}` : ""}
              </text>
            </g>
          )
        })}
      </svg>

      <div className="mt-1 min-h-4 text-center font-mono text-[11px] text-neutral-500" aria-live="polite">
        {active ? describeAxis(active.axis) : "Hover or focus a vertex to inspect it"}
      </div>
      {withBand && (
        <div className="min-h-4 max-w-[260px] text-center font-mono text-[10px] leading-snug text-neutral-500">
          {active && active.axis.children.length > 0 ? (
            <span>
              {active.axis.children.map((c) => `↳ ${c.label} ${c.weight.toFixed(2)}×±${c.sd.toFixed(2)}`).join("  ")}
            </span>
          ) : (
            <span>
              Band = ± 1 sd
              {anyFrontier ? " · hollow, dashed = frontier (< 3 rated)" : ""}
            </span>
          )}
        </div>
      )}
    </div>
  )
}
