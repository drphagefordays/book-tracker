"use client"

import * as React from "react"
import { usePrefersReducedMotion } from "./use-reduced-motion"

const GLYPHS = "▓▒░<>/\\|[]{}=+*#%01アイウエオカキクケコ"

/*
 * "Decrypting" text: characters resolve left to right out of glyph noise,
 * like a cyberpunk terminal locking onto a signal. Each character settles
 * after its own short delay, so the whole string lands in `durationMs`.
 * Reduced motion returns the text at once. Screen readers should read the
 * real text, so render the result aria-hidden next to an sr-only copy.
 */
export function useDecodeText(text: string, durationMs = 650): string {
  const reducedMotion = usePrefersReducedMotion()
  const [shown, setShown] = React.useState(text)

  React.useEffect(() => {
    if (reducedMotion) return
    let frame = 0
    const start = performance.now()
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / durationMs)
      const settled = Math.floor(t * text.length)
      let out = text.slice(0, settled)
      for (let i = settled; i < text.length; i++) {
        out += text[i] === " " ? " " : GLYPHS[(Math.random() * GLYPHS.length) | 0]
      }
      setShown(out)
      if (t < 1) frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [text, durationMs, reducedMotion])

  return reducedMotion ? text : shown
}
