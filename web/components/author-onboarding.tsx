"use client"

import * as React from "react"
import {
  AlertCircleIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  BookOpenIcon,
  CheckIcon,
  CloudIcon,
  CompassIcon,
  CopyIcon,
  DownloadIcon,
  FolderOpenIcon,
  GlobeIcon,
  HardDriveIcon,
  KeyRoundIcon,
  Link2Icon,
  Loader2Icon,
  LockIcon,
  OrbitIcon,
  PlusIcon,
  RefreshCwIcon,
  ScaleIcon,
  SearchIcon,
  SparklesIcon,
  UploadIcon,
  UserIcon,
  XIcon,
} from "lucide-react"
import type { Author, AuthorTier, PairSide, TasteData } from "@/lib/types"
import { ARCHETYPES } from "@/lib/calibration"
import type { ArchetypeMatchup } from "@/lib/model"
import { getSubgenreStyle } from "@/lib/subgenres"
import { REBEL_PATCHES, subgenreEmblemPath } from "@/lib/assets"
import { AUTHOR_GOAL_MIN, suggestExpansionAuthors } from "@/lib/expansion"
import {
  DEFAULT_EDITION_LANGUAGE,
  EDITION_LANGUAGES,
  type EditionLanguage,
  type LiveAuthorHit,
  canonicalAuthorId,
  findCanonicalAuthor,
  mapSubjectsToTags,
  searchAuthorsLive,
} from "@/lib/live-catalog"
import { buildMagicSyncLink, isValidSyncKey } from "@/lib/cloud-sync"

export interface StarterAuthor {
  name: string
  tags: string[]
  shelf: string
  notableWork?: string
}

export const STARTER_POOL: StarterAuthor[] = [
  // Hard SF & Deep Time
  { name: "Alastair Reynolds", tags: ["hard-sf", "space-opera", "post-human-ai", "cosmology"], shelf: "Hard SF & Deep Time", notableWork: "Revelation Space" },
  { name: "Stephen Baxter", tags: ["hard-sf", "cosmology", "space-opera", "first-contact"], shelf: "Hard SF & Deep Time", notableWork: "Xeelee Sequence" },
  { name: "Andy Weir", tags: ["hard-sf", "first-contact", "near-future-tech"], shelf: "Hard SF & Deep Time", notableWork: "Project Hail Mary" },
  { name: "Greg Egan", tags: ["hard-sf", "post-human-ai", "cosmology"], shelf: "Hard SF & Deep Time", notableWork: "Diaspora" },
  { name: "Cixin Liu", tags: ["hard-sf", "first-contact", "cosmology"], shelf: "Hard SF & Deep Time", notableWork: "The Three-Body Problem" },
  { name: "Neal Stephenson", tags: ["hard-sf", "near-future-tech", "climate-sf", "speculative-history"], shelf: "Hard SF & Deep Time", notableWork: "Anathem" },
  { name: "Peter Watts", tags: ["hard-sf", "first-contact", "alien-biology-uplift", "post-human-ai"], shelf: "Hard SF & Deep Time", notableWork: "Blindsight" },
  { name: "Ted Chiang", tags: ["hard-sf", "first-contact", "speculative-history"], shelf: "Hard SF & Deep Time", notableWork: "Exhalation" },

  // Grand Space Opera
  { name: "James S. A. Corey", tags: ["space-opera", "hard-sf", "political-imperial-sf", "first-contact"], shelf: "Grand Space Opera", notableWork: "The Expanse" },
  { name: "Peter F. Hamilton", tags: ["space-opera", "post-human-ai", "hard-sf"], shelf: "Grand Space Opera", notableWork: "Pandora's Star" },
  { name: "Adrian Tchaikovsky", tags: ["alien-biology-uplift", "space-opera", "hard-sf", "first-contact"], shelf: "Grand Space Opera", notableWork: "Children of Time" },
  { name: "Iain M. Banks", tags: ["space-opera", "post-human-ai", "political-imperial-sf"], shelf: "Grand Space Opera", notableWork: "Consider Phlebas" },
  { name: "Christopher Ruocchio", tags: ["space-opera", "political-imperial-sf", "cosmology"], shelf: "Grand Space Opera", notableWork: "Empire of Silence" },
  { name: "Ann Leckie", tags: ["space-opera", "post-human-ai", "political-imperial-sf"], shelf: "Grand Space Opera", notableWork: "Ancillary Justice" },
  { name: "Vernor Vinge", tags: ["space-opera", "hard-sf", "post-human-ai", "cosmology"], shelf: "Grand Space Opera", notableWork: "A Fire Upon the Deep" },
  { name: "Gareth L. Powell", tags: ["space-opera", "post-human-ai"], shelf: "Grand Space Opera", notableWork: "Embers of War" },

  // Imperial, AI & Near-Future
  { name: "Arkady Martine", tags: ["political-imperial-sf", "space-opera", "first-contact"], shelf: "Imperial, AI & Near-Future", notableWork: "A Memory Called Empire" },
  { name: "Yoon Ha Lee", tags: ["space-opera", "political-imperial-sf"], shelf: "Imperial, AI & Near-Future", notableWork: "Ninefox Gambit" },
  { name: "Cory Doctorow", tags: ["near-future-tech", "political-imperial-sf", "speculative-history"], shelf: "Imperial, AI & Near-Future", notableWork: "Walkaway" },
  { name: "Ian McDonald", tags: ["near-future-tech", "political-imperial-sf", "space-opera", "climate-sf"], shelf: "Imperial, AI & Near-Future", notableWork: "Luna: New Moon" },
  { name: "William Gibson", tags: ["near-future-tech", "post-human-ai"], shelf: "Imperial, AI & Near-Future", notableWork: "Neuromancer" },
  { name: "Ken Liu", tags: ["near-future-tech", "post-human-ai", "speculative-history"], shelf: "Imperial, AI & Near-Future", notableWork: "The Paper Menagerie" },
  { name: "Derek Künsken", tags: ["hard-sf", "space-opera", "post-human-ai"], shelf: "Imperial, AI & Near-Future", notableWork: "The Quantum Magician" },
  { name: "Malka Older", tags: ["political-imperial-sf", "near-future-tech", "cozy-humanist-sf"], shelf: "Imperial, AI & Near-Future", notableWork: "Infomocracy" },

  // Humanist, Bio & Climate SF
  { name: "Becky Chambers", tags: ["cozy-humanist-sf", "space-opera", "first-contact"], shelf: "Humanist, Bio & Climate SF", notableWork: "The Long Way to a Small, Angry Planet" },
  { name: "Martha Wells", tags: ["cozy-humanist-sf", "post-human-ai", "space-opera"], shelf: "Humanist, Bio & Climate SF", notableWork: "All Systems Red" },
  { name: "John Scalzi", tags: ["space-opera", "cozy-humanist-sf", "near-future-tech"], shelf: "Humanist, Bio & Climate SF", notableWork: "Old Man's War" },
  { name: "Kim Stanley Robinson", tags: ["climate-sf", "hard-sf", "political-imperial-sf", "near-future-tech"], shelf: "Humanist, Bio & Climate SF", notableWork: "Red Mars" },
  { name: "Ray Nayler", tags: ["first-contact", "alien-biology-uplift", "near-future-tech", "climate-sf"], shelf: "Humanist, Bio & Climate SF", notableWork: "The Mountain in the Sea" },
  { name: "Paolo Bacigalupi", tags: ["climate-sf", "near-future-tech"], shelf: "Humanist, Bio & Climate SF", notableWork: "The Windup Girl" },
  { name: "Ursula K. Le Guin", tags: ["cozy-humanist-sf", "political-imperial-sf", "first-contact"], shelf: "Humanist, Bio & Climate SF", notableWork: "The Left Hand of Darkness" },
  { name: "Emily Tesh", tags: ["space-opera", "political-imperial-sf", "cozy-humanist-sf"], shelf: "Humanist, Bio & Climate SF", notableWork: "Some Desperate Glory" },
]

const SHELVES = [
  "Hard SF & Deep Time",
  "Grand Space Opera",
  "Imperial, AI & Near-Future",
  "Humanist, Bio & Climate SF",
]

type OnboardingStep = "profile" | "quiz" | "authors"

interface SelectedAuthorEntry {
  name: string
  tags: string[]
  tier: AuthorTier
  notable_works?: string[]
  similar_to?: string[]
  aliases?: string[]
}

export interface AuthorOnboardingProps {
  open: boolean
  isFirstLaunch?: boolean
  canClose?: boolean
  knownTagKeys?: string[]
  taste?: TasteData
  curatedBookCount?: number
  /** Current tracked authors — pre-seeded when reopening the wizard to refine the roster. */
  existingAuthors?: Author[]
  /** Curated showcase author metadata for canonical ID, tags, notable works & similar_to linkage. */
  catalogAuthors?: Author[]
  profileName?: string
  profilePatchId?: string
  preferredLanguage?: EditionLanguage
  cloudSyncKey?: string
  onLinkCloudKey?: (rawKey: string) => Promise<boolean>
  linkedFileName?: string | null
  supportsDiskMemory?: boolean
  onChangeProfileName?: (name: string) => void
  onChangeProfilePatch?: (patchId: string) => void
  onChangePreferredLanguage?: (lang: EditionLanguage) => void
  onLinkNewMemoryFile?: () => void
  onOpenMemoryFile?: () => void
  onImportArchive?: (file: File) => void
  onExportArchive?: () => void
  onRecordMatchup?: (pair: { a: PairSide; b: PairSide; winner: "a" | "b" }) => void
  onOpenChange: (open: boolean) => void
  onComplete: (picked: Author[], resetBooks: boolean) => void
  onLoadShowcase?: () => void
}

function seedSelectedFromExisting(existing: Author[] | undefined, isFirstLaunch: boolean): Map<string, SelectedAuthorEntry> {
  const map = new Map<string, SelectedAuthorEntry>()
  if (isFirstLaunch || !existing?.length) return map
  for (const a of existing) {
    if (a.tier === "muted") continue
    map.set(a.id, {
      name: a.name,
      tags: [...(a.tags ?? [])],
      tier: a.tier,
      notable_works: a.notable_works?.length ? [...a.notable_works] : undefined,
      similar_to: a.similar_to?.length ? [...a.similar_to] : undefined,
      aliases: a.aliases?.length ? [...a.aliases] : undefined,
    })
  }
  return map
}

export function AuthorOnboarding({
  open,
  isFirstLaunch = false,
  canClose,
  knownTagKeys = [],
  taste,
  curatedBookCount,
  existingAuthors,
  catalogAuthors = [],
  profileName = "",
  profilePatchId = "patch-1",
  preferredLanguage = DEFAULT_EDITION_LANGUAGE,
  cloudSyncKey = "",
  onLinkCloudKey,
  linkedFileName = null,
  supportsDiskMemory = false,
  onChangeProfileName,
  onChangeProfilePatch,
  onChangePreferredLanguage,
  onLinkNewMemoryFile,
  onOpenMemoryFile,
  onImportArchive,
  onExportArchive,
  onRecordMatchup,
  onOpenChange,
  onComplete,
  onLoadShowcase,
}: AuthorOnboardingProps) {
  const [step, setStep] = React.useState<OnboardingStep>(isFirstLaunch ? "profile" : "authors")
  const [copiedCloud, setCopiedCloud] = React.useState<"key" | "link" | null>(null)
  const [restoreKeyInput, setRestoreKeyInput] = React.useState("")
  const [restoringCloud, setRestoringCloud] = React.useState(false)
  const [restoreKeyError, setRestoreKeyError] = React.useState<string | null>(null)
  const [quizIndex, setQuizIndex] = React.useState(0)
  const [quizPicks, setQuizPicks] = React.useState<Record<string, "a" | "b">>({})
  const [selected, setSelected] = React.useState<Map<string, SelectedAuthorEntry>>(() =>
    seedSelectedFromExisting(existingAuthors, isFirstLaunch)
  )
  const [query, setQuery] = React.useState("")
  const [liveHits, setLiveHits] = React.useState<LiveAuthorHit[]>([])
  const [searchedQuery, setSearchedQuery] = React.useState("")
  const [searching, setSearching] = React.useState(false)
  const [searchError, setSearchError] = React.useState<string | null>(null)
  const [retryNonce, setRetryNonce] = React.useState(0)
  const [activeHitIdx, setActiveHitIdx] = React.useState(0)
  const [justAdded, setJustAdded] = React.useState<string | null>(null)
  const [activeShelf, setActiveShelf] = React.useState<string>(SHELVES[0])
  const [resetBooks, setResetBooks] = React.useState(isFirstLaunch)
  const importInputRef = React.useRef<HTMLInputElement>(null)
  const searchInputRef = React.useRef<HTMLInputElement>(null)
  const addedTimerRef = React.useRef<number | null>(null)

  const activeStep: OnboardingStep = isFirstLaunch ? step : "authors"
  const allowClose = canClose ?? !isFirstLaunch
  const trimmedQuery = query.trim()

  const flashAdded = React.useCallback((label: string) => {
    setJustAdded(label)
    if (addedTimerRef.current) window.clearTimeout(addedTimerRef.current)
    addedTimerRef.current = window.setTimeout(() => setJustAdded(null), 2200)
  }, [])

  React.useEffect(() => {
    return () => {
      if (addedTimerRef.current) window.clearTimeout(addedTimerRef.current)
    }
  }, [])

  // Live debounced Open Library search across millions of authors worldwide
  React.useEffect(() => {
    if (!open || activeStep !== "authors" || trimmedQuery.length < 2) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      setSearching(true)
      setSearchError(null)
      searchAuthorsLive(trimmedQuery, controller.signal)
        .then((hits) => {
          if (!controller.signal.aborted) {
            setLiveHits(hits)
            setSearchedQuery(trimmedQuery)
            setActiveHitIdx(0)
            setSearching(false)
          }
        })
        .catch((err) => {
          if (!controller.signal.aborted && (err as Error)?.name !== "AbortError") {
            setLiveHits([])
            setSearchedQuery(trimmedQuery)
            setSearchError("Open Library is temporarily slow — retry or click Add Exact below.")
            setSearching(false)
          }
        })
    }, 220)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [trimmedQuery, open, activeStep, retryNonce])

  // Escape closes the modal only when not dismissing an active search query
  React.useEffect(() => {
    if (!open || !allowClose) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (activeStep === "authors" && query.trim().length > 0) return
        onOpenChange(false)
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [open, allowClose, onOpenChange, activeStep, query])

  const knownCatalog = React.useMemo<Author[]>(() => {
    const byId = new Map<string, Author>()
    for (const a of catalogAuthors) byId.set(a.id, a)
    for (const a of existingAuthors ?? []) {
      if (!byId.has(a.id)) byId.set(a.id, a)
    }
    return [...byId.values()]
  }, [catalogAuthors, existingAuthors])

  const selectedAsAuthors = React.useMemo<Author[]>(
    () =>
      [...selected.entries()].map(([id, a]) => ({
        id,
        name: a.name,
        tier: a.tier,
        affinity: a.tier === "core" ? 5 : 4,
        tags: a.tags,
        notable_works: a.notable_works ?? [],
        similar_to: a.similar_to ?? [],
        ...(a.aliases?.length ? { aliases: a.aliases } : {}),
      })),
    [selected]
  )

  const expansionSuggestions = React.useMemo(() => {
    if (selectedAsAuthors.length < 3 || !taste) return []
    const pool = [
      ...knownCatalog.map((a) => ({
        id: a.id,
        name: a.name,
        tags: a.tags,
        notable_works: a.notable_works,
        similar_to: a.similar_to,
      })),
      ...STARTER_POOL.map((s) => ({
        id: canonicalAuthorId(s.name),
        name: s.name,
        tags: s.tags,
        notableWork: s.notableWork,
      })),
    ]
    return suggestExpansionAuthors({
      authors: selectedAsAuthors,
      taste,
      candidatePool: pool,
      limit: 4,
    })
  }, [selectedAsAuthors, taste, knownCatalog])

  const isQueryActive = activeStep === "authors" && trimmedQuery.length >= 2
  const shownLiveHits = isQueryActive && searchedQuery === trimmedQuery ? liveHits : []
  const shownSearchError = isQueryActive && searchedQuery === trimmedQuery ? searchError : null
  const isSearching = isQueryActive && (searching || searchedQuery !== trimmedQuery) && !shownSearchError
  const showDropdown =
    isQueryActive &&
    (isSearching || shownLiveHits.length > 0 || Boolean(shownSearchError) || searchedQuery === trimmedQuery)

  if (!open) return null

  const count = selected.size
  const goalMin = AUTHOR_GOAL_MIN
  const goalReached = count >= goalMin
  const progressPct = Math.min(100, (count / goalMin) * 100)
  const currentDuel: ArchetypeMatchup = ARCHETYPES[quizIndex % ARCHETYPES.length]
  const quizCompletedCount = Object.keys(quizPicks).length

  const resolveEntry = (input: {
    name: string
    key?: string
    tags?: string[]
    topWork?: string
    alternateNames?: string[]
  }): { id: string; entry: SelectedAuthorEntry } => {
    const clean = input.name.trim()
    const canonical = findCanonicalAuthor(clean, knownCatalog, input.alternateNames ?? [])
    const id = canonical?.id ?? canonicalAuthorId(clean, input.key)
    const mergedTags = [...new Set([...(canonical?.tags ?? []), ...(input.tags ?? [])])]
    const notable = [
      ...new Set([
        ...(canonical?.notable_works ?? []),
        ...(input.topWork ? [input.topWork] : []),
      ]),
    ]
    const aliases = [
      ...new Set([
        ...(canonical?.aliases ?? []),
        ...(input.alternateNames ?? []),
        ...(canonical && canonical.name.toLowerCase() !== clean.toLowerCase() ? [clean] : []),
      ]),
    ]
    return {
      id,
      entry: {
        name: canonical?.name ?? clean,
        tags: mergedTags,
        // Watchlist by default (plan J3): core adds +0.5★ to every book by the
        // author before any evidence, so onboarding twenty authors as core
        // lifted the whole catalogue. Toggle to core here, or rate one of their
        // books ≥ 4.5★ (lib/expansion.ts promotes).
        tier: "watchlist",
        ...(notable.length > 0 ? { notable_works: notable } : {}),
        ...(canonical?.similar_to?.length ? { similar_to: [...canonical.similar_to] } : {}),
        ...(aliases.length > 0 ? { aliases } : {}),
      },
    }
  }

  const handleQuizChoose = (side: "a" | "b") => {
    setQuizPicks((prev) => ({ ...prev, [currentDuel.id]: side }))
    onRecordMatchup?.({
      a: { title: currentDuel.a.title, tags: currentDuel.a.tags },
      b: { title: currentDuel.b.title, tags: currentDuel.b.tags },
      winner: side,
    })
    window.setTimeout(() => {
      if (quizIndex + 1 < ARCHETYPES.length) {
        setQuizIndex((i) => i + 1)
      } else {
        setStep("authors")
      }
    }, 340)
  }

  const toggleStarterAuthor = (name: string, tags: string[], notableWork?: string) => {
    const { id, entry } = resolveEntry({ name, tags, topWork: notableWork })
    setSelected((prev) => {
      const next = new Map(prev)
      if (next.has(id)) {
        next.delete(id)
      } else {
        next.set(id, entry)
        flashAdded(`Added ${entry.name}`)
      }
      return next
    })
  }

  const addLiveHit = (hit: LiveAuthorHit) => {
    const mapped = mapSubjectsToTags(hit.subjects, knownTagKeys)
    const { id, entry } = resolveEntry({
      name: hit.name,
      key: hit.key,
      tags: mapped,
      topWork: hit.topWork,
      alternateNames: hit.alternateNames,
    })
    if (selected.has(id)) {
      flashAdded(`${entry.name} is already on your list`)
      setQuery("")
      setLiveHits([])
      setSearchedQuery("")
      searchInputRef.current?.focus()
      return
    }
    setSelected((prev) => {
      const next = new Map(prev)
      next.set(id, entry)
      return next
    })
    flashAdded(`Added ${entry.name}`)
    setQuery("")
    setLiveHits([])
    setSearchedQuery("")
    setActiveHitIdx(0)
    searchInputRef.current?.focus()
  }

  const addExactQuery = () => {
    const clean = query.trim()
    if (!clean) return
    const { id, entry } = resolveEntry({ name: clean })
    setSelected((prev) => {
      if (prev.has(id)) return prev
      const next = new Map(prev)
      next.set(id, entry)
      return next
    })
    flashAdded(`Added ${entry.name}`)
    setQuery("")
    setLiveHits([])
    setSearchedQuery("")
    setActiveHitIdx(0)
    searchInputRef.current?.focus()
  }

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!trimmedQuery) return
    if (shownLiveHits.length > 0 && activeHitIdx >= 0 && activeHitIdx < shownLiveHits.length) {
      addLiveHit(shownLiveHits[activeHitIdx])
      return
    }
    addExactQuery()
  }

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape" && query.length > 0) {
      e.preventDefault()
      e.stopPropagation()
      setQuery("")
      setLiveHits([])
      setSearchedQuery("")
      return
    }
    if (!showDropdown) return
    const totalOptions = shownLiveHits.length + 1 // +1 for "Add exact" row at bottom
    if (e.key === "ArrowDown") {
      e.preventDefault()
      setActiveHitIdx((i) => (i + 1) % totalOptions)
    } else if (e.key === "ArrowUp") {
      e.preventDefault()
      setActiveHitIdx((i) => (i - 1 + totalOptions) % totalOptions)
    }
  }

  const toggleTier = (id: string) => {
    setSelected((prev) => {
      const next = new Map(prev)
      const cur = next.get(id)
      if (cur) {
        next.set(id, { ...cur, tier: cur.tier === "core" ? "watchlist" : "core" })
      }
      return next
    })
  }

  const removeAuthor = (id: string) => {
    setSelected((prev) => {
      const next = new Map(prev)
      next.delete(id)
      return next
    })
  }

  const handleFinishAuthors = () => {
    if (selected.size === 0) return
    onComplete(selectedAsAuthors, resetBooks)
    onOpenChange(false)
  }

  const stepOrder: { id: OnboardingStep; num: string; label: string }[] = [
    { id: "profile", num: "1", label: "Profile & Save" },
    { id: "quiz", num: "2", label: "Taste Quiz" },
    { id: "authors", num: "3", label: "Choose Authors" },
  ]

  const nordicLangs = EDITION_LANGUAGES.filter((l) => l.group === "nordic")
  const moreLangs = EDITION_LANGUAGES.filter((l) => l.group === "more")
  const allLang = EDITION_LANGUAGES.find((l) => l.group === "all")

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="perihelion-onboarding-title"
      className="fixed inset-0 z-70 grid place-items-center bg-[#02040a]/88 p-4 backdrop-blur-sm"
      onClick={(e) => {
        if (e.target === e.currentTarget && allowClose) onOpenChange(false)
      }}
    >
      <div className="relative flex max-h-[92dvh] w-[min(95vw,54rem)] flex-col overflow-hidden rounded-xl border border-cyan-400/30 bg-gradient-to-b from-[#0b1222] via-[#070b15] to-[#04060d] text-slate-100 shadow-[0_0_60px_-12px_rgba(34,211,238,0.28)]">
        {/* Subtle holographic corner telemetry brackets */}
        <span aria-hidden="true" className="pointer-events-none absolute top-0 left-0 size-4 rounded-tl-xl border-t-2 border-l-2 border-cyan-400/70" />
        <span aria-hidden="true" className="pointer-events-none absolute top-0 right-0 size-4 rounded-tr-xl border-t-2 border-r-2 border-amber-400/70" />
        <span aria-hidden="true" className="pointer-events-none absolute bottom-0 left-0 size-4 rounded-bl-xl border-b-2 border-l-2 border-amber-400/50" />
        <span aria-hidden="true" className="pointer-events-none absolute right-0 bottom-0 size-4 rounded-br-xl border-r-2 border-b-2 border-cyan-400/50" />

        {/* Hidden file upload fallback for importing an existing profile */}
        <input
          ref={importInputRef}
          type="file"
          accept=".json,application/json"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0]
            if (file) onImportArchive?.(file)
            e.target.value = ""
          }}
        />

        {/* Top Stepper Bar (First-Boot Guided Flow) */}
        {isFirstLaunch && (
          <div className="relative z-10 flex items-center justify-between gap-2 border-b border-slate-800/90 bg-[#060a14]/90 px-6 py-3">
            <div className="flex flex-wrap items-center gap-2 sm:gap-3">
              {stepOrder.map((s, idx) => {
                const active = activeStep === s.id
                const past =
                  (activeStep === "quiz" && idx === 0) || (activeStep === "authors" && idx < 2)
                return (
                  <React.Fragment key={s.id}>
                    {idx > 0 && <span className="hidden h-px w-5 bg-slate-700/70 sm:inline-block" />}
                    <button
                      type="button"
                      onClick={() => setStep(s.id)}
                      className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[10px] tracking-wider uppercase transition-colors ${
                        active
                          ? "border-amber-400/80 bg-amber-500/15 text-amber-100 shadow-[0_0_14px_-4px_rgba(251,146,60,0.6)]"
                          : past
                            ? "border-emerald-500/55 bg-emerald-950/50 text-emerald-200"
                            : "border-slate-700/70 bg-slate-900/70 text-slate-400 hover:border-cyan-500/40 hover:text-slate-200"
                      }`}
                    >
                      <span className="flex size-4 items-center justify-center rounded-full bg-black/50 text-[9px] font-bold">
                        {past ? <CheckIcon className="size-2.5" /> : s.num}
                      </span>
                      <span>{s.label}</span>
                    </button>
                  </React.Fragment>
                )
              })}
            </div>

            <div className="flex items-center gap-2">
              {linkedFileName && (
                <span className="hidden items-center gap-1.5 rounded-full border border-emerald-500/50 bg-emerald-950/60 px-2.5 py-0.5 font-mono text-[9.5px] text-emerald-200 sm:inline-flex">
                  <span className="size-1.5 rounded-full bg-emerald-400" />
                  {linkedFileName}
                </span>
              )}
              {allowClose && (
                <button
                  type="button"
                  onClick={() => onOpenChange(false)}
                  aria-label="Close setup wizard"
                  className="cursor-pointer rounded p-1 text-slate-400 hover:bg-white/5 hover:text-white"
                >
                  <XIcon className="size-4" />
                </button>
              )}
            </div>
          </div>
        )}

        {/* ============================================================
            STEP 1: CREATE PROFILE, LANGUAGE ACCESSIBILITY & SAVE FILE
            ============================================================ */}
        {activeStep === "profile" && (
          <>
            <div className="relative z-10 border-b border-slate-800/85 px-6 pt-6 pb-4">
              <p className="font-mono text-[10px] tracking-[0.22em] text-cyan-400 uppercase">
                Welcome to PERIHELION · Step 1 of 3
              </p>
              <h2
                id="perihelion-onboarding-title"
                className="font-display mt-1 text-2xl font-bold tracking-wide text-white sm:text-3xl"
              >
                Create Your Profile
              </h2>
              <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-slate-400">
                Perihelion automatically backs up your authors, ratings, and taste calibration using zero-knowledge
                encrypted Cloud Sync—no account, no login, and no save files to juggle.
              </p>
            </div>

            <div className="relative z-10 flex flex-1 flex-col gap-5 overflow-y-auto px-6 py-5">
              {/* Profile Name + Mission Patch */}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-[1fr_auto] sm:items-end">
                <div className="space-y-1.5">
                  <label
                    htmlFor="perihelion-profile-name"
                    className="flex items-center gap-1.5 font-mono text-[10px] font-semibold tracking-[0.16em] text-cyan-300 uppercase"
                  >
                    <UserIcon className="size-3.5" />
                    <span>Your Callsign / Reader Name (Optional)</span>
                  </label>
                  <input
                    id="perihelion-profile-name"
                    type="text"
                    value={profileName}
                    onChange={(e) => onChangeProfileName?.(e.target.value)}
                    placeholder="e.g. David, Alex, Commander Nova..."
                    className="h-11 w-full rounded-lg border border-cyan-500/35 bg-[#050811] px-3.5 text-sm text-white outline-none placeholder:text-slate-500 focus:border-amber-400/80"
                  />
                </div>

                {onChangeProfilePatch && (
                  <div className="space-y-1.5">
                    <span className="block font-mono text-[10px] font-semibold tracking-[0.16em] text-slate-400 uppercase">
                      Mission Patch
                    </span>
                    <div className="flex items-center gap-1.5">
                      {REBEL_PATCHES.map((patch) => {
                        const isPicked = profilePatchId === patch.id
                        return (
                          <button
                            key={patch.id}
                            type="button"
                            title={patch.label}
                            aria-label={`Select ${patch.label} insignia`}
                            aria-pressed={isPicked}
                            onClick={() => onChangeProfilePatch(patch.id)}
                            className={`neuro-socket flex size-10 cursor-pointer items-center justify-center overflow-hidden rounded-lg p-1 transition-all ${
                              isPicked
                                ? "ring-2 ring-cyan-400 ring-offset-1 ring-offset-[#070b15]"
                                : "opacity-65 hover:opacity-100"
                            }`}
                          >
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img src={patch.src} alt={patch.label} className="size-full object-contain" />
                          </button>
                        )
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* Compact Accessibility Option: Reading & Edition Language */}
              {onChangePreferredLanguage && (
                <div className="flex flex-col gap-2 rounded-lg border border-slate-800 bg-[#060b16]/90 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <label
                      htmlFor="perihelion-edition-language"
                      className="flex items-center gap-1.5 font-mono text-[10px] font-semibold tracking-[0.16em] text-cyan-300 uppercase"
                    >
                      <GlobeIcon className="size-3.5" />
                      <span>Reading &amp; Edition Language</span>
                    </label>
                    <p id="perihelion-edition-language-help" className="mt-0.5 text-[11px] leading-snug text-slate-400">
                      Defaults to English to keep duplicate translations off your radar. Change anytime in Settings.
                    </p>
                  </div>
                  <select
                    id="perihelion-edition-language"
                    aria-describedby="perihelion-edition-language-help"
                    value={preferredLanguage}
                    onChange={(e) => onChangePreferredLanguage(e.target.value as EditionLanguage)}
                    className="h-9 shrink-0 cursor-pointer rounded-md border border-cyan-500/35 bg-[#050811] px-2.5 text-xs text-slate-100 outline-none focus:border-amber-400/80 sm:w-56"
                  >
                    <option value="eng">English (Default)</option>
                    <optgroup label="Nordic Languages">
                      {nordicLangs.map((l) => (
                        <option key={l.code} value={l.code}>
                          {l.label}
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label="More Languages">
                      {moreLangs.map((l) => (
                        <option key={l.code} value={l.code}>
                          {l.label}
                        </option>
                      ))}
                    </optgroup>
                    {allLang && (
                      <optgroup label="Multi-language">
                        <option value={allLang.code}>{allLang.label}</option>
                      </optgroup>
                    )}
                  </select>
                </div>
              )}

              {/* Automatic Encrypted Cloud Sync Card */}
              <div className="rounded-xl border border-emerald-500/35 bg-gradient-to-b from-emerald-950/30 to-[#070d19]/95 p-4 shadow-inner">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2 font-mono text-[10.5px] font-semibold tracking-[0.14em] text-emerald-300 uppercase">
                      <LockIcon className="size-4 text-emerald-400" />
                      <span>Automatic Encrypted Cloud Sync</span>
                    </div>
                    <p className="mt-1 text-xs leading-relaxed text-slate-300/90">
                      Everything encrypts in your browser with your private Sync Key before syncing—no account or file
                      saving required. Save this key or magic link to sync another device anytime.
                    </p>
                  </div>
                  <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/45 bg-emerald-950/60 px-2.5 py-0.5 font-mono text-[9.5px] text-emerald-200">
                    <CloudIcon className="size-3" />
                    Active
                  </span>
                </div>

                {cloudSyncKey && (
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <div className="flex min-w-0 flex-1 items-center justify-between gap-2 rounded-lg border border-slate-700/80 bg-[#04070f] px-3 py-2">
                      <code className="truncate font-mono text-[11px] tracking-wider text-cyan-200 select-all">
                        {cloudSyncKey}
                      </code>
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard?.writeText(cloudSyncKey).then(() => {
                            setCopiedCloud("key")
                            window.setTimeout(() => setCopiedCloud((cur) => (cur === "key" ? null : cur)), 1800)
                          })
                        }}
                        className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded bg-cyan-500/15 px-2 py-0.5 font-mono text-[9.5px] text-cyan-200 uppercase hover:bg-cyan-500/30"
                      >
                        {copiedCloud === "key" ? <CheckIcon className="size-3 text-emerald-300" /> : <CopyIcon className="size-3" />}
                        {copiedCloud === "key" ? "Copied" : "Copy Key"}
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard?.writeText(buildMagicSyncLink(cloudSyncKey)).then(() => {
                          setCopiedCloud("link")
                          window.setTimeout(() => setCopiedCloud((cur) => (cur === "link" ? null : cur)), 1800)
                        })
                      }}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-cyan-400/45 bg-cyan-500/15 px-3 py-2 font-mono text-[10px] font-semibold text-cyan-100 uppercase hover:border-cyan-300 hover:bg-cyan-500/25"
                    >
                      {copiedCloud === "link" ? <CheckIcon className="size-3.5 text-emerald-300" /> : <Link2Icon className="size-3.5" />}
                      {copiedCloud === "link" ? "Link Copied!" : "Copy Magic Link"}
                    </button>
                  </div>
                )}

                {onLinkCloudKey && (
                  <form
                    onSubmit={async (e) => {
                      e.preventDefault()
                      if (!isValidSyncKey(restoreKeyInput)) {
                        setRestoreKeyError("Paste a valid 24-character Sync Key or Magic Sync Link.")
                        return
                      }
                      setRestoringCloud(true)
                      setRestoreKeyError(null)
                      const ok = await onLinkCloudKey(restoreKeyInput)
                      setRestoringCloud(false)
                      if (ok) {
                        setRestoreKeyInput("")
                        onOpenChange(false)
                      } else {
                        setRestoreKeyError("No profile found for that key (or key mismatch).")
                      }
                    }}
                    className="mt-3 flex flex-col gap-1.5 border-t border-emerald-500/20 pt-3 sm:flex-row sm:items-center"
                  >
                    <div className="flex items-center gap-1.5 font-mono text-[10px] text-amber-200/90 uppercase sm:shrink-0">
                      <KeyRoundIcon className="size-3.5 text-amber-300" />
                      <span>Returning?</span>
                    </div>
                    <input
                      type="text"
                      value={restoreKeyInput}
                      onChange={(e) => {
                        setRestoreKeyInput(e.target.value)
                        setRestoreKeyError(null)
                      }}
                      placeholder="Paste existing Sync Key or Magic Link to restore..."
                      className="h-9 min-w-0 flex-1 rounded-md border border-slate-700/80 bg-[#050811] px-3 font-mono text-[11px] text-white outline-none placeholder:text-slate-500 focus:border-amber-400/80"
                    />
                    <button
                      type="submit"
                      disabled={restoringCloud || !restoreKeyInput.trim()}
                      className="h-9 shrink-0 cursor-pointer rounded-md border border-amber-400/70 bg-amber-500/20 px-3.5 font-mono text-[10px] font-semibold text-amber-100 uppercase hover:bg-amber-500/35 disabled:opacity-50"
                    >
                      {restoringCloud ? "Restoring…" : "Restore Profile"}
                    </button>
                  </form>
                )}
                {restoreKeyError && <p className="mt-1.5 text-[11px] text-rose-300">{restoreKeyError}</p>}

                {/* Quiet optional offline JSON backup links */}
                <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-800/80 pt-2.5 text-[11px] text-slate-400">
                  <span className="font-mono text-[9.5px] uppercase text-slate-500">Optional offline file:</span>
                  {supportsDiskMemory && onLinkNewMemoryFile && (
                    <button
                      type="button"
                      onClick={() => onLinkNewMemoryFile()}
                      className="inline-flex cursor-pointer items-center gap-1 font-mono text-[10px] text-slate-300 hover:text-amber-200"
                    >
                      <HardDriveIcon className="size-3" />
                      {linkedFileName ? `Linked (${linkedFileName})` : "Link Disk File"}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      if (supportsDiskMemory && onOpenMemoryFile) {
                        onOpenMemoryFile()
                      } else {
                        importInputRef.current?.click()
                      }
                    }}
                    className="inline-flex cursor-pointer items-center gap-1 font-mono text-[10px] text-slate-300 hover:text-cyan-200"
                  >
                    {supportsDiskMemory ? <FolderOpenIcon className="size-3" /> : <UploadIcon className="size-3" />}
                    Import .json
                  </button>
                  {onExportArchive && (
                    <button
                      type="button"
                      onClick={() => onExportArchive()}
                      className="inline-flex cursor-pointer items-center gap-1 font-mono text-[10px] text-slate-300 hover:text-cyan-200"
                    >
                      <DownloadIcon className="size-3" />
                      Download .json
                    </button>
                  )}
                </div>
              </div>
            </div>

            <div className="relative z-10 flex flex-wrap items-center justify-between gap-3 border-t border-slate-800/85 px-6 py-4">
              <button
                type="button"
                onClick={() => setStep("quiz")}
                className="cursor-pointer font-mono text-[10.5px] text-slate-400 hover:text-cyan-200"
              >
                {cloudSyncKey ? "Cloud Sync active — ready!" : linkedFileName ? "File linked — ready!" : "Continue to Taste Quiz"}
              </button>

              <button
                type="button"
                onClick={() => setStep("quiz")}
                className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-orange-400/70 bg-gradient-to-b from-orange-600 to-amber-700 px-5 py-2.5 font-mono text-[11px] font-semibold tracking-wider text-white uppercase shadow-[0_0_24px_-4px_rgba(249,115,22,0.55)] transition-all hover:from-orange-500 hover:to-amber-600"
              >
                <span>Next: Quick Taste Quiz</span>
                <ArrowRightIcon className="size-3.5" />
              </button>
            </div>
          </>
        )}

        {/* ============================================================
            STEP 2: QUICK 4-QUESTION TASTE QUIZ
            ============================================================ */}
        {activeStep === "quiz" && (
          <>
            <div className="relative z-10 border-b border-slate-800/85 px-6 pt-6 pb-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-mono text-[10px] tracking-[0.22em] text-cyan-400 uppercase">
                  Step 2 of 3 · Quick Taste Quiz ({Math.min(quizIndex + 1, ARCHETYPES.length)} of {ARCHETYPES.length})
                </p>
                <div className="flex items-center gap-1.5">
                  {ARCHETYPES.map((m, idx) => {
                    const done = Boolean(quizPicks[m.id])
                    const cur = idx === quizIndex % ARCHETYPES.length
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setQuizIndex(idx)}
                        aria-label={`Question ${idx + 1}`}
                        className={`h-2 cursor-pointer rounded-full transition-all ${
                          cur
                            ? "w-7 bg-amber-400 shadow-[0_0_10px_rgba(251,191,36,0.65)]"
                            : done
                              ? "w-4 bg-cyan-400"
                              : "w-3 bg-slate-700"
                        }`}
                      />
                    )
                  })}
                </div>
              </div>
              <h2
                id="perihelion-onboarding-title"
                className="font-display mt-1 text-2xl font-bold tracking-wide text-white sm:text-3xl"
              >
                Which Sci-Fi Signal Pulls Stronger?
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-slate-400">
                Pick one side in each quick pair to calibrate your Bayesian taste vector right from the start.
                {quizCompletedCount > 0 ? ` (${quizCompletedCount} of ${ARCHETYPES.length} answered)` : ""}
              </p>
            </div>

            <div className="relative z-10 flex flex-1 flex-col justify-center gap-4 overflow-y-auto px-6 py-5">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                {(["a", "b"] as const).map((sideKey) => {
                  const side = currentDuel[sideKey]
                  const primaryStyle = getSubgenreStyle(side.tags[0])
                  const PrimaryIcon = primaryStyle.icon
                  const medSrc = subgenreEmblemPath(side.tags[0])
                  const isPicked = quizPicks[currentDuel.id] === sideKey
                  return (
                    <button
                      key={`${currentDuel.id}-${sideKey}`}
                      type="button"
                      data-picked={isPicked ? "true" : undefined}
                      onClick={() => handleQuizChoose(sideKey)}
                      className={`group relative flex min-h-[215px] cursor-pointer flex-col justify-between rounded-xl border p-5 text-left transition-all ${
                        isPicked
                          ? "border-amber-400/90 bg-gradient-to-b from-amber-500/18 to-[#0b1222] shadow-[0_0_30px_-6px_rgba(251,146,60,0.45)]"
                          : "border-slate-700/80 bg-gradient-to-b from-[#0d1527] to-[#060a14] hover:border-cyan-400/70 hover:shadow-[0_0_26px_-8px_rgba(34,211,238,0.4)]"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-center gap-3">
                          <div
                            className="neuro-socket flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-full border p-0.5"
                            style={{ borderColor: primaryStyle.border }}
                          >
                            {medSrc ? (
                              /* eslint-disable-next-line @next/next/no-img-element */
                              <img src={medSrc} alt="" aria-hidden="true" className="h-full w-full rounded-full object-contain" />
                            ) : (
                              <PrimaryIcon className="size-5" style={{ color: primaryStyle.hex }} />
                            )}
                          </div>
                          <div>
                            <span className="font-mono text-[9.5px] tracking-[0.2em] text-cyan-400 uppercase">
                              Signal {sideKey.toUpperCase()}
                            </span>
                            <h3 className="font-display mt-0.5 text-lg leading-tight font-bold text-white group-hover:text-amber-200">
                              {side.title}
                            </h3>
                          </div>
                        </div>

                        <span
                          className={`flex size-8 shrink-0 items-center justify-center rounded-full border transition-all ${
                            isPicked
                              ? "border-amber-300 bg-orange-600 text-white"
                              : "border-slate-700 bg-[#070c17] text-cyan-300 group-hover:border-amber-400/70 group-hover:text-amber-300"
                          }`}
                        >
                          {isPicked ? <CheckIcon className="size-3.5" /> : <OrbitIcon className="size-3.5" />}
                        </span>
                      </div>

                      <div className="mt-3 space-y-2.5">
                        <p className="font-mono text-xs text-slate-300">{side.sub}</p>
                        <div className="flex flex-wrap gap-1.5">
                          {side.tags.map((t) => (
                            <span
                              key={t}
                              className="inline-flex items-center gap-1 rounded-full border border-slate-700/80 bg-[#050912]/90 px-2.5 py-0.5 font-mono text-[9.5px] text-slate-200"
                            >
                              <span
                                className="size-1.5 rounded-full"
                                style={{ backgroundColor: getSubgenreStyle(t).hex }}
                              />
                              {taste?.tag_weights?.[t]?.label ?? t.replace(/-/g, " ")}
                            </span>
                          ))}
                        </div>
                      </div>

                      <div className="mt-4 flex items-center justify-between border-t border-slate-800/90 pt-2.5 font-mono text-[9.5px] tracking-[0.12em] uppercase">
                        <span className={isPicked ? "text-amber-300" : "text-slate-400 group-hover:text-cyan-300"}>
                          {isPicked ? "Locked In!" : "Choose This Vector"}
                        </span>
                        <ScaleIcon className="size-3 text-slate-500" />
                      </div>
                    </button>
                  )
                })}
              </div>
            </div>

            <div className="relative z-10 flex flex-wrap items-center justify-between gap-3 border-t border-slate-800/85 px-6 py-4">
              <button
                type="button"
                onClick={() => setStep("profile")}
                className="inline-flex cursor-pointer items-center gap-1.5 font-mono text-[10.5px] text-slate-400 uppercase hover:text-white"
              >
                <ArrowLeftIcon className="size-3.5" />
                Back to Profile
              </button>

              <button
                type="button"
                onClick={() => setStep("authors")}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-cyan-400/45 bg-cyan-950/40 px-4 py-2 font-mono text-[10.5px] tracking-wider text-cyan-100 uppercase hover:border-cyan-300 hover:bg-cyan-900/50"
              >
                <span>{quizCompletedCount >= ARCHETYPES.length ? "Next: Choose Authors" : "Skip Quiz → Choose Authors"}</span>
                <ArrowRightIcon className="size-3.5" />
              </button>
            </div>
          </>
        )}

        {/* ============================================================
            STEP 3: BUILD / REFINE FLEXIBLE AUTHOR ROSTER (20+ GOAL MIN)
            ============================================================ */}
        {activeStep === "authors" && (
          <>
            <div className="relative z-10 flex items-start justify-between gap-4 border-b border-slate-800/85 px-6 pt-5 pb-4">
              <div>
                <p className="font-mono text-[10px] tracking-[0.22em] text-cyan-400 uppercase">
                  {isFirstLaunch ? "Step 3 of 3 · Build Your Radar" : "PERIHELION · Refine Author Roster"}
                </p>
                <h2
                  id="perihelion-onboarding-title"
                  className="font-display mt-1 text-2xl font-bold tracking-wide text-white sm:text-3xl"
                >
                  {isFirstLaunch ? "Build Your Favorite Author Roster" : "Refine & Expand Your Authors"}
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-slate-400">
                  Aim for at least <strong className="text-slate-200">{goalMin} authors</strong> to anchor your radar—add as
                  many more as you want, and keep refining anytime. Perihelion tracks their releases and gently suggests
                  new voices without forcing them.
                </p>
              </div>
              {allowClose && !isFirstLaunch && (
                <button
                  type="button"
                  onClick={() => onOpenChange(false)}
                  aria-label="Close"
                  className="cursor-pointer rounded p-1.5 text-slate-400 hover:bg-white/5 hover:text-white"
                >
                  <XIcon className="size-4" />
                </button>
              )}
            </div>

            <div className="relative z-10 flex flex-1 flex-col gap-4 overflow-y-auto px-6 py-4">
              {/* Soft Goal Minimum Progress Bar (No Hard Cap) */}
              <div className="shrink-0 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
                  <span className="text-slate-300">
                    Selected Authors{" "}
                    <span className="text-slate-500">
                      ({goalReached ? "no limit — add as many as you like" : `goal minimum: ${goalMin}`})
                    </span>
                  </span>
                  <span className={`font-semibold ${goalReached ? "text-emerald-300" : "text-amber-300"}`}>
                    {goalReached ? `✓ ${count} selected (${goalMin}+ goal reached)` : `${count} / ${goalMin} goal`}
                  </span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-900">
                  <div
                    className={`h-full transition-all duration-300 ${
                      goalReached
                        ? "bg-gradient-to-r from-emerald-500 via-teal-400 to-cyan-400"
                        : "bg-gradient-to-r from-orange-500 via-amber-400 to-cyan-400"
                    }`}
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
              </div>

              {/* Live Global Open Library Author Search */}
              <div className="relative shrink-0">
                <form onSubmit={handleSearchSubmit} className="flex gap-2">
                  <div className="relative flex-1">
                    <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-cyan-400/80" />
                    <input
                      ref={searchInputRef}
                      type="text"
                      value={query}
                      onChange={(e) => {
                        const val = e.target.value
                        setQuery(val)
                        setActiveHitIdx(0)
                        if (val.trim().length < 2) {
                          setLiveHits([])
                          setSearchedQuery("")
                          setSearchError(null)
                          setSearching(false)
                        }
                      }}
                      onKeyDown={handleSearchKeyDown}
                      aria-label="Search Open Library for any author"
                      placeholder="Search any author on Earth (e.g. Iain M. Banks, Octavia Butler, Dennis E. Taylor)..."
                      className="h-10 w-full rounded-lg border border-cyan-500/35 bg-[#050811] pr-16 pl-9 text-sm text-white outline-none placeholder:text-slate-500 focus:border-amber-400/80"
                    />
                    <div className="absolute top-1/2 right-2.5 flex -translate-y-1/2 items-center gap-1.5">
                      {isSearching && <Loader2Icon className="size-3.5 animate-spin text-cyan-400" />}
                      {query.length > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setQuery("")
                            setLiveHits([])
                            setSearchedQuery("")
                            searchInputRef.current?.focus()
                          }}
                          aria-label="Clear search"
                          className="cursor-pointer rounded p-0.5 text-slate-400 hover:bg-white/10 hover:text-white"
                        >
                          <XIcon className="size-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={addExactQuery}
                    disabled={!trimmedQuery}
                    className="inline-flex h-10 shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-cyan-400/45 bg-cyan-950/45 px-3.5 font-mono text-[10.5px] tracking-wider text-cyan-100 uppercase hover:border-amber-400/70 hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <PlusIcon className="size-3.5" />
                    Add Exact
                  </button>
                </form>

                {/* Instant Confirmation Whisper */}
                {justAdded && (
                  <div
                    role="status"
                    aria-live="polite"
                    className="mt-1.5 inline-flex items-center gap-1.5 rounded-md border border-emerald-500/45 bg-emerald-950/60 px-2.5 py-1 font-mono text-[10.5px] text-emerald-200"
                  >
                    <CheckIcon className="size-3.5 text-emerald-400" />
                    <span>{justAdded}</span>
                  </div>
                )}

                {showDropdown && (
                  <div
                    role="listbox"
                    aria-label="Open Library author matches"
                    className="mt-1.5 max-h-60 overflow-y-auto rounded-lg border border-cyan-500/40 bg-[#060b16] p-1.5 shadow-2xl"
                  >
                    <div className="flex items-center justify-between gap-2 px-2 py-1 font-mono text-[9px] tracking-[0.16em] text-cyan-400 uppercase">
                      <span className="inline-flex items-center gap-1.5">
                        <GlobeIcon className="size-3" />
                        <span>Open Library Global Matches</span>
                      </span>
                      <span className="text-slate-500">Click or press Enter to add</span>
                    </div>

                    {isSearching && shownLiveHits.length === 0 && (
                      <div className="flex items-center gap-2 px-2.5 py-3 text-xs text-slate-400">
                        <Loader2Icon className="size-3.5 animate-spin text-cyan-400" />
                        <span>Searching Open Library for &ldquo;{trimmedQuery}&rdquo;…</span>
                      </div>
                    )}

                    {shownSearchError && (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-500/35 bg-amber-950/30 px-2.5 py-2 text-xs text-amber-200">
                        <span className="inline-flex items-center gap-1.5">
                          <AlertCircleIcon className="size-3.5 shrink-0 text-amber-400" />
                          {shownSearchError}
                        </span>
                        <button
                          type="button"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => {
                            setSearchError(null)
                            setSearchedQuery("")
                            setRetryNonce((n) => n + 1)
                          }}
                          className="inline-flex cursor-pointer items-center gap-1 rounded border border-amber-400/50 px-2 py-0.5 font-mono text-[10px] text-amber-100 uppercase hover:bg-amber-500/20"
                        >
                          <RefreshCwIcon className="size-3" />
                          Retry
                        </button>
                      </div>
                    )}

                    {!isSearching && !shownSearchError && shownLiveHits.length === 0 && searchedQuery === trimmedQuery && (
                      <div className="px-2.5 py-2 text-xs text-slate-400">
                        No Open Library author matched &ldquo;{trimmedQuery}&rdquo;.
                      </div>
                    )}

                    {shownLiveHits.length > 0 && (
                      <div className="space-y-1">
                        {shownLiveHits.map((hit, idx) => {
                          const { id } = resolveEntry({
                            name: hit.name,
                            key: hit.key,
                            alternateNames: hit.alternateNames,
                          })
                          const isPicked = selected.has(id)
                          const isHighlighted = idx === activeHitIdx
                          return (
                            <div
                              key={`${hit.key}-${idx}`}
                              role="option"
                              aria-selected={isHighlighted}
                              className={`flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 transition-colors ${
                                isPicked
                                  ? "border border-emerald-500/40 bg-emerald-950/35 text-emerald-100"
                                  : isHighlighted
                                    ? "bg-cyan-500/18 text-white ring-1 ring-cyan-400/45"
                                    : "text-slate-200 hover:bg-slate-800/80"
                              }`}
                            >
                              <button
                                type="button"
                                onMouseDown={(e) => e.preventDefault()}
                                onMouseEnter={() => setActiveHitIdx(idx)}
                                onClick={() => addLiveHit(hit)}
                                className="flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-3 text-left"
                              >
                                <div className="min-w-0">
                                  <div className="truncate text-xs font-semibold text-white">{hit.name}</div>
                                  <div className="truncate font-mono text-[10px] text-slate-400">
                                    {hit.topWork ? `Known for: ${hit.topWork}` : "Published author"}
                                    {hit.workCount > 0 ? ` · ${hit.workCount} works` : ""}
                                  </div>
                                </div>
                                {isPicked ? (
                                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-emerald-400/50 bg-emerald-900/60 px-2 py-0.5 font-mono text-[9.5px] text-emerald-200 uppercase">
                                    <CheckIcon className="size-3" />
                                    Added
                                  </span>
                                ) : (
                                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-cyan-400/45 bg-cyan-950/60 px-2 py-0.5 font-mono text-[9.5px] text-cyan-200 uppercase">
                                    <PlusIcon className="size-3" />
                                    Add
                                  </span>
                                )}
                              </button>
                              {isPicked && (
                                <button
                                  type="button"
                                  onMouseDown={(e) => e.preventDefault()}
                                  onClick={() => removeAuthor(id)}
                                  aria-label={`Remove ${hit.name}`}
                                  className="cursor-pointer rounded border border-white/10 px-1.5 py-1 font-mono text-[9px] text-slate-300 uppercase hover:border-rose-400/50 hover:bg-rose-950/50 hover:text-rose-200"
                                >
                                  Remove
                                </button>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    )}

                    {/* Always-available exact fallback row */}
                    <div className="mt-1 border-t border-slate-800/80 pt-1">
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onMouseEnter={() => setActiveHitIdx(shownLiveHits.length)}
                        onClick={addExactQuery}
                        className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors ${
                          activeHitIdx === shownLiveHits.length
                            ? "bg-amber-500/20 text-amber-100"
                            : "text-slate-300 hover:bg-slate-800/70"
                        }`}
                      >
                        <span className="truncate">
                          Add &ldquo;<strong className="text-white">{trimmedQuery}</strong>&rdquo; directly to my list
                        </span>
                        <PlusIcon className="size-3.5 shrink-0 text-amber-300" />
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Selected Authors Tray — ALWAYS visible right beneath search! */}
              {count > 0 && (
                <div className="shrink-0 space-y-1.5 rounded-lg border border-cyan-500/25 bg-[#060a14] p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[9.5px] tracking-wider text-slate-400 uppercase">
                    <span>Your List ({count}) — click a name to switch Core / Watchlist</span>
                    {count > 1 && (
                      <button
                        type="button"
                        onClick={() => setSelected(new Map())}
                        className="cursor-pointer text-slate-500 hover:text-rose-300"
                      >
                        Clear all
                      </button>
                    )}
                  </div>
                  <div className="flex max-h-32 flex-wrap gap-1.5 overflow-y-auto pr-1">
                    {[...selected.entries()].map(([id, a]) => (
                      <span
                        key={id}
                        className={`inline-flex items-center overflow-hidden rounded-md border font-mono text-[10px] ${
                          a.tier === "core"
                            ? "border-orange-500/65 bg-orange-950/50 text-orange-100"
                            : "border-cyan-500/40 bg-cyan-950/35 text-cyan-100"
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => toggleTier(id)}
                          className="inline-flex cursor-pointer items-center gap-1.5 px-2 py-0.5 hover:bg-white/5"
                          title="Click to toggle Core / Watchlist"
                        >
                          <span>{a.name}</span>
                          <span className="opacity-65">{a.tier === "core" ? "Core" : "Watch"}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => removeAuthor(id)}
                          aria-label={`Remove ${a.name}`}
                          className="cursor-pointer border-l border-white/10 px-1.5 py-0.5 text-slate-400 hover:bg-black/30 hover:text-white"
                        >
                          <XIcon className="size-2.5" />
                        </button>
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {/* Gentle Opt-In Expansion Suggestions (once ≥ 3 authors picked) */}
              {expansionSuggestions.length > 0 && (
                <div className="shrink-0 space-y-2 rounded-lg border border-cyan-500/20 bg-[#070d1a]/90 p-3">
                  <div className="flex items-center justify-between gap-2 font-mono text-[9.5px] tracking-[0.14em] text-cyan-300 uppercase">
                    <span className="inline-flex items-center gap-1.5">
                      <CompassIcon className="size-3.5 text-amber-300" />
                      <span>Expand Your Orbit · Optional Suggestions</span>
                    </span>
                    <span className="text-slate-500">Always opt-in</span>
                  </div>
                  <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                    {expansionSuggestions.map((s) => (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => toggleStarterAuthor(s.name, s.tags, s.notableWork)}
                        className="flex cursor-pointer items-center justify-between gap-2 rounded-md border border-slate-800 bg-[#060a14] px-2.5 py-2 text-left transition-colors hover:border-amber-400/55 hover:bg-[#0b1324]"
                      >
                        <div className="min-w-0">
                          <div className="truncate text-xs font-semibold text-slate-100">{s.name}</div>
                          <div className="truncate font-mono text-[9.5px] text-slate-400">{s.reason}</div>
                        </div>
                        <PlusIcon className="size-3.5 shrink-0 text-cyan-400" />
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Quick-Pick Starter Suggestions */}
              <div className="shrink-0 space-y-2 pt-1">
                <div className="font-mono text-[9.5px] tracking-[0.16em] text-slate-400 uppercase">
                  Or Quick-Pick Starter Sci-Fi Authors
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {SHELVES.map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => setActiveShelf(s)}
                      className={`cursor-pointer rounded-md border px-2.5 py-1 font-mono text-[10px] transition-colors ${
                        activeShelf === s
                          ? "border-amber-400/75 bg-amber-500/18 text-amber-100"
                          : "border-slate-700/80 bg-[#080d1a] text-slate-400 hover:border-cyan-400/50 hover:text-slate-200"
                      }`}
                    >
                      {s}
                    </button>
                  ))}
                </div>

                <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                  {STARTER_POOL.filter((a) => a.shelf === activeShelf).map((item) => {
                    const { id } = resolveEntry({ name: item.name })
                    const picked = selected.get(id)
                    return (
                      <button
                        key={id}
                        type="button"
                        onClick={() => toggleStarterAuthor(item.name, item.tags, item.notableWork)}
                        className={`flex cursor-pointer items-center justify-between gap-2 rounded-md border px-3 py-2 text-left transition-colors ${
                          picked
                            ? "border-amber-400/70 bg-amber-500/15 text-amber-50"
                            : "border-slate-800 bg-[#080d19] text-slate-300 hover:border-cyan-500/50 hover:text-white"
                        }`}
                      >
                        <span className="truncate text-xs font-medium">{item.name}</span>
                        {picked ? (
                          <CheckIcon className="size-3.5 shrink-0 text-amber-300" />
                        ) : (
                          <PlusIcon className="size-3.5 shrink-0 text-slate-500" />
                        )}
                      </button>
                    )
                  })}
                </div>
              </div>

              <label className="flex shrink-0 cursor-pointer items-center gap-2 text-xs text-slate-300">
                <input
                  type="checkbox"
                  checked={resetBooks}
                  onChange={(e) => setResetBooks(e.target.checked)}
                  className="rounded border-slate-600 bg-transparent accent-amber-500"
                />
                {isFirstLaunch
                  ? "Focus my radar on these chosen authors (fetches their books & covers live; expansion suggestions stay opt-in)"
                  : "Replace unrated starter books with only my chosen authors (always keeps rated, saved & read books)"}
              </label>

              {/* Gentle Save Reminder if user skipped linking a local file in Step 1 */}
              {isFirstLaunch && !linkedFileName && (
                <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-400/30 bg-amber-950/20 px-3 py-2 text-[11px] text-amber-100/90">
                  <span>
                    Haven&apos;t saved a backup file yet? You can link one now or anytime via{" "}
                    <strong className="text-amber-300">Save Profile</strong> in the top bar.
                  </span>
                  {supportsDiskMemory && onLinkNewMemoryFile && (
                    <button
                      type="button"
                      onClick={onLinkNewMemoryFile}
                      className="cursor-pointer rounded border border-amber-400/55 bg-amber-500/20 px-2.5 py-0.5 font-mono text-[9.5px] text-amber-100 uppercase hover:border-amber-300"
                    >
                      Link Save File
                    </button>
                  )}
                </div>
              )}
            </div>

            <div className="relative z-10 flex flex-wrap items-center justify-between gap-3 border-t border-slate-800/85 px-6 py-4">
              <div className="flex flex-wrap items-center gap-2.5">
                {isFirstLaunch && (
                  <button
                    type="button"
                    onClick={() => setStep("quiz")}
                    className="inline-flex cursor-pointer items-center gap-1 font-mono text-[10px] text-slate-400 uppercase hover:text-white"
                  >
                    <ArrowLeftIcon className="size-3" />
                    Quiz
                  </button>
                )}

                {onLoadShowcase ? (
                  <button
                    type="button"
                    onClick={() => {
                      onLoadShowcase()
                      onOpenChange(false)
                    }}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-cyan-400/40 bg-[#0a1324] px-3.5 py-2 font-mono text-[10.5px] tracking-wider text-cyan-200 uppercase transition-colors hover:border-cyan-300 hover:bg-cyan-950/60"
                  >
                    <BookOpenIcon className="size-3.5" />
                    Use Curated {curatedBookCount ? `${curatedBookCount}-Book ` : ""}Radar
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => onOpenChange(false)}
                    className="cursor-pointer font-mono text-xs text-slate-400 hover:text-white"
                  >
                    Cancel
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-3">
                {count > 0 && count < goalMin && (
                  <span className="hidden font-mono text-[10px] text-slate-400 sm:inline">
                    {goalMin - count} more for {goalMin}-author goal (or save now)
                  </span>
                )}
                <button
                  type="button"
                  disabled={count === 0}
                  onClick={handleFinishAuthors}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-orange-400/70 bg-gradient-to-b from-orange-600 to-amber-700 px-4 py-2 font-mono text-[10.5px] font-semibold tracking-wider text-white uppercase shadow-[0_0_24px_-4px_rgba(249,115,22,0.55)] transition-colors hover:from-orange-500 hover:to-amber-600 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <SparklesIcon className="size-3.5" />
                  Save {count} Author{count === 1 ? "" : "s"} &amp; Open Radar
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
