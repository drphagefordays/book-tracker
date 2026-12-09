"use client"

import * as React from "react"
import { useDecodeTextState } from "@/lib/use-decode-text"

interface DecodedTextProps {
  text: string
  durationMs?: number
  triggerKey?: string | number
  className?: string
}

export function DecodedText({
  text,
  durationMs = 580,
  triggerKey,
  className = "",
}: DecodedTextProps) {
  const { shown, decoding } = useDecodeTextState(text, durationMs, triggerKey)
  return (
    <>
      <span className="sr-only">{text}</span>
      <span
        aria-hidden="true"
        data-decoding={decoding || undefined}
        className={`decoded-text ${className}`}
      >
        {shown}
      </span>
    </>
  )
}
