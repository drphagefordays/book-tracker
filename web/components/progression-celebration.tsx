"use client"

import * as React from "react"
import {
  Drawer,
  DrawerBackdrop,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
} from "@ui-sdk/react/drawer"
import {
  CheckCircle2Icon,
  CompassIcon,
  LockIcon,
  OrbitIcon,
  PlayIcon,
  RadarIcon,
  SparklesIcon,
  TrophyIcon,
  XIcon,
} from "lucide-react"
import {
  type OrbitalRank,
  type PerihelionAnimationKind,
  type ProgressionCelebrationEvent,
  type ProgressionSummary,
} from "@/lib/progression"
import { patchSrcById } from "@/lib/assets"
import { usePrefersReducedMotion } from "@/lib/use-reduced-motion"
import { DecodedText } from "./decoded-text"

export interface TelemetryCelebrationPayload {
  id: number
  title: string
  subtitle: string
  badgeLabel: string
  accentHex: string
  animation: PerihelionAnimationKind
  points: number
  pointDelta?: number
}

export function eventToCelebrationPayload(
  ev: ProgressionCelebrationEvent,
  seq: number
): TelemetryCelebrationPayload | null {
  if (ev.rankUp) {
    return {
      id: seq,
      title: ev.rankUp.title,
      subtitle: ev.rankUp.motto,
      badgeLabel: `Rank ${ev.rankUp.index + 1} Promotion · ${ev.rankUp.animationLabel}`,
      accentHex: ev.rankUp.accentHex,
      animation: ev.rankUp.animation === "none" ? "sonar-ping" : ev.rankUp.animation,
      points: ev.totalPoints,
      pointDelta: ev.pointDelta,
    }
  }
  if (ev.milestoneBanner) {
    return {
      id: seq,
      title: ev.milestoneBanner.title,
      subtitle: ev.milestoneBanner.subtitle,
      badgeLabel: "Orbital Commendation",
      accentHex: "#22d3ee",
      animation: ev.milestoneBanner.animation,
      points: ev.totalPoints,
      pointDelta: ev.pointDelta,
    }
  }
  if (ev.hundredStepCrossed) {
    return {
      id: seq,
      title: `${ev.hundredStepCrossed.toLocaleString()} Telemetry Milestone`,
      subtitle: "Signal calibration deepened across your orbital bridge.",
      badgeLabel: "Threshold Reached",
      accentHex: "#38bdf8",
      animation: "sonar-ping",
      points: ev.totalPoints,
      pointDelta: ev.pointDelta,
    }
  }
  return null
}

function HyperdriveCanvas({ accentHex, active }: { accentHex: string; active: boolean }) {
  const canvasRef = React.useRef<HTMLCanvasElement>(null)
  React.useEffect(() => {
    if (!active) return
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext("2d")
    if (!ctx) return

    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const w = window.innerWidth
    const h = window.innerHeight
    canvas.width = Math.floor(w * dpr)
    canvas.height = Math.floor(h * dpr)
    ctx.scale(dpr, dpr)

    const cx = w / 2
    const cy = h / 2
    const stars = Array.from({ length: 78 }, (_, i) => {
      const angle = (i / 78) * Math.PI * 2 + (i % 7) * 0.13
      return {
        angle,
        dist: 24 + (i * 19) % 160,
        speed: 14 + (i % 9) * 3.2,
        len: 18 + (i % 6) * 14,
        warm: i % 3 === 0,
      }
    })

    let raf = 0
    const start = performance.now()
    const duration = 2100

    const draw = (now: number) => {
      const elapsed = now - start
      const t = Math.min(1, elapsed / duration)
      ctx.clearRect(0, 0, w, h)
      const fade = t < 0.18 ? t / 0.18 : 1 - (t - 0.18) / 0.82

      for (const s of stars) {
        const d1 = s.dist + elapsed * 0.045 * s.speed
        const d0 = Math.max(8, d1 - s.len * (0.6 + t * 1.4))
        const x0 = cx + Math.cos(s.angle) * d0
        const y0 = cy + Math.sin(s.angle) * d0
        const x1 = cx + Math.cos(s.angle) * d1
        const y1 = cy + Math.sin(s.angle) * d1
        ctx.beginPath()
        ctx.moveTo(x0, y0)
        ctx.lineTo(x1, y1)
        ctx.strokeStyle = s.warm ? accentHex : "#38bdf8"
        ctx.globalAlpha = Math.max(0, fade * 0.72)
        ctx.lineWidth = s.warm ? 2 : 1.3
        ctx.lineCap = "round"
        ctx.stroke()
      }
      ctx.globalAlpha = 1
      if (t < 1) raf = requestAnimationFrame(draw)
    }

    raf = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(raf)
  }, [accentHex, active])

  return <canvas ref={canvasRef} aria-hidden="true" className="fixed inset-0 h-full w-full" />
}

export function TelemetryCelebrationOverlay({
  celebration,
  onDismiss,
  onOpenRankDrawer,
}: {
  celebration: TelemetryCelebrationPayload | null
  onDismiss: () => void
  onOpenRankDrawer: () => void
}) {
  const reducedMotion = usePrefersReducedMotion()

  React.useEffect(() => {
    if (!celebration) return
    const timer = window.setTimeout(onDismiss, 4400)
    return () => window.clearTimeout(timer)
  }, [celebration, onDismiss])

  if (!celebration) return null
  const anim = celebration.animation

  return (
    <div
      key={celebration.id}
      className="pointer-events-none fixed inset-0 z-95 flex items-start justify-center overflow-hidden pt-20"
      aria-live="polite"
      role="status"
    >
      {/* Full-viewport bespoke animation stage (respects prefers-reduced-motion) */}
      {!reducedMotion && (
        <div aria-hidden="true" className="pointer-events-none fixed inset-0 overflow-hidden">
          {(anim === "sonar-ping" || anim === "plasma-shockwave" || anim === "supernova-alignment") && (
            <div className="absolute inset-0 flex items-center justify-center">
              <span
                className="peri-rank-ring peri-rank-ring-1"
                style={{ borderColor: celebration.accentHex }}
              />
              <span
                className="peri-rank-ring peri-rank-ring-2"
                style={{ borderColor: anim === "supernova-alignment" ? "#fbbf24" : "#22d3ee" }}
              />
              {(anim === "plasma-shockwave" || anim === "supernova-alignment") && (
                <span
                  className="peri-rank-ring peri-rank-ring-3"
                  style={{ borderColor: celebration.accentHex }}
                />
              )}
            </div>
          )}

          {anim === "trajectory-arc" && (
            <svg viewBox="0 0 1000 420" className="absolute top-6 left-1/2 w-[min(96vw,960px)] -translate-x-1/2 opacity-90">
              <defs>
                <linearGradient id="peri-arc-grad" x1="0%" y1="0%" x2="100%" y2="0%">
                  <stop offset="0%" stopColor="#22d3ee" stopOpacity="0" />
                  <stop offset="50%" stopColor={celebration.accentHex} stopOpacity="0.95" />
                  <stop offset="100%" stopColor="#f59e0b" stopOpacity="0.9" />
                </linearGradient>
              </defs>
              <path
                d="M 40 340 Q 500 20 960 280"
                fill="none"
                stroke="url(#peri-arc-grad)"
                strokeWidth="3"
                strokeLinecap="round"
                className="peri-trajectory-draw"
              />
              <path
                d="M 90 360 Q 520 70 920 310"
                fill="none"
                stroke="#38bdf8"
                strokeOpacity="0.35"
                strokeWidth="1.2"
                strokeDasharray="6 6"
                className="peri-trajectory-draw"
              />
            </svg>
          )}

          {anim === "constellation-lock" && (
            <svg viewBox="0 0 800 320" className="absolute top-12 left-1/2 w-[min(92vw,760px)] -translate-x-1/2 opacity-85">
              <g stroke={celebration.accentHex} strokeWidth="1.4" strokeOpacity="0.7" fill="none" className="peri-constellation-draw">
                <polyline points="120,210 240,120 380,155 510,85 650,145 710,220" />
                <line x1="240" y1="120" x2="340" y2="235" />
                <line x1="380" y1="155" x2="475" y2="225" />
              </g>
              {[
                [120, 210],
                [240, 120],
                [380, 155],
                [510, 85],
                [650, 145],
                [710, 220],
                [340, 235],
                [475, 225],
              ].map(([cx, cy], idx) => (
                <circle
                  key={idx}
                  cx={cx}
                  cy={cy}
                  r={idx % 2 === 0 ? 4.5 : 3.2}
                  fill={idx % 2 === 0 ? "#fbbf24" : celebration.accentHex}
                  className="peri-star-pop"
                  style={{ animationDelay: `${idx * 90}ms` }}
                />
              ))}
            </svg>
          )}

          {(anim === "hyperdrive-streaks" || anim === "supernova-alignment") && (
            <HyperdriveCanvas accentHex={celebration.accentHex} active />
          )}

          {(anim === "perihelion-flare" || anim === "supernova-alignment") && (
            <div className="absolute top-24 left-1/2 -translate-x-1/2">
              <div
                className="peri-solar-flare size-64 rounded-full"
                style={{
                  background: `radial-gradient(circle, ${celebration.accentHex}55 0%, rgba(245,158,11,0.18) 38%, transparent 72%)`,
                }}
              />
            </div>
          )}
        </div>
      )}

      {/* Interactive Commendation Banner */}
      <div
        className="peri-rank-banner pointer-events-auto relative mx-4 flex w-full max-w-md items-center gap-3.5 rounded-xl border bg-[#070c18]/96 px-4 py-3.5 shadow-[0_24px_70px_rgba(0,0,0,0.75)] backdrop-blur-md"
        style={{
          borderColor: `${celebration.accentHex}88`,
          boxShadow: `0 0 36px -8px ${celebration.accentHex}66, 0 24px 60px rgba(0,0,0,0.75)`,
        }}
      >
        <div
          className="flex size-11 shrink-0 items-center justify-center rounded-full border"
          style={{
            borderColor: `${celebration.accentHex}80`,
            background: `radial-gradient(circle, ${celebration.accentHex}30, rgba(7,12,24,0.9))`,
            color: celebration.accentHex,
          }}
        >
          <OrbitIcon className="size-5" />
        </div>
        <div className="min-w-0 flex-1">
          <div
            className="font-mono text-[9.5px] font-semibold tracking-[0.18em] uppercase"
            style={{ color: celebration.accentHex }}
          >
            {celebration.badgeLabel}
          </div>
          <div className="mt-0.5 truncate font-display text-base font-semibold text-white">
            <DecodedText text={celebration.title} triggerKey={celebration.id} />
          </div>
          <p className="mt-0.5 line-clamp-2 text-xs text-slate-300">{celebration.subtitle}</p>
          <div className="mt-2 flex items-center gap-2">
            <span className="rounded-full border border-cyan-400/35 bg-cyan-950/50 px-2 py-0.5 font-mono text-[10px] font-semibold text-cyan-200">
              {celebration.points.toLocaleString()} TP
              {celebration.pointDelta && celebration.pointDelta > 0 ? ` (+${celebration.pointDelta})` : ""}
            </span>
            <button
              type="button"
              onClick={() => {
                onDismiss()
                onOpenRankDrawer()
              }}
              className="cursor-pointer font-mono text-[10px] text-amber-300 hover:underline"
            >
              View Rank Ledger →
            </button>
          </div>
        </div>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss commendation"
          className="shrink-0 cursor-pointer self-start rounded p-1 text-slate-400 hover:bg-white/10 hover:text-white"
        >
          <XIcon className="size-3.5" />
        </button>
      </div>
    </div>
  )
}

export function TelemetryRankDrawer({
  open,
  onOpenChange,
  summary,
  profileName,
  onPreviewRank,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  summary: ProgressionSummary
  profileName: string
  onPreviewRank: (rank: OrbitalRank) => void
}) {
  const ringRadius = 32
  const ringCirc = 2 * Math.PI * ringRadius
  const dashOffset = ringCirc * (1 - summary.progressPct / 100)

  return (
    <Drawer open={open} onOpenChange={onOpenChange} side="right">
      <DrawerBackdrop className="bg-black/45" />
      <DrawerContent className="flex h-full w-full max-w-md flex-col gap-4 border-l border-cyan-500/25 bg-[#060a14] p-6 text-slate-100">
        <div className="flex items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-1.5 font-mono text-[10px] tracking-[0.18em] text-cyan-400 uppercase">
              <RadarIcon className="size-3.5" />
              <span>Orbital Telemetry · {profileName || "Active Profile"}</span>
            </div>
            <DrawerTitle className="mt-1 font-display text-xl font-semibold text-white">
              Rank &amp; Commendations
            </DrawerTitle>
            <DrawerDescription className="text-xs text-slate-400">
              Earned naturally from rating, reviewing, reading, and expanding your author roster. Synced inside your
              encrypted profile vault.
            </DrawerDescription>
          </div>
          <DrawerClose data-variant="ghost" className="h-8 px-2 text-xs text-slate-300">
            Done
          </DrawerClose>
        </div>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto pr-1">
          {/* Active Rank Hero Card */}
          <div
            className="relative overflow-hidden rounded-xl border p-4"
            style={{
              borderColor: `${summary.rank.accentHex}55`,
              background: `linear-gradient(135deg, ${summary.rank.accentHex}16, rgba(6,10,20,0.96) 62%)`,
            }}
          >
            <div className="flex items-center gap-4">
              <div className="relative flex size-20 shrink-0 items-center justify-center">
                <svg viewBox="0 0 80 80" className="size-20 -rotate-90">
                  <circle cx="40" cy="40" r={ringRadius} fill="none" stroke="rgba(148,163,184,0.18)" strokeWidth="5" />
                  <circle
                    cx="40"
                    cy="40"
                    r={ringRadius}
                    fill="none"
                    stroke={summary.rank.accentHex}
                    strokeWidth="5"
                    strokeLinecap="round"
                    strokeDasharray={ringCirc}
                    strokeDashoffset={dashOffset}
                    className="transition-all duration-700"
                  />
                </svg>
                <div className="absolute inset-0 flex flex-col items-center justify-center">
                  <span className="font-mono text-[9px] text-slate-400 uppercase">Rank</span>
                  <span className="font-display text-lg font-bold text-white">{summary.rank.index + 1}</span>
                </div>
              </div>
              <div className="min-w-0 flex-1">
                <div
                  className="font-mono text-[10px] font-semibold tracking-wider uppercase"
                  style={{ color: summary.rank.accentHex }}
                >
                  {summary.points.toLocaleString()} Telemetry Points (TP)
                </div>
                <div className="font-display mt-0.5 text-lg font-semibold text-white">{summary.rank.title}</div>
                <p className="mt-0.5 text-xs text-slate-300">{summary.rank.motto}</p>
                <p className="mt-2 font-mono text-[10.5px] text-slate-400">
                  <span className="font-semibold text-cyan-200">{summary.pointsToNextRank.toLocaleString()} TP</span>{" "}
                  to <span className="text-white">{summary.nextRank.title}</span> ({summary.progressPct}%)
                </p>
              </div>
            </div>
          </div>

          {/* Gentle Next Ways to Earn */}
          {summary.nextActions.length > 0 && (
            <section className="space-y-2">
              <h3 className="flex items-center gap-1.5 font-mono text-[10px] tracking-[0.16em] text-cyan-300 uppercase">
                <CompassIcon className="size-3.5" />
                <span>Next Ways to Earn Telemetry</span>
              </h3>
              <ul className="space-y-1.5">
                {summary.nextActions.map((act, idx) => (
                  <li
                    key={idx}
                    className="flex items-center justify-between gap-2 rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2 text-xs"
                  >
                    <span className="text-slate-200">{act.label}</span>
                    <span className="shrink-0 font-mono text-[10px] font-semibold text-cyan-300">{act.reward}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/* Itemized Telemetry Ledger */}
          <section className="space-y-2">
            <h3 className="font-mono text-[10px] tracking-[0.16em] text-slate-400 uppercase">
              Telemetry Breakdown
            </h3>
            <div className="divide-y divide-white/8 rounded-lg border border-white/10 bg-[#080d1a]">
              {summary.breakdown.map((row) => (
                <div key={row.id} className="flex items-center justify-between gap-3 px-3 py-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-xs font-medium text-slate-100">
                      <span>{row.label}</span>
                      <span className="rounded bg-white/8 px-1.5 py-0.5 font-mono text-[9.5px] text-slate-300">
                        {row.count}
                      </span>
                    </div>
                    <div className="truncate text-[10.5px] text-slate-400">{row.hint}</div>
                  </div>
                  <span className="shrink-0 font-mono text-xs font-semibold text-cyan-200">
                    +{row.points.toLocaleString()}
                  </span>
                </div>
              ))}
            </div>
          </section>

          {/* Progressive & Endless Mission Commendations */}
          <section className="space-y-2">
            <h3 className="flex items-center gap-1.5 font-mono text-[10px] tracking-[0.16em] text-slate-400 uppercase">
              <SparklesIcon className="size-3.5 text-amber-400" />
              <span>
                Mission Commendations ({summary.commendations.filter((c) => c.unlocked).length}/
                {summary.commendations.length})
              </span>
            </h3>
            <div className="grid grid-cols-1 gap-2">
              {summary.commendations.map((c) => (
                <div
                  key={c.id}
                  className={`flex items-center gap-3 rounded-lg border p-2.5 ${
                    c.unlocked
                      ? "border-amber-400/40 bg-amber-950/20"
                      : "border-white/8 bg-white/[0.02] opacity-60"
                  }`}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={patchSrcById(c.patchId)}
                    alt={c.label}
                    className={`size-10 shrink-0 rounded-full border border-white/15 object-cover ${
                      c.unlocked ? "" : "grayscale"
                    }`}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
                      <span className="truncate">{c.label}</span>
                      {c.unlocked && <CheckCircle2Icon className="size-3.5 shrink-0 text-emerald-400" />}
                      {c.tier === "endless" && (
                        <span className="shrink-0 rounded bg-amber-500/20 px-1 py-0.5 font-mono text-[8.5px] text-amber-200 uppercase">
                          Endless
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-slate-400">{c.criteria}</p>
                  </div>
                  <span className="shrink-0 font-mono text-[10px] font-semibold text-amber-300">
                    +{c.bonusPoints} TP
                  </span>
                </div>
              ))}
            </div>
          </section>

          {/* 12 Named Orbital Ranks + Boundless Ascension Ladder */}
          <section className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h3 className="flex items-center gap-1.5 font-mono text-[10px] tracking-[0.16em] text-slate-400 uppercase">
                <TrophyIcon className="size-3.5 text-amber-400" />
                <span>Orbital Command Ladder</span>
              </h3>
              <span className="font-mono text-[9.5px] text-cyan-300/80">Expands infinitely</span>
            </div>
            <div className="space-y-1.5">
              {summary.ladder.map((r) => {
                const earned = summary.points >= r.minPoints
                const current = summary.rank.index === r.index
                return (
                  <div
                    key={r.id}
                    className={`flex items-center justify-between gap-3 rounded-lg border px-3 py-2 ${
                      current
                        ? "border-cyan-400/60 bg-cyan-950/35"
                        : earned
                          ? "border-white/15 bg-white/[0.03]"
                          : "border-white/8 bg-transparent opacity-55"
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 text-xs font-semibold text-white">
                        <span
                          className="inline-block size-2 shrink-0 rounded-full"
                          style={{ backgroundColor: earned ? r.accentHex : "#475569" }}
                        />
                        <span className="truncate">
                          {r.index + 1}. {r.title}
                        </span>
                        {r.ascensionLevel > 0 && (
                          <span className="shrink-0 rounded bg-amber-500/20 px-1.5 py-0.5 font-mono text-[8.5px] text-amber-200 uppercase">
                            Ascension
                          </span>
                        )}
                        {current && (
                          <span className="shrink-0 rounded bg-cyan-500/20 px-1.5 py-0.5 font-mono text-[9px] text-cyan-200 uppercase">
                            Current
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 font-mono text-[10px] text-slate-400">
                        {r.minPoints.toLocaleString()} TP · {r.animationLabel}
                      </div>
                    </div>
                    {earned && r.animation !== "none" ? (
                      <button
                        type="button"
                        onClick={() => onPreviewRank(r)}
                        title={`Replay ${r.animationLabel}`}
                        className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded border border-white/15 px-2 py-1 font-mono text-[9.5px] text-slate-200 hover:border-cyan-400/60 hover:text-white"
                      >
                        <PlayIcon className="size-2.5" />
                        <span>Replay</span>
                      </button>
                    ) : !earned ? (
                      <LockIcon className="size-3.5 shrink-0 text-slate-500" />
                    ) : null}
                  </div>
                )
              })}
            </div>
            <p className="font-mono text-[10px] text-slate-500">
              Beyond Rank 12, Grand Heliarch II, III, IV… continue expanding indefinitely with fresh Supernova
              Ascensions and endless 25-book &amp; 15-review milestones.
            </p>
          </section>
        </div>
      </DrawerContent>
    </Drawer>
  )
}
