"use client"

import * as React from "react"

const QUERY = "(prefers-reduced-motion: reduce)"

function subscribe(notify: () => void) {
  const mq = window.matchMedia(QUERY)
  mq.addEventListener("change", notify)
  return () => mq.removeEventListener("change", notify)
}

/** True when the reader asked the OS for less motion. False on the server. */
export function usePrefersReducedMotion(): boolean {
  return React.useSyncExternalStore(
    subscribe,
    () => window.matchMedia(QUERY).matches,
    () => false
  )
}
