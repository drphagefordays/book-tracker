"use client"

import * as React from "react"
import { Button } from "@ui-sdk/react/button"
import { HistoryIcon, PauseIcon, PlayIcon } from "lucide-react"
import type { TasteData } from "@/lib/types"
import type { ModelInputs } from "@/lib/model"
import type { ThemeAxis } from "@/lib/themes"
import { biggestMovers, driftFrames } from "@/lib/taste-history"
import { getSubgenreStyle } from "@/lib/subgenres"
import { TasteRadar } from "./taste-radar"

const STEP_MS = 900

interface TasteDriftProps {
  /** Taste to draw live: tag_weights = the model's current view (tagWeightView). */
  taste: TasteData
  /** What the model is built from; driftFrames replays it. */
  inputs: ModelInputs
  todayIso: string | null
  /** Live theme distribution (themeDistribution); replay frames override parent tag weights. */
  axes?: ThemeAxis[]
}

/**
 * The live taste radar, plus a replay mode that animates the silhouette
 * through past periods so you can watch your preferences shift. Today's
 * shape stays as a dashed outline for reference.
 */
export function TasteDrift({ taste, inputs, todayIso, axes }: TasteDriftProps) {
  const [replay, setReplay] = React.useState(false)
  const [index, setIndex] = React.useState(0)
  const [playing, setPlaying] = React.useState(false)

  const frames = React.useMemo(
    // Only computed once replay is opened: it replays the whole history.
    () => (todayIso && replay ? driftFrames(inputs, todayIso) : []),
    [inputs, todayIso, replay]
  )
  const last = frames.length - 1
  const at = Math.min(index, Math.max(0, last))
  const frame = frames[at]

  React.useEffect(() => {
    if (!playing) return
    const id = window.setInterval(() => {
      setIndex((i) => {
        if (i >= last) {
          setPlaying(false)
          return i
        }
        return i + 1
      })
    }, STEP_MS)
    return () => window.clearInterval(id)
  }, [playing, last])

  const frameTaste = React.useMemo<TasteData>(() => {
    if (!replay || !frame) return taste
    const tag_weights = { ...taste.tag_weights }
    for (const [k, w] of Object.entries(frame.weights)) {
      if (tag_weights[k]) tag_weights[k] = { ...tag_weights[k], weight: w }
    }
    return { ...taste, tag_weights }
  }, [replay, frame, taste])

  // Replay keeps the live axes (so the shape doesn't jump) and swaps in each
  // frame's subgenre weight; the frame has no sd, so the band is dropped.
  const frameAxes = React.useMemo<ThemeAxis[] | undefined>(() => {
    if (!axes || !replay || !frame) return axes
    return axes.map((a) => ({
      ...a,
      weight: frame.axes?.[a.key]?.weight ?? a.weight,
      sd: frame.axes?.[a.key]?.sd ?? 0,
      children: a.children.map((c) => ({
        ...c,
        weight: frame.axes?.[c.key]?.weight ?? c.weight,
        sd: frame.axes?.[c.key]?.sd ?? 0,
      })),
    }))
  }, [axes, replay, frame])

  const currentWeights = React.useMemo(() => {
    const out: Record<string, number> = {}
    for (const [k, w] of Object.entries(taste.tag_weights ?? {})) out[k] = Number(w.weight)
    for (const a of axes ?? []) out[a.key] = a.weight
    return out
  }, [taste.tag_weights, axes])

  const movers =
    replay && frames.length > 1 && frame ? biggestMovers(frames[0], frame) : []

  const start = () => {
    setReplay(true)
    setIndex(0)
    // Frames are built on the next render; the player stops itself at the
    // last frame (or at once when there is only one).
    setPlaying(true)
  }

  return (
    <div className="taste-drift flex flex-col items-center gap-2" data-replay={replay || undefined}>
      <TasteRadar
        taste={frameTaste}
        axes={frameAxes}
        compact
        ghost={replay && at < last ? currentWeights : undefined}
      />

      {!replay ? (
        <Button
          data-variant="ghost"
          className="h-7 gap-1.5 px-2 text-xs"
          onClick={start}
          disabled={!todayIso}
        >
          <HistoryIcon className="size-3.5" />
          <span>Replay taste drift</span>
        </Button>
      ) : (
        <div className="w-full max-w-[240px] space-y-1.5">
          <div className="flex items-center gap-2">
            <Button
              data-variant="outline"
              className="size-7 shrink-0 p-0"
              aria-label={playing ? "Pause drift replay" : "Play drift replay"}
              onClick={() => {
                if (!playing && at >= last) setIndex(0)
                setPlaying((p) => !p)
              }}
              disabled={frames.length < 2}
            >
              {playing ? <PauseIcon className="size-3.5" /> : <PlayIcon className="size-3.5" />}
            </Button>
            <input
              type="range"
              min={0}
              max={Math.max(0, last)}
              value={at}
              onChange={(e) => {
                setPlaying(false)
                setIndex(Number(e.target.value))
              }}
              aria-label="Point in time"
              aria-valuetext={frame?.label}
              className="drift-scrub min-w-0 flex-1"
              disabled={frames.length < 2}
            />
          </div>
          <div className="flex items-baseline justify-between font-mono text-[11px]">
            <span className="text-neutral-700 dark:text-neutral-300" aria-live="polite">
              {frame?.label ?? "Now"}
            </span>
            <button
              type="button"
              className="text-neutral-500 underline-offset-4 hover:underline"
              onClick={() => {
                setPlaying(false)
                setReplay(false)
              }}
            >
              Back to live
            </button>
          </div>
          {frames.length < 2 ? (
            <p className="text-[11px] leading-snug text-neutral-500">
              No recorded changes yet. Each rating, boost, dismissal, DNF and
              slider tweak from now on becomes a frame here.
            </p>
          ) : movers.length > 0 ? (
            <ul className="space-y-0.5 font-mono text-[11px]">
              {movers.map((m) => (
                <li key={m.tag} className="flex items-center gap-1.5">
                  <span
                    className="size-1.5 rounded-full"
                    style={{ backgroundColor: getSubgenreStyle(m.tag).hex }}
                  />
                  <span className="min-w-0 flex-1 truncate">
                    {taste.tag_weights[m.tag]?.label ?? m.tag}
                  </span>
                  <span className={m.change > 0 ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"}>
                    {m.change > 0 ? "+" : ""}
                    {m.change.toFixed(2)}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[11px] text-neutral-500">Starting point of your recorded history.</p>
          )}
        </div>
      )}
    </div>
  )
}
