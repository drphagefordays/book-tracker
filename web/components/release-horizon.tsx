"use client"

import * as React from "react"
import {
  Carousel,
  CarouselContent,
  CarouselItem,
  CarouselNext,
  CarouselPrevious,
  CarouselViewport,
  createCarouselController,
} from "@ui-sdk/react/carousel"
import { ChevronLeftIcon, ChevronRightIcon, CrosshairIcon } from "lucide-react"
import type { BookHonor, ScoredBook } from "@/lib/types"
import { formatPrediction } from "@/lib/scoring"
import { awardInfo, honorStageLabel, summarizeHonors } from "@/lib/honors"
import { getPrimarySubgenre } from "@/lib/subgenres"
import { firstSubgenreEmblem, spritePath } from "@/lib/assets"
import { SpriteAnimation } from "./sprite-animation"
import { usePrefersReducedMotion } from "@/lib/use-reduced-motion"

interface ReleaseHorizonProps {
  books: ScoredBook[]
  selectedBookId: string | null
  onSelectBook: (bookId: string) => void
  /** Local "today" (YYYY-MM-DD). Null during server render. */
  todayIso: string | null
  /** Used before the client knows today, so the static export has a sensible window. */
  fallbackIso: string
}

interface HorizonMonth {
  key: string
  label: string
  year: string
  isNow: boolean
  isPast: boolean
}

const MONTHS_BEFORE = 3
const MONTHS_AFTER = 10
const MONTH_NAMES = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
]

/** A rolling window: three months back, ten ahead, plus a TBA bucket. */
export function buildHorizonMonths(referenceIso: string): HorizonMonth[] {
  const year = Number(referenceIso.slice(0, 4))
  const month = Number(referenceIso.slice(5, 7)) - 1
  const months: HorizonMonth[] = []
  for (let offset = -MONTHS_BEFORE; offset <= MONTHS_AFTER; offset++) {
    const total = year * 12 + month + offset
    const y = Math.floor(total / 12)
    const m = total % 12
    months.push({
      key: `${y}-${String(m + 1).padStart(2, "0")}`,
      label: MONTH_NAMES[m],
      year: String(y),
      isNow: offset === 0,
      isPast: offset < 0,
    })
  }
  months.push({ key: "tba", label: "TBA", year: "", isNow: false, isPast: false })
  return months
}

function bucketForDate(months: HorizonMonth[], iso?: string): string {
  if (!iso || iso.length < 7) return "tba"
  const ym = iso.slice(0, 7)
  return months.some((m) => m.key === ym) ? ym : "tba"
}

/* ------------------------------------------------------------------ *
 * Motion model
 *
 * The carousel (ui-sdk) owns scrolling, snapping, drag springs, keys and
 * a11y. On top of that we read the scroll position every frame and
 * derive two things:
 *
 *  1. --d per slot: its signed distance from the centre, in slot widths.
 *     CSS bends the strip onto a convex drum from it (rotateY, sinking
 *     and receding with distance), so the row reads as a curved horizon.
 *
 *  2. --swing on the stage: a damped spring driven by scroll velocity.
 *     m·x'' = -k·x - c·x' + k·g·v, with k = 170, c = 12, m = 1, so
 *     ζ = c / (2·√(k·m)) ≈ 0.46. Under-damped: when the strip stops,
 *     the horizon overshoots by about exp(-πζ/√(1-ζ²)) ≈ 20% and settles
 *     like a pendulum. Nodes float on a nearer plane and lag behind the
 *     swing, which gives parallax between the layers.
 * ------------------------------------------------------------------ */
const SPRING_K = 170
const SPRING_C = 12
const SWING_GAIN = 2.4 // degrees per (slots / second)
const SWING_MAX = 16

function useHorizonMotion(
  stageRef: React.RefObject<HTMLDivElement | null>,
  reducedMotion: boolean
) {
  React.useEffect(() => {
    const stage = stageRef.current
    const viewport = stage?.querySelector<HTMLElement>(
      '[data-slot="carousel-viewport"]'
    )
    if (!stage || !viewport) return

    let frame = 0
    let lastTime = 0
    let lastScroll = viewport.scrollLeft
    let swing = 0
    let swingVelocity = 0
    let smoothedVelocity = 0

    const writeDistances = () => {
      const view = viewport.getBoundingClientRect()
      const centre = view.left + view.width / 2
      const slots = viewport.querySelectorAll<HTMLElement>(
        '[data-slot="carousel-item"]'
      )
      for (const slot of slots) {
        const r = slot.getBoundingClientRect()
        if (r.width === 0) continue
        const d = (r.left + r.width / 2 - centre) / r.width
        // Geometry saturates past ~3 slots so the far ends don't turn edge-on.
        const bent = 3.2 * Math.tanh(d / 3.2)
        slot.style.setProperty("--d", bent.toFixed(3))
        slot.style.setProperty("--ad", Math.abs(bent).toFixed(3))
        slot.style.setProperty("--fade", Math.min(1, Math.abs(d) / 6).toFixed(3))
      }
      stage.style.setProperty("--scroll", `${viewport.scrollLeft.toFixed(1)}px`)
    }

    const tick = (time: number) => {
      const dt = lastTime ? Math.min(0.05, (time - lastTime) / 1000) : 1 / 60
      lastTime = time
      writeDistances()

      if (reducedMotion) {
        frame = 0
        lastTime = 0
        return
      }

      const slotWidth =
        viewport.querySelector<HTMLElement>('[data-slot="carousel-item"]')
          ?.offsetWidth || 100
      const scroll = viewport.scrollLeft
      const velocity = (scroll - lastScroll) / slotWidth / dt // slots per second
      lastScroll = scroll
      // Light low-pass so a single jittery frame doesn't kick the spring.
      smoothedVelocity += (velocity - smoothedVelocity) * 0.35

      const target = Math.max(
        -SWING_MAX,
        Math.min(SWING_MAX, smoothedVelocity * SWING_GAIN)
      )
      // Semi-implicit Euler, stable for these constants at 60–120 Hz.
      const accel = SPRING_K * (target - swing) - SPRING_C * swingVelocity
      swingVelocity += accel * dt
      swing += swingVelocity * dt
      stage.style.setProperty("--swing", swing.toFixed(3))

      const settled =
        Math.abs(swing) < 0.01 &&
        Math.abs(swingVelocity) < 0.01 &&
        Math.abs(smoothedVelocity) < 0.01
      if (settled) {
        swing = 0
        swingVelocity = 0
        smoothedVelocity = 0
        stage.style.setProperty("--swing", "0")
        frame = 0
        lastTime = 0
        return
      }
      frame = requestAnimationFrame(tick)
    }

    const wake = () => {
      if (!frame) frame = requestAnimationFrame(tick)
    }

    writeDistances()
    stage.style.setProperty("--swing", "0")
    viewport.addEventListener("scroll", wake, { passive: true })
    const resize = new ResizeObserver(wake)
    resize.observe(viewport)
    return () => {
      viewport.removeEventListener("scroll", wake)
      resize.disconnect()
      cancelAnimationFrame(frame)
    }
  }, [stageRef, reducedMotion])
}

export function ReleaseHorizon({
  books,
  selectedBookId,
  onSelectBook,
  todayIso,
  fallbackIso,
}: ReleaseHorizonProps) {
  const [carousel] = React.useState(createCarouselController)
  const [hovered, setHovered] = React.useState<ScoredBook | null>(null)
  const stageRef = React.useRef<HTMLDivElement>(null)
  const reducedMotion = usePrefersReducedMotion()
  useHorizonMotion(stageRef, reducedMotion)

  const referenceIso = todayIso ?? fallbackIso
  const months = React.useMemo(() => buildHorizonMonths(referenceIso), [referenceIso])
  const nowPage = months.findIndex((m) => m.isNow) + 1

  const grouped = React.useMemo(() => {
    const map = new Map<string, ScoredBook[]>()
    for (const m of months) map.set(m.key, [])
    for (const b of books) map.get(bucketForDate(months, b.release_date))?.push(b)
    for (const list of map.values()) {
      list.sort((a, b) => b.match_score - a.match_score)
    }
    return map
  }, [books, months])

  const page = React.useSyncExternalStore(
    carousel.subscribe,
    () => carousel.getPage() ?? nowPage,
    () => nowPage
  )
  const centred = months[page - 1] ?? months[nowPage - 1]

  // Swing to the month of a book picked elsewhere (timeline, command palette).
  const selectedMonthPage = React.useMemo(() => {
    const book = books.find((b) => b.id === selectedBookId)
    if (!book) return null
    const key = bucketForDate(months, book.release_date)
    return months.findIndex((m) => m.key === key) + 1
  }, [books, months, selectedBookId])
  React.useEffect(() => {
    if (selectedMonthPage) carousel.setPage(selectedMonthPage)
  }, [carousel, selectedMonthPage])

  // When "today" resolves on the client the window may shift; recentre.
  React.useEffect(() => {
    if (todayIso && !selectedMonthPage) carousel.setPage(nowPage)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [todayIso])

  const readout = hovered ?? null
  const readoutHonor = readout ? summarizeHonors(readout.honors).top : null
  const ReadoutIcon = readout ? getPrimarySubgenre(readout.matched_tags).style.icon : null
  const readoutEmblem = readout ? firstSubgenreEmblem(readout.matched_tags) : null
  const readoutHex = readout ? getPrimarySubgenre(readout.matched_tags).style.hex : undefined
  const centredCount = grouped.get(centred.key)?.length ?? 0

  return (
    <section
      aria-labelledby="horizon-heading"
      className="horizon shrink-0 border-b border-neutral-200 dark:border-neutral-800"
      data-reduced-motion={reducedMotion || undefined}
    >
      <div className="relative z-10 flex items-center justify-between gap-3 px-4 pt-2 text-[11px]">
        <h2
          id="horizon-heading"
          className="flex shrink-0 items-center gap-2 font-mono uppercase tracking-wider text-neutral-500 dark:text-neutral-400"
        >
          <span className="neuro-socket inline-flex size-5 shrink-0 items-center justify-center rounded-full p-0.5">
            <SpriteAnimation
              src={spritePath("uplink-beacon.webp")}
              alt="Live orbital radar"
              frames={8}
              durationMs={1200}
              mode="loop"
              className="size-4 rounded-full"
            />
          </span>
          Release Horizon
          <span className="hidden text-neutral-400 sm:inline dark:text-neutral-500">
            · {centred.isNow ? "Now" : centred.label} {centred.year}
            {centred.key !== "tba" && ` · ${centredCount} ${centredCount === 1 ? "release" : "releases"}`}
          </span>
        </h2>

        <p
          aria-live="polite"
          className="flex min-w-0 items-center gap-1.5 truncate font-mono text-neutral-600 dark:text-neutral-300"
        >
          {readout && ReadoutIcon ? (
            <>
              {readoutEmblem ? (
                <span className="neuro-socket inline-flex size-4 shrink-0 items-center justify-center overflow-hidden rounded">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={readoutEmblem}
                    alt=""
                    aria-hidden="true"
                    className="size-full object-contain"
                  />
                </span>
              ) : (
                <ReadoutIcon className="size-3.5 shrink-0" style={{ color: readoutHex }} />
              )}
              <span className="truncate">
                {readout.title} — {readout.author} · {readout.release_date || "TBA"} ·{" "}
                {formatPrediction(readout.prediction)}
                {readoutHonor &&
                  ` · ${honorStageLabel(readoutHonor)} ${awardInfo(readoutHonor.award).short}`}
              </span>
            </>
          ) : (
            <span className="hidden truncate md:inline">
              Drag, swipe or use ← → to swing the horizon
            </span>
          )}
        </p>

        <div className="flex shrink-0 items-center gap-1">
          <CarouselPrevious
            controller={carousel}
            aria-label="Swing to earlier months"
            className="horizon-control"
          >
            <ChevronLeftIcon className="size-3.5" />
          </CarouselPrevious>
          <button
            type="button"
            className="horizon-control"
            aria-label="Centre on this month"
            disabled={page === nowPage}
            onClick={() => carousel.setPage(nowPage)}
          >
            <CrosshairIcon className="size-3.5" />
          </button>
          <CarouselNext
            controller={carousel}
            aria-label="Swing to later months"
            className="horizon-control"
          >
            <ChevronRightIcon className="size-3.5" />
          </CarouselNext>
        </div>
      </div>

      <div ref={stageRef} className="horizon-stage">
        <div aria-hidden="true" className="horizon-stars horizon-stars--far" />
        <div aria-hidden="true" className="horizon-stars horizon-stars--near" />
        <div aria-hidden="true" className="horizon-grid" />
        <div aria-hidden="true" className="horizon-limb" />

        <Carousel
          aria-label="Release horizon, by month"
          controller={carousel}
          align="center"
          defaultPage={nowPage}
          skipSnaps
          className="horizon-carousel"
        >
          <CarouselViewport className="horizon-viewport">
            <CarouselContent className="horizon-track">
              {months.map((m) => {
                const items = grouped.get(m.key) ?? []
                const label = m.key === "tba" ? "Date TBA" : `${m.label} ${m.year}`
                return (
                  <CarouselItem
                    key={m.key}
                    aria-label={`${label}, ${items.length} ${items.length === 1 ? "release" : "releases"}`}
                    className="horizon-slot"
                    data-now={m.isNow || undefined}
                    data-past={m.isPast || undefined}
                  >
                    <div className="horizon-panel">
                      <div className="horizon-plate" aria-hidden="true" />
                      <div className="horizon-nodes">
                        {items.length === 0 ? (
                          <span aria-hidden="true" className="horizon-empty" />
                        ) : (
                          items.map((book) => {
                            const { style } = getPrimarySubgenre(book.matched_tags)
                            const Icon = style.icon
                            const active = book.id === selectedBookId
                            return (
                              <button
                                key={book.id}
                                type="button"
                                aria-label={`${book.title} by ${book.author}${honorAria(book.honors)}`}
                                aria-pressed={active}
                                onClick={() => onSelectBook(book.id)}
                                onPointerEnter={() => setHovered(book)}
                                onPointerLeave={() => setHovered(null)}
                                onFocus={() => setHovered(book)}
                                onBlur={() => setHovered(null)}
                                className="horizon-node"
                                data-active={active || undefined}
                                style={
                                  {
                                    "--node": style.hex,
                                    "--node-soft": style.softBg,
                                  } as React.CSSProperties
                                }
                              >
                                {active && <span aria-hidden="true" className="horizon-node-orbit" />}
                                {(book.honors?.length ?? 0) > 0 && (
                                  <span
                                    aria-hidden="true"
                                    className="horizon-node-honor"
                                    data-won={book.honors?.some((h) => h.result === "won") || undefined}
                                  />
                                )}
                                <Icon className="relative size-3.5" style={{ color: style.hex }} />
                              </button>
                            )
                          })
                        )}
                      </div>
                      <span className="horizon-month">
                        {m.isNow ? "NOW" : m.label}
                        {m.year && (m.label === "Jan" || m.isNow) && (
                          <span className="horizon-year">{m.year}</span>
                        )}
                      </span>
                    </div>
                  </CarouselItem>
                )
              })}
            </CarouselContent>
          </CarouselViewport>
        </Carousel>
      </div>
    </section>
  )
}

function honorAria(honors: BookHonor[] | undefined): string {
  const { wins, nominations } = summarizeHonors(honors)
  const parts = []
  if (wins) parts.push(`won ${wins} ${wins === 1 ? "award" : "awards"}`)
  if (nominations) parts.push(`${nominations} ${nominations === 1 ? "nomination" : "nominations"}`)
  return parts.length ? `, ${parts.join(", ")}` : ""
}
