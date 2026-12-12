"use client"

import * as React from "react"
import { usePrefersReducedMotion } from "./use-reduced-motion"

// Multi-script cyberpunk cipher pool: Katakana, Cyrillic, Greek, Hangul & terminal blocks
const GLYPHS =
  "アイウエオカキクケコサシスセソЖДФЯБГЛПЧШЮΩΨΔΛΣΦΘΞ가나다라마바사자차▓▒░╱╲◈"

export function useDecodeTextState(
  text: string,
  durationMs = 650,
  triggerKey?: string | number
): { shown: string; decoding: boolean } {
  const reducedMotion = usePrefersReducedMotion()
  const [state, setState] = React.useState<{ shown: string; decoding: boolean }>({
    shown: text,
    decoding: false,
  })

  React.useEffect(() => {
    // Nothing to animate: the return below shows the text as is.
    if (reducedMotion || !text) return
    let frame = 0
    const start = performance.now()
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / durationMs)
      const settled = Math.floor(t * text.length)
      let out = text.slice(0, settled)
      for (let i = settled; i < text.length; i++) {
        const ch = text[i]
        out +=
          ch === " " || ch === "/" || ch === "·" || ch === "—"
            ? ch
            : GLYPHS[(Math.random() * GLYPHS.length) | 0]
      }
      if (t < 1) {
        setState({ shown: out, decoding: true })
        frame = requestAnimationFrame(tick)
      } else {
        setState({ shown: text, decoding: false })
      }
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [text, durationMs, triggerKey, reducedMotion])

  return reducedMotion || !text ? { shown: text, decoding: false } : state
}

/*
 * Backwards-compatible hook returning only the decoded string.
 */
export function useDecodeText(
  text: string,
  durationMs = 650,
  triggerKey?: string | number
): string {
  return useDecodeTextState(text, durationMs, triggerKey).shown
}
