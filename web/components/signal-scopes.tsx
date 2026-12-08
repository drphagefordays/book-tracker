"use client"

import * as React from "react"
import { Button } from "@ui-sdk/react/button"
import { LibraryIcon, RadarIcon } from "lucide-react"
import type { EmergenceCluster, EmergenceReport, EmergenceStatus } from "@/lib/emergence"
import { MIN_SUPPORT, Q_THRESHOLD } from "@/lib/emergence"
import type { ImprintFingerprint } from "@/lib/imprints"
import { MAX_BOOST, PRIOR_STRENGTH } from "@/lib/imprints"
import { getSubgenreStyle } from "@/lib/subgenres"
import type { BookRecord, TasteData } from "@/lib/types"

const STATUS_LABEL: Record<EmergenceStatus, string> = {
  emerging: "Emerging",
  rising: "Rising · weak evidence",
  steady: "Steady",
  fading: "Fading",
}

function tagLabel(taste: TasteData, tag: string): string {
  return (
    taste.tag_weights?.[tag]?.label ??
    tag.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())
  )
}

function clusterLabel(taste: TasteData, c: EmergenceCluster): string {
  return c.tags.map((t) => tagLabel(taste, t)).join(" × ")
}

/* ------------------------------------------------------------------ */
/* Subgenre emergence radar                                            */
/* ------------------------------------------------------------------ */

interface EmergenceRadarProps {
  report: EmergenceReport | null
  taste: TasteData
  books: BookRecord[]
  onOpenBook: (bookId: string) => void
}

/** log2(lift) mapped so lift ½ sits at the core, 1 on the baseline ring, 4 at the rim. */
function liftToRadius(lift: number, maxR: number): number {
  const l = Math.log2(Math.max(0.5, Math.min(4, lift)))
  return ((l + 1) / 3) * maxR
}

export function EmergenceRadar({ report, taste, books, onOpenBook }: EmergenceRadarProps) {
  const blips = React.useMemo(() => {
    if (!report) return []
    return report.clusters
      .filter((c) => c.upcoming >= 2 && c.status !== "fading")
      .slice(0, 8)
  }, [report])
  const [activeKey, setActiveKey] = React.useState<string | null>(null)
  const active = blips.find((b) => b.key === activeKey) ?? blips[0] ?? null

  const size = 220
  const cx = size / 2
  const cy = size / 2
  const maxR = 92
  const baselineR = liftToRadius(1, maxR)

  const placed = blips.map((c, i) => {
    // Spread blips round the dial; the sweep reaches each in turn.
    // Offset half a step so the ring labels at 12 o'clock stay clear.
    const turn = blips.length > 0 ? (i + 0.5) / blips.length : 0
    const angle = turn * Math.PI * 2 - Math.PI / 2
    const r = liftToRadius(c.lift, maxR)
    const a = getSubgenreStyle(c.tags[0])
    const b = getSubgenreStyle(c.tags[1] ?? c.tags[0])
    return {
      c,
      turn,
      x: cx + Math.cos(angle) * r,
      y: cy + Math.sin(angle) * r,
      size: 3 + Math.min(5, c.upcoming),
      fill: a.hex,
      stroke: b.hex,
    }
  })

  const emerging = report?.clusters.filter((c) => c.status === "emerging").length ?? 0

  return (
    <section className="hull scope-card rounded-xl border border-neutral-200 bg-neutral-50/50 p-5 dark:border-neutral-800 dark:bg-neutral-900/30">
      <header className="mb-3 flex items-start justify-between gap-3">
        <div>
          <h3 className="flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-wider text-neutral-500">
            <RadarIcon className="size-3.5" aria-hidden="true" />
            Emergence Radar
          </h3>
          <p className="mt-0.5 text-xs text-neutral-600 dark:text-neutral-400">
            Subgenres and pairings taking a bigger share of upcoming books than
            of the last year&apos;s releases.
          </p>
        </div>
        {report && (
          <span className="shrink-0 rounded-full border border-neutral-200 px-2 py-0.5 font-mono text-[10px] text-neutral-500 dark:border-neutral-800">
            {report.nUpcoming} ahead · {report.nBaseline} recent
          </span>
        )}
      </header>

      {!report || blips.length === 0 ? (
        <p className="py-6 text-center font-mono text-[11px] text-neutral-500">
          Not enough upcoming books to read a trend yet.
        </p>
      ) : (
        <div className="grid grid-cols-1 items-center gap-4 sm:grid-cols-[220px_1fr]">
          <svg
            viewBox={`0 0 ${size} ${size}`}
            className="emergence-scope mx-auto w-full max-w-[220px] overflow-visible"
            role="img"
            aria-label="Emergence radar: distance from the centre shows how much a subgenre's share of upcoming releases has grown"
          >
            <defs>
              <radialGradient id="scope-sweep-grad" cx="0" cy="0" r="1">
                <stop offset="0%" stopColor="var(--neon-cyan, #06b6d4)" stopOpacity="0.35" />
                <stop offset="100%" stopColor="var(--neon-cyan, #06b6d4)" stopOpacity="0" />
              </radialGradient>
            </defs>
            {[0.5, 2, 4].map((lift) => (
              <circle
                key={lift}
                cx={cx}
                cy={cy}
                r={liftToRadius(lift, maxR)}
                fill="none"
                className="stroke-neutral-200 dark:stroke-neutral-800"
                strokeDasharray="2 3"
              />
            ))}
            {/* Lift 1: the baseline orbit. Inside it a cluster is shrinking. */}
            <circle cx={cx} cy={cy} r={baselineR} fill="none" className="scope-baseline" strokeWidth={1.25} />
            <text x={cx + 3} y={cy - baselineR - 3} className="fill-neutral-500 font-mono text-[8px]">
              baseline
            </text>
            <text x={cx + 3} y={cy - maxR - 3} className="fill-neutral-500 font-mono text-[8px]">
              4× share
            </text>
            <line x1={cx - maxR} y1={cy} x2={cx + maxR} y2={cy} className="stroke-neutral-200 dark:stroke-neutral-800" />
            <line x1={cx} y1={cy - maxR} x2={cx} y2={cy + maxR} className="stroke-neutral-200 dark:stroke-neutral-800" />

            {/* One sweep per visit; blips light as it passes them. */}
            <g className="scope-sweep" style={{ transformOrigin: `${cx}px ${cy}px` }} aria-hidden="true">
              <path
                d={`M ${cx} ${cy} L ${cx} ${cy - maxR} A ${maxR} ${maxR} 0 0 1 ${cx + maxR * Math.sin(Math.PI / 5)} ${cy - maxR * Math.cos(Math.PI / 5)} Z`}
                fill="url(#scope-sweep-grad)"
                transform={`rotate(-36 ${cx} ${cy})`}
              />
            </g>

            {placed.map((p) => {
              const isActive = active?.key === p.c.key
              return (
                <g
                  key={p.c.key}
                  className="scope-blip cursor-pointer"
                  data-status={p.c.status}
                  data-active={isActive || undefined}
                  style={{ "--turn": p.turn } as React.CSSProperties}
                  onMouseEnter={() => setActiveKey(p.c.key)}
                  onClick={() => setActiveKey(p.c.key)}
                >
                  {p.c.status === "emerging" && (
                    <circle cx={p.x} cy={p.y} r={p.size + 4} fill="none" stroke={p.fill} className="scope-ping" />
                  )}
                  <circle
                    cx={p.x}
                    cy={p.y}
                    r={isActive ? p.size + 1.5 : p.size}
                    fill={p.fill}
                    stroke={p.stroke}
                    strokeWidth={p.c.tags.length > 1 ? 2 : 0}
                    style={{ filter: `drop-shadow(0 0 ${isActive ? 6 : 3}px ${p.fill})` }}
                  />
                </g>
              )
            })}
          </svg>

          <div className="min-w-0 space-y-1.5">
            <ul className="space-y-1" aria-label="Clusters on the radar">
              {blips.slice(0, 5).map((c) => (
                <li key={c.key}>
                  <button
                    type="button"
                    className="scope-row flex w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-xs"
                    data-active={active?.key === c.key || undefined}
                    data-status={c.status}
                    onMouseEnter={() => setActiveKey(c.key)}
                    onFocus={() => setActiveKey(c.key)}
                    onClick={() => setActiveKey(c.key)}
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      {c.tags.map((t) => (
                        <span
                          key={t}
                          className="size-1.5 shrink-0 rounded-full"
                          style={{ backgroundColor: getSubgenreStyle(t).hex }}
                        />
                      ))}
                      <span className="truncate">{clusterLabel(taste, c)}</span>
                    </span>
                    <span className="shrink-0 font-mono text-[10px] text-neutral-500">
                      {c.lift.toFixed(2)}×
                    </span>
                  </button>
                </li>
              ))}
            </ul>

            {active && (
              <div className="scope-readout rounded-md border border-neutral-200 p-2.5 dark:border-neutral-800" aria-live="polite">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-xs font-medium">{clusterLabel(taste, active)}</span>
                  <span className="scope-status shrink-0 font-mono text-[10px] uppercase" data-status={active.status}>
                    {STATUS_LABEL[active.status]}
                  </span>
                </div>
                <p className="mt-1 font-mono text-[10px] leading-relaxed text-neutral-500">
                  {active.upcoming} of {active.nUpcoming} upcoming vs {active.baseline} of{" "}
                  {active.nBaseline} recent · share {Math.round(active.shareBaseline * 100)}% →{" "}
                  {Math.round(active.shareUpcoming * 100)}%
                  {active.q !== null ? ` · q = ${active.q.toFixed(2)}` : " · too few books to test"}
                  {active.cooccurrence !== undefined &&
                    ` · pairs up ${active.cooccurrence.toFixed(2)}× chance`}
                </p>
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {active.bookIds.map((id) => {
                    const b = books.find((x) => x.id === id)
                    if (!b) return null
                    return (
                      <button
                        key={id}
                        type="button"
                        className="rounded border border-neutral-200 px-1.5 py-0.5 text-[10px] hover:border-[var(--neon-cyan)] dark:border-neutral-800"
                        onClick={() => onOpenBook(id)}
                      >
                        {b.title}
                      </button>
                    )
                  })}
                </div>
              </div>
            )}

            <p className="text-[10px] leading-relaxed text-neutral-500">
              {emerging > 0
                ? `${emerging} cluster${emerging === 1 ? "" : "s"} pass the test. `
                : "Nothing passes the test yet. "}
              Emerging needs {MIN_SUPPORT}+ upcoming books, 1.5× the share and a
              Fisher test at false-discovery rate {Q_THRESHOLD} (Benjamini–Hochberg).
              Shares are shrunk towards the overall rate, and the radar only sees
              books the scanner tracks.
            </p>
          </div>
        </div>
      )}
    </section>
  )
}

/* ------------------------------------------------------------------ */
/* Imprint fingerprints                                                */
/* ------------------------------------------------------------------ */

interface ImprintFingerprintsProps {
  fingerprints: ImprintFingerprint[]
}

/** Map a value in [−1, 1] onto 0–100% of the track. */
function pct(v: number): string {
  return `${((Math.max(-1, Math.min(1, v)) + 1) / 2) * 100}%`
}

export function ImprintFingerprints({ fingerprints }: ImprintFingerprintsProps) {
  const [showAll, setShowAll] = React.useState(false)
  const ranked = React.useMemo(
    () => [...fingerprints].sort((a, b) => Math.abs(b.boost) - Math.abs(a.boost) || b.weight - a.weight),
    [fingerprints]
  )
  const rows = showAll ? ranked : ranked.slice(0, 6)
  const anyExplicit = fingerprints.some((f) => f.evidence.some((e) => e.kind !== "content"))

  return (
    <section className="hull scope-card rounded-xl border border-neutral-200 bg-neutral-50/50 p-5 dark:border-neutral-800 dark:bg-neutral-900/30">
      <header className="mb-3">
        <h3 className="flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-wider text-neutral-500">
          <LibraryIcon className="size-3.5" aria-hidden="true" />
          Imprint Fingerprints
        </h3>
        <p className="mt-0.5 text-xs text-neutral-600 dark:text-neutral-400">
          How well each imprint&apos;s list fits you, pulled towards neutral
          until the evidence piles up. Their new books get up to ±{MAX_BOOST} points.
        </p>
      </header>

      {rows.length === 0 ? (
        <p className="py-4 text-center font-mono text-[11px] text-neutral-500">No imprints on the radar yet.</p>
      ) : (
        <ul className="space-y-2.5" aria-label="Imprint fingerprints">
          {rows.map((f, i) => {
            const rated = f.ratedBooks > 0
            const tone = f.boost > 0.05 ? "up" : f.boost < -0.05 ? "down" : "flat"
            return (
              <li
                key={f.key}
                className="imprint-row"
                data-tone={tone}
                style={{ "--i": i } as React.CSSProperties}
                title={`Raw ${f.rawMean.toFixed(2)} from ${f.weight} weighted observations, shrunk with a neutral prior worth ${PRIOR_STRENGTH}. 80% interval ${f.lo80.toFixed(2)} to ${f.hi80.toFixed(2)}.`}
              >
                <div className="flex items-baseline justify-between gap-2 text-xs">
                  <span className="truncate font-medium">{f.name}</span>
                  <span className="shrink-0 font-mono text-[10px] text-neutral-500">
                    {f.books} book{f.books === 1 ? "" : "s"}
                    {rated ? ` · ${f.ratedBooks} rated` : ""} ·{" "}
                    <span className="imprint-boost">
                      {f.boost > 0 ? "+" : ""}
                      {f.boost.toFixed(1)} pts
                    </span>
                  </span>
                </div>
                <div
                  className="imprint-track relative mt-1 h-2.5"
                  role="img"
                  aria-label={`${f.name}: fit ${f.mean.toFixed(2)} on a scale from −1 to 1, 80% interval ${f.lo80.toFixed(2)} to ${f.hi80.toFixed(2)}`}
                  style={
                    {
                      "--raw": pct(f.rawMean),
                      "--post": pct(f.mean),
                    } as React.CSSProperties
                  }
                >
                  <span className="imprint-axis" />
                  <span
                    className="imprint-interval"
                    style={{ left: pct(f.lo80), width: `calc(${pct(f.hi80)} - ${pct(f.lo80)})` }}
                  />
                  <span className="imprint-raw" />
                  <span className="imprint-dot" />
                </div>
              </li>
            )
          })}
        </ul>
      )}

      <div className="mt-3 flex items-center justify-between gap-2">
        <p className="text-[10px] leading-relaxed text-neutral-500">
          ◇ raw average · ● after shrinkage · bar = 80% interval.{" "}
          {anyExplicit
            ? "Ratings count most, then Boost/Dismiss, then content match."
            : "No ratings or Boosts on these imprints yet, so only weak content match is shaping them."}
        </p>
        {ranked.length > 6 && (
          <Button data-variant="ghost" className="h-7 shrink-0 px-2 text-xs" onClick={() => setShowAll((s) => !s)}>
            <span>{showAll ? "Fewer" : `All ${ranked.length}`}</span>
          </Button>
        )}
      </div>
    </section>
  )
}
