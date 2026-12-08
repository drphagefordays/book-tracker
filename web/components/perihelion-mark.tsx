"use client"

import { usePrefersReducedMotion } from "@/lib/use-reduced-motion"

/*
 * The brand mark: a planet on an eccentric orbit that really does speed up
 * at perihelion. Positions are sampled at equal steps of mean anomaly M
 * (equal time), solving Kepler's equation M = E − e·sin E for the eccentric
 * anomaly E, so SVG's linear interpolation between them follows Kepler's
 * second law (equal areas in equal times).
 */
const A = 11.5 // semi-major axis
const E = 0.72 // eccentricity
const B = A * Math.sqrt(1 - E * E) // semi-minor axis
const C = A * E // centre-to-focus distance; the sun sits at (+C, 0)
const SAMPLES = 64
const PERIOD_S = 7

function eccentricAnomaly(meanAnomaly: number): number {
  let ecc = meanAnomaly + E * Math.sin(meanAnomaly) // good first guess
  for (let i = 0; i < 8; i++) {
    ecc -= (ecc - E * Math.sin(ecc) - meanAnomaly) / (1 - E * Math.cos(ecc))
  }
  return ecc
}

// Start at perihelion (M = 0) so the first frame shows the closest approach.
const ORBIT_VALUES = Array.from({ length: SAMPLES + 1 }, (_, i) => {
  const ecc = eccentricAnomaly((2 * Math.PI * i) / SAMPLES)
  return `${(A * Math.cos(ecc)).toFixed(2)},${(B * Math.sin(ecc)).toFixed(2)}`
}).join(";")

export function PerihelionMark({ className }: { className?: string }) {
  const reducedMotion = usePrefersReducedMotion()
  return (
    <svg
      viewBox="-13 -10 26 20"
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <radialGradient id="perihelion-sun" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#fde68a" />
          <stop offset="60%" stopColor="#f59e0b" />
          <stop offset="100%" stopColor="#f59e0b" stopOpacity="0" />
        </radialGradient>
      </defs>
      <g transform="rotate(-16)">
        <ellipse
          cx="0"
          cy="0"
          rx={A}
          ry={B}
          fill="none"
          stroke="currentColor"
          strokeOpacity="0.35"
          strokeWidth="0.8"
          strokeDasharray="1.6 1.4"
        />
        <circle cx={C} cy="0" r="3.4" fill="url(#perihelion-sun)" />
        <circle cx={C} cy="0" r="1.7" fill="#fbbf24" />
        <circle r="1.6" fill="#6366f1" cx={reducedMotion ? A : 0} cy="0">
          {!reducedMotion && (
            <animateMotion
              dur={`${PERIOD_S}s`}
              repeatCount="indefinite"
              calcMode="linear"
              values={ORBIT_VALUES}
            />
          )}
        </circle>
      </g>
    </svg>
  )
}
