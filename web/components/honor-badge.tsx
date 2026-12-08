import * as React from "react"
import type { BookHonor } from "@/lib/types"
import { awardInfo, honorStageLabel, honorTitle, isWin, summarizeHonors } from "@/lib/honors"

/*
 * Two marks, in the Perihelion orbit language:
 *  - Won: a small sun. Amber disc with a slowly turning corona of rays.
 *  - Nominated: a body in orbit. Indigo ring with a satellite circling it,
 *    i.e. still in contention.
 * Both animations are CSS (honor-* classes in globals.css) and stop under
 * prefers-reduced-motion.
 */
export function HonorGlyph({ won, className = "" }: { won: boolean; className?: string }) {
  return won ? (
    <svg viewBox="0 0 16 16" aria-hidden="true" className={`honor-glyph ${className}`}>
      <g className="honor-rays">
        {Array.from({ length: 8 }, (_, i) => (
          <line
            key={i}
            x1="8"
            y1="0.9"
            x2="8"
            y2="3"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
            transform={`rotate(${i * 45} 8 8)`}
          />
        ))}
      </g>
      <circle cx="8" cy="8" r="3.6" fill="currentColor" />
    </svg>
  ) : (
    <svg viewBox="0 0 16 16" aria-hidden="true" className={`honor-glyph ${className}`}>
      <ellipse cx="8" cy="8" rx="6.2" ry="6.2" fill="none" stroke="currentColor" strokeWidth="1.2" opacity="0.55" />
      <circle cx="8" cy="8" r="2.2" fill="currentColor" opacity="0.9" />
      <g className="honor-satellite">
        <circle cx="8" cy="1.8" r="1.6" fill="currentColor" />
      </g>
    </svg>
  )
}

/** Pill naming one honor: "Hugo · Finalist", with an accessible full title. */
export function HonorChip({ honor, className = "" }: { honor: BookHonor; className?: string }) {
  const won = isWin(honor)
  return (
    <span
      className={`honor-chip ${className}`}
      data-won={won || undefined}
      title={`${honorTitle(honor)} · ${honorStageLabel(honor)}`}
    >
      <HonorGlyph won={won} className="size-3" />
      <span>
        {honorStageLabel(honor)} · {awardInfo(honor.award).short}
        {honor.year ? ` ${honor.year}` : ""}
      </span>
    </span>
  )
}

/** Medallion pinned to a cover's corner: best honor, plus a count. */
export function HonorSeal({ honors, size = "md" }: { honors?: BookHonor[]; size?: "sm" | "md" }) {
  const { wins, nominations, top } = summarizeHonors(honors)
  if (!top) return null
  const won = wins > 0
  const total = wins + nominations
  const label = won
    ? `Won ${wins === 1 ? awardInfo(top.award).label : `${wins} awards`}`
    : `${nominations === 1 ? `${honorStageLabel(top)}, ${awardInfo(top.award).label}` : `${nominations} nominations`}`
  return (
    <span className="honor-seal" data-won={won || undefined} data-size={size} role="img" aria-label={label} title={label}>
      <HonorGlyph won={won} className="honor-seal-glyph" />
      {total > 1 && <span className="honor-seal-count">{total}</span>}
    </span>
  )
}

/** Tiny marker for dense rows (timeline, horizon nodes). */
export function HonorPip({ honors, className = "" }: { honors?: BookHonor[]; className?: string }) {
  const { wins, nominations, top } = summarizeHonors(honors)
  if (!top) return null
  const won = wins > 0
  const text = won
    ? `Won ${awardInfo(top.award).short}${wins > 1 ? ` +${wins - 1}` : ""}`
    : `${honorStageLabel(top)} ${awardInfo(top.award).short}${nominations > 1 ? ` +${nominations - 1}` : ""}`
  return (
    <span className={`honor-pip ${className}`} data-won={won || undefined} title={text}>
      <HonorGlyph won={won} className="size-3" />
      <span>{text}</span>
    </span>
  )
}
