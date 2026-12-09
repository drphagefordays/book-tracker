"use client"

import * as React from "react"

interface SpriteAnimationProps {
  src: string
  alt: string
  frames?: number
  durationMs?: number
  mode?: "loop" | "once" | "static"
  /** For static mode: 0-indexed frame to display (e.g. 0 = dormant, 7 = active) */
  frameIndex?: number
  /** Increment to replay a one-shot animation */
  playKey?: number
  className?: string
}

export function SpriteAnimation({
  src,
  alt,
  frames = 8,
  durationMs = 1100,
  mode = "loop",
  frameIndex = 0,
  playKey = 0,
  className = "",
}: SpriteAnimationProps) {
  const staticPct = -(Math.max(0, Math.min(frames - 1, frameIndex)) * (100 / frames))

  const trackStyle: React.CSSProperties =
    mode === "loop"
      ? {
          width: `${frames * 100}%`,
          animation: `sprite-loop-8 ${durationMs}ms steps(${frames}, end) infinite`,
        }
      : mode === "once"
        ? {
            width: `${frames * 100}%`,
            animation: `sprite-once-8 ${durationMs}ms steps(${frames - 1}, end) forwards`,
          }
        : {
            width: `${frames * 100}%`,
            transform: `translate3d(${staticPct}%, 0, 0)`,
          }

  return (
    <div
      className={`relative overflow-hidden select-none ${className}`}
      role="img"
      aria-label={alt}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        key={mode === "once" ? playKey : "steady"}
        src={src}
        alt=""
        aria-hidden="true"
        draggable={false}
        className="sprite-track-anim block h-full max-w-none will-change-transform"
        style={trackStyle}
      />
    </div>
  )
}
