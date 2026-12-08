"use client"

import * as React from "react"
import { usePrefersReducedMotion } from "./use-reduced-motion"

/*
 * Animates an array of numbers toward its targets with a damped spring:
 * x'' = -k(x - target) - c·x', k = 170, c = 14, m = 1 → ζ = c / (2√k) ≈ 0.54,
 * so values overshoot about 13% and settle with one soft wobble.
 * With reduced motion the targets are returned as they are.
 */
const K = 170
const C = 14

export function useSpringValues(targets: number[]): number[] {
  const reducedMotion = usePrefersReducedMotion()
  const [values, setValues] = React.useState(targets)
  const state = React.useRef({ x: targets, v: targets.map(() => 0) })
  const key = targets.map((t) => t.toFixed(4)).join(",")

  React.useEffect(() => {
    if (reducedMotion) return
    const s = state.current
    if (s.x.length !== targets.length) {
      s.x = targets.map((t) => t * 0.6)
      s.v = targets.map(() => 0)
    }
    let frame = 0
    let last = 0
    const tick = (time: number) => {
      const dt = last ? Math.min(0.032, (time - last) / 1000) : 1 / 60
      last = time
      let moving = false
      const x = s.x.slice()
      const v = s.v.slice()
      for (let i = 0; i < targets.length; i++) {
        const a = -K * (x[i] - targets[i]) - C * v[i]
        v[i] += a * dt
        x[i] += v[i] * dt
        if (Math.abs(v[i]) > 1e-4 || Math.abs(x[i] - targets[i]) > 1e-4) moving = true
      }
      s.x = moving ? x : targets.slice()
      s.v = moving ? v : targets.map(() => 0)
      setValues(s.x)
      if (moving) frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, reducedMotion])

  return reducedMotion ? targets : values
}
