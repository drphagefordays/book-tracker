"use client"

import * as React from "react"
import { Button } from "@ui-sdk/react/button"
import {
  Drawer,
  DrawerBackdrop,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
} from "@ui-sdk/react/drawer"
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@ui-sdk/react/segmented-control"
import {
  ArrowDownIcon,
  ArrowUpIcon,
  BookCheckIcon,
  BookOpenIcon,
  PlayIcon,
  TrophyIcon,
} from "lucide-react"
import type { BookRecord, ScoredBook, TasteData } from "@/lib/types"
import {
  estimateFinish,
  finishDurations,
  median,
  pagesPerWeek,
  recapYears,
  toReadQueue,
  weeklyPages,
  yearRecap,
  type YearRecap,
} from "@/lib/reading-stats"
import { getSubgenreStyle } from "@/lib/subgenres"
import { formatRelativeDate } from "@/lib/scoring"
import { bookEngagementPrompt } from "@/lib/expansion"

type Tab = "queue" | "pace" | "recap"

export interface ReadingProgressPatch {
  pages?: number
  current_page?: number
  started_date?: string
}

interface ReadingLogDrawerProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Every book, including read and cataloged ones. */
  books: ScoredBook[]
  taste: TasteData
  todayIso: string | null
  onReorderQueue: (orderedIds: string[]) => void
  onStartReading: (bookId: string) => void
  onFinish: (bookId: string) => void
  onUpdateProgress: (bookId: string, patch: ReadingProgressPatch) => void
  onOpenBook: (bookId: string) => void
}

export function ReadingLogDrawer({
  open,
  onOpenChange,
  books,
  taste,
  todayIso,
  onReorderQueue,
  onStartReading,
  onFinish,
  onUpdateProgress,
  onOpenBook,
}: ReadingLogDrawerProps) {
  const [tab, setTab] = React.useState<Tab>("queue")
  const today = todayIso ?? "2026-12-08"

  return (
    <Drawer open={open} onOpenChange={onOpenChange} side="right">
      <DrawerBackdrop className="bg-black/30" />
      <DrawerContent className="flex h-full w-full max-w-md flex-col gap-4 border-l border-neutral-200 bg-white p-6 dark:border-neutral-800 dark:bg-neutral-950">
        <div className="flex items-start justify-between gap-4">
          <div>
            <DrawerTitle className="text-lg font-semibold">Reading Log</DrawerTitle>
            <DrawerDescription className="text-xs text-neutral-500">
              Your to-read queue, reading pace and the year in orbit.
            </DrawerDescription>
          </div>
          <DrawerClose data-variant="ghost" className="h-8 px-2 text-xs">
            Done
          </DrawerClose>
        </div>

        <SegmentedControl
          aria-label="Reading log view"
          value={tab}
          onValueChange={(v) => {
            if (v) setTab(v as Tab)
          }}
        >
          <SegmentedControlIndicator />
          <SegmentedControlItem value="queue">Queue</SegmentedControlItem>
          <SegmentedControlItem value="pace">Pace</SegmentedControlItem>
          <SegmentedControlItem value="recap">Year in orbit</SegmentedControlItem>
        </SegmentedControl>

        <div className="min-h-0 flex-1 overflow-y-auto pr-1">
          {tab === "queue" && (
            <QueueView
              books={books}
              today={today}
              onReorderQueue={onReorderQueue}
              onStartReading={onStartReading}
              onFinish={onFinish}
              onUpdateProgress={onUpdateProgress}
              onOpenBook={onOpenBook}
            />
          )}
          {tab === "pace" && <PaceView books={books} today={today} />}
          {tab === "recap" && <RecapView books={books} taste={taste} today={today} onOpenBook={onOpenBook} />}
        </div>
      </DrawerContent>
    </Drawer>
  )
}

/* ------------------------------------------------------------------ Queue */

function QueueView({
  books,
  today,
  onReorderQueue,
  onStartReading,
  onFinish,
  onUpdateProgress,
  onOpenBook,
}: {
  books: ScoredBook[]
  today: string
  onReorderQueue: (orderedIds: string[]) => void
  onStartReading: (bookId: string) => void
  onFinish: (bookId: string) => void
  onUpdateProgress: (bookId: string, patch: ReadingProgressPatch) => void
  onOpenBook: (bookId: string) => void
}) {
  const reading = books.filter((b) => b.reading_status === "reading")
  const queue = toReadQueue(books, (b) => b.match_score)
  const finished = books
    .filter((b) => b.reading_status === "read")
    .sort((a, b) => (b.read_date ?? "").localeCompare(a.read_date ?? ""))
    .slice(0, 8)
  const move = (index: number, by: -1 | 1) => {
    const ids = queue.map((b) => b.id)
    const j = index + by
    if (j < 0 || j >= ids.length) return
    ;[ids[index], ids[j]] = [ids[j], ids[index]]
    onReorderQueue(ids)
  }

  return (
    <div className="space-y-5">
      <section className="space-y-2" aria-labelledby="now-reading">
        <h3 id="now-reading" className="font-mono text-[11px] uppercase tracking-wider text-neutral-500">
          Now reading · {reading.length}
        </h3>
        {reading.length === 0 ? (
          <p className="rounded-lg border border-dashed border-neutral-200 p-3 text-xs text-neutral-500 dark:border-neutral-800">
            Nothing in progress. Start the top of your queue below.
          </p>
        ) : (
          <ul className="space-y-2">
            {reading.map((b) => (
              <ReadingRow
                key={b.id}
                book={b}
                books={books}
                today={today}
                onFinish={onFinish}
                onUpdateProgress={onUpdateProgress}
                onOpenBook={onOpenBook}
              />
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-2" aria-labelledby="up-next">
        <h3 id="up-next" className="font-mono text-[11px] uppercase tracking-wider text-neutral-500">
          Up next · {queue.length}
        </h3>
        {queue.length === 0 ? (
          <p className="rounded-lg border border-dashed border-neutral-200 p-3 text-xs text-neutral-500 dark:border-neutral-800">
            Mark books Want to Read in the dossier and they queue up here.
          </p>
        ) : (
          <ol className="queue-list space-y-1.5">
            {queue.map((b, i) => {
              const est = estimateFinish(b, books, today)
              return (
                <li key={b.id} className="queue-row flex items-center gap-2.5 rounded-lg border border-neutral-200 px-2.5 py-2 dark:border-neutral-800">
                  <span className="queue-ordinal font-mono text-xs tabular-nums text-neutral-400">
                    {String(i + 1).padStart(2, "0")}
                  </span>
                  <button
                    type="button"
                    onClick={() => onOpenBook(b.id)}
                    className="min-w-0 flex-1 text-left"
                  >
                    <span className="block truncate text-sm font-medium">{b.title}</span>
                    <span className="block truncate text-xs text-neutral-500">
                      {b.author}
                      {b.days_until_release !== null && b.days_until_release > 0
                        ? ` · ${formatRelativeDate(b.days_until_release, b.release_date)}`
                        : est
                          ? ` · ~${est.days} days to read`
                          : ""}
                    </span>
                  </button>
                  <span className="flex shrink-0 items-center gap-0.5">
                    <Button
                      data-variant="ghost"
                      className="size-7 p-0"
                      aria-label={`Move ${b.title} up`}
                      disabled={i === 0}
                      onClick={() => move(i, -1)}
                    >
                      <ArrowUpIcon className="size-3.5" />
                    </Button>
                    <Button
                      data-variant="ghost"
                      className="size-7 p-0"
                      aria-label={`Move ${b.title} down`}
                      disabled={i === queue.length - 1}
                      onClick={() => move(i, 1)}
                    >
                      <ArrowDownIcon className="size-3.5" />
                    </Button>
                    <Button
                      data-variant="outline"
                      className="h-7 gap-1 px-2 text-xs"
                      disabled={b.days_until_release !== null && b.days_until_release > 0}
                      title={
                        b.days_until_release !== null && b.days_until_release > 0
                          ? "Not out yet"
                          : undefined
                      }
                      onClick={() => onStartReading(b.id)}
                    >
                      <PlayIcon className="size-3" />
                      <span>Start</span>
                    </Button>
                  </span>
                </li>
              )
            })}
          </ol>
        )}
      </section>

      {finished.length > 0 && (
        <section className="space-y-2" aria-labelledby="recent-finished">
          <h3 id="recent-finished" className="font-mono text-[11px] uppercase tracking-wider text-neutral-500">
            Finished · Engagement Checklist ({finished.length})
          </h3>
          <ul className="space-y-1.5">
            {finished.map((b) => {
              const chip = bookEngagementPrompt(b, undefined, "TP")
              return (
                <li
                  key={b.id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-neutral-200 px-2.5 py-2 dark:border-neutral-800"
                >
                  <button
                    type="button"
                    onClick={() => onOpenBook(b.id)}
                    className="min-w-0 flex-1 text-left"
                  >
                    <span className="block truncate text-sm font-medium">{b.title}</span>
                    <span className="block truncate text-xs text-neutral-500">
                      {b.author}
                      {b.rating ? ` · ${b.rating.toFixed(1)}★` : ""}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenBook(b.id)}
                    className={`shrink-0 cursor-pointer rounded border px-2 py-0.5 font-mono text-[10px] ${
                      chip.kind === "complete"
                        ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-400"
                        : "border-cyan-500/40 bg-cyan-500/10 text-cyan-300 hover:border-cyan-400"
                    }`}
                  >
                    {chip.label}
                  </button>
                </li>
              )
            })}
          </ul>
        </section>
      )}
    </div>
  )
}

function NumberField({
  label,
  value,
  onCommit,
  max,
}: {
  label: string
  value?: number
  onCommit: (n: number | undefined) => void
  max?: number
}) {
  const [draft, setDraft] = React.useState(value ? String(value) : "")
  const commit = () => {
    const n = Math.round(Number(draft))
    if (!draft.trim()) onCommit(undefined)
    else if (Number.isFinite(n) && n >= 0) onCommit(max ? Math.min(n, max) : n)
  }
  return (
    <label className="flex items-center gap-1.5 text-[11px] text-neutral-500">
      <span className="font-mono uppercase">{label}</span>
      <input
        type="number"
        inputMode="numeric"
        min={0}
        max={max}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit()
        }}
        className="h-7 w-16 rounded-md border border-neutral-200 bg-transparent px-2 font-mono text-xs text-foreground outline-none focus:border-neutral-500 dark:border-neutral-800"
      />
    </label>
  )
}

function ReadingRow({
  book,
  books,
  today,
  onFinish,
  onUpdateProgress,
  onOpenBook,
}: {
  book: ScoredBook
  books: BookRecord[]
  today: string
  onFinish: (bookId: string) => void
  onUpdateProgress: (bookId: string, patch: ReadingProgressPatch) => void
  onOpenBook: (bookId: string) => void
}) {
  const est = estimateFinish(book, books, today)
  const progress =
    book.pages && book.pages > 0
      ? Math.min(1, (book.current_page ?? 0) / book.pages)
      : null
  return (
    <li className="reading-row space-y-2 rounded-lg border border-neutral-200 p-3 dark:border-neutral-800">
      <div className="flex items-start justify-between gap-2">
        <button type="button" onClick={() => onOpenBook(book.id)} className="min-w-0 text-left">
          <span className="block truncate text-sm font-medium">{book.title}</span>
          <span className="block truncate text-xs text-neutral-500">
            {book.author}
            {book.started_date ? ` · since ${book.started_date}` : ""}
          </span>
        </button>
        <Button
          data-variant="outline"
          className="h-7 shrink-0 gap-1 px-2 text-xs"
          onClick={() => onFinish(book.id)}
        >
          <BookCheckIcon className="size-3.5" />
          <span>Finished</span>
        </Button>
      </div>
      <div
        className="pace-track"
        role="progressbar"
        aria-label={`Progress through ${book.title}`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={progress === null ? undefined : Math.round(progress * 100)}
      >
        <span className="pace-fill" style={{ "--p": progress ?? 0 } as React.CSSProperties} />
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <NumberField
          key={`p-${book.current_page ?? ""}`}
          label="Page"
          value={book.current_page}
          max={book.pages}
          onCommit={(n) => onUpdateProgress(book.id, { current_page: n })}
        />
        <NumberField
          key={`n-${book.pages ?? ""}`}
          label="of"
          value={book.pages}
          onCommit={(n) => onUpdateProgress(book.id, { pages: n })}
        />
        <span className="ml-auto font-mono text-[11px] text-neutral-500">
          {est
            ? est.days === 0
              ? "Done at this pace"
              : `ETA ${est.date.slice(5)} · ${est.days}d${est.basis === "median-duration" ? " (typical)" : ""}`
            : "Add pages for an ETA"}
        </span>
      </div>
    </li>
  )
}

/* ------------------------------------------------------------------- Pace */

function PaceView({ books, today }: { books: BookRecord[]; today: string }) {
  const series = weeklyPages(books, today, 12)
  const pace = pagesPerWeek(books, today, 8)
  const durations = finishDurations(books)
  const med = median(durations)
  const medianDays = med === null ? null : Math.ceil(med)
  const year = Number(today.slice(0, 4))
  const thisYear = yearRecap(books, year)
  const max = Math.max(1, ...series.map((w) => w.pages))
  const [hover, setHover] = React.useState<number | null>(null)
  const hasPages = series.some((w) => w.pages > 0)

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-3 gap-2">
        <Stat k="Pages / week" v={pace ? pace.toFixed(0) : "—"} sub="last 8 weeks" />
        <Stat k={`Read in ${year}`} v={String(thisYear.books.length)} sub={thisYear.pages ? `${thisYear.pages.toLocaleString()} pages` : "books"} />
        <Stat k="Days / book" v={medianDays ? String(medianDays) : "—"} sub="median" />
      </div>

      <section className="space-y-2" aria-labelledby="weekly-pages">
        <div className="flex items-baseline justify-between">
          <h3 id="weekly-pages" className="font-mono text-[11px] uppercase tracking-wider text-neutral-500">
            Pages per week · 12 weeks
          </h3>
          <span className="font-mono text-[11px] tabular-nums text-neutral-500" aria-live="polite">
            {hover !== null
              ? `Week of ${series[hover].start.slice(5)}: ${series[hover].pages} pages`
              : ""}
          </span>
        </div>
        {hasPages ? (
          <>
            <div className="pace-chart" onMouseLeave={() => setHover(null)} aria-hidden="true">
              {series.map((w, i) => (
                <span
                  key={w.start}
                  className="pace-bar-hit"
                  onMouseEnter={() => setHover(i)}
                  data-active={hover === i || undefined}
                >
                  <span
                    className="pace-bar"
                    style={{ "--h": w.pages / max, "--i": i } as React.CSSProperties}
                  />
                </span>
              ))}
            </div>
            <table className="sr-only">
              <caption>Pages read per week</caption>
              <tbody>
                {series.map((w) => (
                  <tr key={w.start}>
                    <th scope="row">Week of {w.start}</th>
                    <td>{w.pages}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        ) : (
          <p className="rounded-lg border border-dashed border-neutral-200 p-3 text-xs text-neutral-500 dark:border-neutral-800">
            Pace needs page counts. Add pages (and the page you&apos;re on) to
            books in Now reading, and finished books with a start date count
            too.
          </p>
        )}
      </section>

      <p className="text-[11px] leading-relaxed text-neutral-500">
        Each book&apos;s pages are spread evenly over the days you read it, so a
        long book raises several weeks a little instead of one week a lot. ETAs
        divide remaining pages by this pace; without page counts they use the
        median days your finished books took.
      </p>
    </div>
  )
}

function Stat({ k, v, sub }: { k: string; v: string; sub: string }) {
  return (
    <div className="readout-tile rounded-lg border border-neutral-200 px-2.5 py-2 dark:border-neutral-800">
      <div className="font-mono text-[10px] uppercase text-neutral-500">{k}</div>
      <div className="mt-0.5 font-mono text-xl font-semibold tabular-nums">{v}</div>
      <div className="text-[10px] text-neutral-500">{sub}</div>
    </div>
  )
}

/* ------------------------------------------------------------------ Recap */

function RecapView({
  books,
  taste,
  today,
  onOpenBook,
}: {
  books: BookRecord[]
  taste: TasteData
  today: string
  onOpenBook: (bookId: string) => void
}) {
  const currentYear = Number(today.slice(0, 4))
  const years = React.useMemo(() => {
    const ys = recapYears(books)
    return ys.includes(currentYear) ? ys : [currentYear, ...ys]
  }, [books, currentYear])
  const [year, setYear] = React.useState(currentYear)
  const recap = yearRecap(books, year)

  return (
    <div className="space-y-4">
      {years.length > 1 && (
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Recap year">
          {years.map((y) => (
            <Button
              key={y}
              data-variant={y === year ? "solid" : "outline"}
              className="h-7 px-2.5 font-mono text-xs"
              aria-pressed={y === year}
              onClick={() => setYear(y)}
            >
              {y}
            </Button>
          ))}
        </div>
      )}

      {recap.books.length === 0 ? (
        <p className="rounded-lg border border-dashed border-neutral-200 p-4 text-center text-xs text-neutral-500 dark:border-neutral-800">
          No finished books logged for {year} yet. Each one you mark Read joins
          this year&apos;s orbit.
        </p>
      ) : (
        <>
          <RecapOrbit recap={recap} onOpenBook={onOpenBook} />
          <div className="grid grid-cols-3 gap-2">
            <Stat k="Books" v={String(recap.books.length)} sub={recap.pages ? `${recap.pages.toLocaleString()} pages` : "finished"} />
            <Stat k="Avg rating" v={recap.averageRating ? `${recap.averageRating.toFixed(1)}★` : "—"} sub={`${recap.ratedCount} rated`} />
            <Stat k="Award winners" v={String(recap.awardWinners.length)} sub={`${recap.awardNominees.length} nominated`} />
          </div>

          {recap.genres.length > 0 && (
            <section className="space-y-1.5" aria-labelledby="recap-genres">
              <h3 id="recap-genres" className="font-mono text-[11px] uppercase tracking-wider text-neutral-500">
                Subgenres
              </h3>
              <ul className="space-y-1">
                {recap.genres.map((g) => {
                  const st = getSubgenreStyle(g.tag)
                  return (
                    <li key={g.tag} className="flex items-center gap-2 text-xs">
                      <span className="w-36 shrink-0 truncate">{taste.tag_weights[g.tag]?.label ?? g.tag}</span>
                      <span className="recap-genre-track flex-1">
                        <span
                          className="recap-genre-bar"
                          style={{ "--w": g.count / recap.books.length, background: st.hex } as React.CSSProperties}
                        />
                      </span>
                      <span className="w-5 text-right font-mono tabular-nums text-neutral-500">{g.count}</span>
                    </li>
                  )
                })}
              </ul>
            </section>
          )}

          {(recap.topRated || recap.awardWinners.length > 0) && (
            <section className="space-y-1.5 text-xs">
              {recap.topRated && (
                <p>
                  <span className="font-mono text-[10px] uppercase text-neutral-500">Brightest star </span>
                  <button type="button" className="font-medium underline-offset-4 hover:underline" onClick={() => onOpenBook(recap.topRated!.id)}>
                    {recap.topRated.title}
                  </button>{" "}
                  <span className="text-amber-600 dark:text-amber-400">{recap.topRated.rating?.toFixed(1)}★</span>
                </p>
              )}
              {recap.awardWinners.length > 0 && (
                <p className="flex flex-wrap items-center gap-x-1.5">
                  <TrophyIcon className="size-3.5 text-[var(--honor-won)]" />
                  {recap.awardWinners.map((b, i) => (
                    <span key={b.id}>
                      <button type="button" className="underline-offset-4 hover:underline" onClick={() => onOpenBook(b.id)}>
                        {b.title}
                      </button>
                      {i < recap.awardWinners.length - 1 ? "," : ""}
                    </span>
                  ))}
                </p>
              )}
            </section>
          )}
        </>
      )}
    </div>
  )
}

/*
 * The year as a solar system. Each finished book is a body on a ring whose
 * angle is the day it was finished (January at the top, clockwise) and whose
 * distance from the sun falls with its rating: 5★ books sit at perihelion,
 * unrated ones on the outer ring. Colour is the book's primary subgenre;
 * award winners wear an amber halo. The rings drift slowly unless the reader
 * asked for reduced motion (handled in CSS).
 */
function RecapOrbit({ recap, onOpenBook }: { recap: YearRecap; onOpenBook: (id: string) => void }) {
  const size = 280
  const c = size / 2
  const rMin = 38
  const rMax = 124
  const radiusFor = (rating?: number) =>
    rating && rating > 0 ? rMin + ((5 - rating) / 4.5) * (rMax - rMin - 14) : rMax
  const startOfYear = Date.UTC(recap.year, 0, 1)
  const daysInYear = (Date.UTC(recap.year + 1, 0, 1) - startOfYear) / 86_400_000

  return (
    <figure className="recap-orbit">
      <svg viewBox={`0 0 ${size} ${size}`} className="w-full" role="img" aria-labelledby="recap-orbit-title">
        <title id="recap-orbit-title">
          {`${recap.books.length} books finished in ${recap.year}, placed by finish date and rating`}
        </title>
        {[1, 2, 3, 4, 5].map((stars) => (
          <circle key={stars} cx={c} cy={c} r={radiusFor(stars)} className="recap-ring" />
        ))}
        <circle cx={c} cy={c} r={rMax} className="recap-ring recap-ring--outer" />
        {["J", "F", "M", "A", "M", "J", "J", "A", "S", "O", "N", "D"].map((m, i) => {
          const a = (i / 12) * 2 * Math.PI - Math.PI / 2
          return (
            <text key={i} x={c + Math.cos(a) * (rMax + 10)} y={c + Math.sin(a) * (rMax + 10)} className="recap-month" textAnchor="middle" dominantBaseline="central">
              {m}
            </text>
          )
        })}
        <circle cx={c} cy={c} r={11} className="recap-sun" />
        <g className="recap-bodies">
          {recap.books.map((b, i) => {
            const d = new Date(`${b.read_date}T00:00:00Z`).getTime()
            const frac = Math.min(1, Math.max(0, (d - startOfYear) / 86_400_000 / daysInYear))
            const a = frac * 2 * Math.PI - Math.PI / 2
            const r = radiusFor(b.rating ?? undefined)
            const x = c + Math.cos(a) * r
            const y = c + Math.sin(a) * r
            const st = getSubgenreStyle(b.tags?.[0])
            const won = (b.honors ?? []).some((h) => h.result === "won")
            const body = 4 + Math.min(4, (b.pages ?? 300) / 150)
            return (
              <g
                key={b.id}
                className="recap-body"
                style={{ "--i": i } as React.CSSProperties}
                role="button"
                tabIndex={0}
                aria-label={`${b.title}, finished ${b.read_date}${b.rating ? `, ${b.rating} stars` : ""}`}
                onClick={() => onOpenBook(b.id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") onOpenBook(b.id)
                }}
              >
                <title>{`${b.title} · ${b.read_date}${b.rating ? ` · ${b.rating}★` : ""}`}</title>
                <circle cx={x} cy={y} r={body + 6} fill="transparent" />
                {won && <circle cx={x} cy={y} r={body + 3} className="recap-halo" />}
                <circle cx={x} cy={y} r={body} fill={st.hex} className="recap-planet" />
              </g>
            )
          })}
        </g>
      </svg>
      <figcaption className="mt-1 flex flex-wrap justify-center gap-x-3 font-mono text-[10px] text-neutral-500">
        <span>Closer = higher rating</span>
        <span>Angle = month finished</span>
        <span className="inline-flex items-center gap-1">
          <BookOpenIcon className="size-3" /> size = pages
        </span>
      </figcaption>
    </figure>
  )
}
