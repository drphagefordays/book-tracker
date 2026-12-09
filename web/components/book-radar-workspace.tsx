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
import { useShortcut, useShortcutHint } from "@ui-sdk/react/shortcuts"
import {
  Timeline,
  TimelineConnector,
  TimelineDescription,
  TimelineItem,
  TimelineMarker,
  TimelineTime,
  TimelineTitle,
} from "@ui-sdk/react/timeline"
import {
  Toast,
  ToastAction,
  ToastDescription,
  ToastRegion,
  ToastTitle,
  createToaster,
} from "@ui-sdk/react/toast"
import {
  BellIcon,
  BookPlusIcon,
  LibraryIcon,
  ListIcon,
  OrbitIcon,
  PlusIcon,
  CloudUploadIcon,
  SearchIcon,
  SlidersHorizontalIcon,
  SparklesIcon,
  StarIcon,
  UsersIcon,
  WaypointsIcon,
  XIcon,
} from "lucide-react"
import type {
  AuthorsData,
  AuthorTier,
  BooksData,
  ReadingStatus,
  RunsData,
  ScoredBook,
  TasteData,
} from "@/lib/types"
import {
  DNF_TASTE_DELTA,
  computeDiscoveryFocus,
  formatRelativeDate,
  localIsoDate,
  ratingTasteDelta,
  scoreBook,
  slugify,
} from "@/lib/scoring"
import { BookDossier } from "./book-dossier"
import { CalibrationDeck, TASTE_MATCHUPS, type TasteMatchup } from "./calibration-deck"
import { CommandPalette } from "./command-palette"
import { RatePrompt } from "./rate-prompt"
import {
  AuthorsDrawer,
  LogBookDrawer,
  ProfileDrawer,
  SyncDrawer,
  TasteDrawer,
  type LogBookInput,
  type SoftProfileMeta,
} from "./drawers"
import { firstSubgenreEmblem, patchSrcById, spritePath } from "@/lib/assets"
import { buildDynamicThemes, slugifyTheme } from "@/lib/themes"
import { SpriteAnimation } from "./sprite-animation"
import { DecodedText } from "./decoded-text"
import { OrbitalBridge } from "./orbital-bridge"
import { OrbitalTrajectory } from "./orbital-trajectory"
import { HonorPip } from "./honor-badge"
import { AwardWatchDrawer, type AlertTab } from "./award-watch"
import { FollowingPanel } from "./following-panel"
import {
  EMPTY_FOLLOWS,
  authorIdOf,
  collectFollowAlerts,
  loadFollows,
  markAlertsSeen,
  saveFollows,
  seriesKey,
  seriesOf,
  toggleAuthor,
  toggleSeries,
  type FollowState,
} from "@/lib/follows"
import { ReadingLogDrawer, type ReadingProgressPatch } from "./reading-log"
import { rankQueue } from "@/lib/reading-stats"
import {
  describeProbe,
  evidenceCounts,
  matchupTags,
  overallCertainty,
  pickMostInformative,
  probedTags,
  type Probe,
} from "@/lib/taste-uncertainty"
import { awardInfo, collectHonorAlerts, honorStageLabel, isWin } from "@/lib/honors"
import { TasteDrift } from "./taste-drift"
import { WildcardCard } from "./wildcard-card"
import { BookConstellation } from "./book-constellation"
import { LaunchSequence } from "./launch-sequence"
import { estimateFinish } from "@/lib/reading-stats"
import { recordTune } from "@/lib/taste-history"
import { getPrimarySubgenre, getSubgenreStyle } from "@/lib/subgenres"

const LOCAL_STATE_KEY = "perihelion_local_state_v1"
const PROFILES_INDEX_KEY = "perihelion_profiles_index_v1"
const ACTIVE_PROFILE_KEY = "perihelion_active_profile_v1"
const HONOR_SEEN_KEY = "perihelion_honor_seen_v1"

const DEFAULT_PROFILE: SoftProfileMeta = {
  id: "default",
  name: "David",
  createdAt: "2026-12-07",
  patchId: "patch-1",
}

const subscribeToNothing = () => () => {}

/*
 * Each upcoming release in the timeline gets a small orbit around its marker
 * that tightens as the release approaches (perihelion = closest approach).
 * The radius shrinks linearly over the last 120 days, and the period follows
 * Kepler's third law, T ∝ r^1.5, so closer releases also orbit faster.
 */
const MONTH_LABELS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
function waypointKey(iso?: string): string {
  return iso && iso.length >= 7 ? iso.slice(0, 7) : "tba"
}
function waypointLabel(key: string, todayIso: string | null): string {
  if (key === "tba") return "Date TBA"
  const label = `${MONTH_LABELS[Number(key.slice(5, 7)) - 1]} ${key.slice(0, 4)}`
  return todayIso?.startsWith(key) ? `${label} · Now` : label
}

const PROXIMITY_WINDOW_DAYS = 120
function orbitalProximity(days: number | null) {
  if (days === null || days < 0 || days > PROXIMITY_WINDOW_DAYS) return null
  const far = days / PROXIMITY_WINDOW_DAYS // 0 at release day … 1 at window edge
  const radius = 18 + far * 9
  return {
    radius: Math.round(radius * 10) / 10,
    period: Math.round(4 * Math.pow(radius / 18, 1.5) * 100) / 100,
    strength: Math.round((1 - far * 0.7) * 100) / 100,
  }
}

function profileStorageKey(profileId: string): string {
  return profileId === "default"
    ? LOCAL_STATE_KEY
    : `perihelion_profile_${profileId}_v1`
}

interface BookRadarWorkspaceProps {
  initialAuthors: AuthorsData
  initialTaste: TasteData
  initialBooks: BooksData
  initialRuns: RunsData
}

export function BookRadarWorkspace({
  initialAuthors,
  initialTaste,
  initialBooks,
  initialRuns,
}: BookRadarWorkspaceProps) {
  const [toaster] = React.useState(() => createToaster())
  React.useEffect(() => () => toaster.dismiss(), [toaster])

  const [authorsData, setAuthorsData] = React.useState<AuthorsData>(initialAuthors)
  const [tasteData, setTasteData] = React.useState<TasteData>(initialTaste)
  const [booksData, setBooksData] = React.useState<BooksData>(initialBooks)
  const [dirty, setDirty] = React.useState(false)

  const [tierFilter, setTierFilter] = React.useState<string>("all")
  const [sortBy, setSortBy] = React.useState<"date" | "score">("date")
  const [query, setQuery] = React.useState("")
  const [selectedBookId, setSelectedBookId] = React.useState<string | null>(
    initialBooks.books[0]?.id ?? null
  )

  const [calOpen, setCalOpen] = React.useState(false)
  const [dossierOpen, setDossierOpen] = React.useState(false)
  const [manifestOpen, setManifestOpen] = React.useState(false)
  const [lens, setLens] = React.useState<"trajectory" | "galaxy">("trajectory")
  const [activeThemeKey, setActiveThemeKey] = React.useState<string | null>(null)
  const [addingTheme, setAddingTheme] = React.useState(false)
  const [newThemeName, setNewThemeName] = React.useState("")
  const [brandDecodeKey, setBrandDecodeKey] = React.useState(0)
  const [boostWave, setBoostWave] = React.useState<{ bookId: string; seq: number } | null>(null)
  const [calMode, setCalMode] = React.useState<"triage" | "matchup">("triage")
  const [calIndex, setCalIndex] = React.useState(0)
  const [calDeltas, setCalDeltas] = React.useState<Record<string, number>>({})
  const [calRoundSeed, setCalRoundSeed] = React.useState(0)
  // The round's books are frozen at the first answer, so answering a card
  // (which takes it out of the pool) can't reshuffle the cards still to come.
  const [calFrozenIds, setCalFrozenIds] = React.useState<string[] | null>(null)
  const [calFrozenMatchups, setCalFrozenMatchups] = React.useState<string[] | null>(null)
  const [ratePromptId, setRatePromptId] = React.useState<string | null>(null)

  const [commandOpen, setCommandOpen] = React.useState(false)
  const [authorsOpen, setAuthorsOpen] = React.useState(false)
  const [tasteOpen, setTasteOpen] = React.useState(false)
  const [syncOpen, setSyncOpen] = React.useState(false)
  const [logBookOpen, setLogBookOpen] = React.useState(false)
  const [readingLogOpen, setReadingLogOpen] = React.useState(false)
  const [profileOpen, setProfileOpen] = React.useState(false)
  const [awardsOpen, setAwardsOpen] = React.useState(false)
  const [alertTab, setAlertTab] = React.useState<AlertTab>("awards")
  // Followed authors/series, per profile. Null until localStorage is read.
  const [follows, setFollows] = React.useState<FollowState | null>(null)
  // Honor alerts already looked at. Null until localStorage is read, so the
  // server render and first paint never count everything as unread.
  const [seenHonors, setSeenHonors] = React.useState<Set<string> | null>(null)

  const [profiles, setProfiles] = React.useState<SoftProfileMeta[]>([DEFAULT_PROFILE])
  const [activeProfileId, setActiveProfileId] = React.useState<string>("default")

  const [ghRepo, setGhRepo] = React.useState("drphagefordays/book-tracker")
  const [ghBranch, setGhBranch] = React.useState("main")
  const [ghToken, setGhToken] = React.useState("")
  // Null on the server (static export), the reader's local date on the client.
  const todayIso = React.useSyncExternalStore(
    subscribeToNothing,
    localIsoDate,
    () => null
  )

  const loadProfileData = React.useCallback(
    (profileId: string) => {
      setFollows(loadFollows(profileId))
      try {
        const saved = JSON.parse(
          localStorage.getItem(profileStorageKey(profileId)) || "null"
        )
        if (saved?.authorsData && saved?.tasteData && saved?.booksData) {
          setAuthorsData(saved.authorsData)
          setTasteData(saved.tasteData)
          if (profileId === "default") {
            const savedIds = new Set(
              (saved.booksData.books ?? []).map((b: { id: string }) => b.id)
            )
            const mergedBooks = [...(saved.booksData.books ?? [])]
            for (const rb of initialBooks.books) {
              if (!savedIds.has(rb.id)) mergedBooks.push(rb)
            }
            setBooksData({ ...saved.booksData, books: mergedBooks })
          } else {
            setBooksData(saved.booksData)
          }
          setDirty(profileId === "default")
          return
        }
      } catch {
        // Fall through to initial data
      }
      setAuthorsData(initialAuthors)
      setTasteData(initialTaste)
      setBooksData(initialBooks)
      setDirty(false)
    },
    [initialAuthors, initialTaste, initialBooks]
  )

  // Restore browser localStorage profiles, calibration & GitHub settings after mount
  // localStorage is only readable after hydration (the page is a static
  // export), so restoring from it in an effect is the intended sync.
  React.useEffect(() => {
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setGhRepo(localStorage.getItem("perihelion_gh_repo") || "drphagefordays/book-tracker")
      setGhBranch(localStorage.getItem("perihelion_gh_branch") || "main")
      setGhToken(localStorage.getItem("perihelion_gh_token") || "")
      try {
        const seen = JSON.parse(localStorage.getItem(HONOR_SEEN_KEY) || "[]")
        setSeenHonors(new Set(Array.isArray(seen) ? seen : []))
      } catch {
        setSeenHonors(new Set())
      }

      const savedProfiles = JSON.parse(
        localStorage.getItem(PROFILES_INDEX_KEY) || "null"
      ) as SoftProfileMeta[] | null
      const list =
        Array.isArray(savedProfiles) && savedProfiles.length > 0
          ? savedProfiles
          : [DEFAULT_PROFILE]
      setProfiles(list)

      const savedActive = localStorage.getItem(ACTIVE_PROFILE_KEY) || "default"
      const validActive = list.some((p) => p.id === savedActive)
        ? savedActive
        : "default"
      setActiveProfileId(validActive)
      loadProfileData(validActive)
    } catch {
      // Ignore malformed storage
    }
  }, [loadProfileData])

  const persistLocal = React.useCallback(
    (
      nextAuthors: AuthorsData,
      nextTaste: TasteData,
      nextBooks: BooksData,
      targetProfileId?: string
    ) => {
      const pid = targetProfileId ?? activeProfileId
      try {
        localStorage.setItem(
          profileStorageKey(pid),
          JSON.stringify({
            saved_at: new Date().toISOString(),
            authorsData: nextAuthors,
            tasteData: nextTaste,
            booksData: nextBooks,
          })
        )
      } catch {
        // Ignore quota errors
      }
      if (pid === "default") setDirty(true)
    },
    [activeProfileId]
  )

  const handleSwitchProfile = (profileId: string) => {
    setActiveProfileId(profileId)
    localStorage.setItem(ACTIVE_PROFILE_KEY, profileId)
    loadProfileData(profileId)
    setCalIndex(0)
    setCalDeltas({})
    setCalFrozenIds(null)
    setCalFrozenMatchups(null)
    setProfileOpen(false)
    const found = profiles.find((p) => p.id === profileId)
    toaster(`Switched to ${found?.name ?? profileId}`)
  }

  const handleCreateProfile = (
    name: string,
    mode: "starter" | "blank",
    patchId = "patch-1"
  ) => {
    const baseId = slugify(name)
    const id = profiles.some((p) => p.id === baseId)
      ? `${baseId}-${Date.now().toString(36).slice(-3)}`
      : baseId
    const meta: SoftProfileMeta = {
      id,
      name,
      createdAt: localIsoDate(),
      patchId,
    }
    const nextProfiles = [...profiles, meta]
    setProfiles(nextProfiles)
    localStorage.setItem(PROFILES_INDEX_KEY, JSON.stringify(nextProfiles))
    localStorage.setItem(ACTIVE_PROFILE_KEY, id)

    const nextAuthors: AuthorsData =
      mode === "starter"
        ? structuredClone(initialAuthors)
        : { schema_version: 1, updated_at: new Date().toISOString(), authors: [] }
    const nextBooks: BooksData =
      mode === "starter"
        ? structuredClone(initialBooks)
        : { schema_version: 1, updated_at: new Date().toISOString(), books: [] }
    const nextTaste: TasteData = structuredClone(initialTaste)
    nextTaste.feedback_history = [
      {
        date: meta.createdAt,
        action: "init",
        target: name,
        note: `Created ${mode} profile for ${name}`,
      },
    ]

    setActiveProfileId(id)
    setAuthorsData(nextAuthors)
    setTasteData(nextTaste)
    setBooksData(nextBooks)
    setDirty(false)
    persistLocal(nextAuthors, nextTaste, nextBooks, id)
    setProfileOpen(false)
    toaster(`Welcome, ${name}!`, {
      description:
        mode === "starter"
          ? "Started with Perihelion's sci-fi starter list"
          : "Started with a blank library — click Log Book to add titles",
    })
  }

  const handleUpdateProfilePatch = (profileId: string, patchId: string) => {
    const next = profiles.map((p) =>
      p.id === profileId ? { ...p, patchId } : p
    )
    setProfiles(next)
    try {
      localStorage.setItem(PROFILES_INDEX_KEY, JSON.stringify(next))
    } catch {
      // Ignore storage errors
    }
    toaster("Updated mission insignia")
  }

  const handleDeleteProfile = (profileId: string) => {
    if (profileId === "default") return
    const next = profiles.filter((p) => p.id !== profileId)
    setProfiles(next)
    localStorage.setItem(PROFILES_INDEX_KEY, JSON.stringify(next))
    localStorage.removeItem(profileStorageKey(profileId))
    if (activeProfileId === profileId) {
      handleSwitchProfile("default")
    } else {
      toaster("Deleted profile")
    }
  }

  const handleExportProfile = () => {
    const active = profiles.find((p) => p.id === activeProfileId) ?? DEFAULT_PROFILE
    const payload = {
      profile: active,
      exported_at: new Date().toISOString(),
      authorsData,
      tasteData,
      booksData,
    }
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: "application/json",
    })
    const a = document.createElement("a")
    a.href = URL.createObjectURL(blob)
    a.download = `perihelion-${slugify(active.name)}.json`
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 0)
    toaster(`Exported ${active.name}'s profile`)
  }

  const handleImportProfile = (jsonText: string) => {
    try {
      const parsed = JSON.parse(jsonText)
      if (!parsed?.authorsData || !parsed?.tasteData || !parsed?.booksData) {
        throw new Error("Invalid Perihelion profile JSON")
      }
      setAuthorsData(parsed.authorsData)
      setTasteData(parsed.tasteData)
      setBooksData(parsed.booksData)
      persistLocal(parsed.authorsData, parsed.tasteData, parsed.booksData)
      toaster("Imported profile data into active session")
    } catch (err) {
      toaster("Import failed", {
        description: err instanceof Error ? err.message : "Invalid file",
      })
    }
  }

  const allScoredBooks = React.useMemo<ScoredBook[]>(() => {
    return booksData.books
      .map((b) => scoreBook(b, authorsData.authors, tasteData, todayIso))
      .filter((b) => b.tier !== "muted" && b.user_signal !== "dismissed")
  }, [booksData.books, authorsData.authors, tasteData, todayIso])

  const honorAlerts = React.useMemo(
    () => collectHonorAlerts(allScoredBooks),
    [allScoredBooks]
  )
  const unreadHonors = React.useMemo(
    () => (seenHonors ? honorAlerts.filter((a) => !seenHonors.has(a.key)) : []),
    [honorAlerts, seenHonors]
  )

  const markHonorsSeen = React.useCallback((keys: string[]) => {
    setSeenHonors((prev) => {
      const next = new Set(prev ?? [])
      for (const k of keys) next.add(k)
      try {
        localStorage.setItem(HONOR_SEEN_KEY, JSON.stringify([...next]))
      } catch {
        // Ignore storage errors
      }
      return next
    })
  }, [])

  const followAlerts = React.useMemo(
    () => (follows ? collectFollowAlerts(allScoredBooks, follows) : []),
    [allScoredBooks, follows]
  )
  const unreadFollows = React.useMemo(() => {
    const seen = new Set(follows?.seen ?? [])
    return followAlerts.filter((a) => !seen.has(a.key))
  }, [followAlerts, follows])

  const updateFollows = (next: FollowState) => {
    setFollows(next)
    saveFollows(activeProfileId, next)
  }
  const handleToggleFollowAuthor = (book: { author: string; author_id?: string }) => {
    const id = authorIdOf(book as ScoredBook)
    const base = follows ?? EMPTY_FOLLOWS
    const on = !base.authors[id]
    updateFollows(toggleAuthor(base, id, allScoredBooks, localIsoDate()))
    toaster(on ? `Following ${book.author}` : `Unfollowed ${book.author}`, {
      description: on ? "New announcements and date changes will ring the alert bell." : undefined,
    })
  }
  const handleToggleFollowSeries = (name: string) => {
    const base = follows ?? EMPTY_FOLLOWS
    const on = !base.series[seriesKey(name)]
    updateFollows(toggleSeries(base, name, allScoredBooks, localIsoDate()))
    toaster(on ? `Following the ${name} series` : `Unfollowed ${name}`)
  }

  // Announce unread follow alerts once per visit too.
  const announcedFollows = React.useRef(false)
  React.useEffect(() => {
    if (announcedFollows.current || follows === null) return
    announcedFollows.current = true
    if (unreadFollows.length === 0) return
    const first = unreadFollows[0]
    const what =
      first.kind === "announced"
        ? "New announcement"
        : first.kind === "slipped"
          ? "Release date slipped"
          : first.kind === "moved-up"
            ? "Release date moved up"
            : "Release date set"
    toaster(unreadFollows.length === 1 ? what : `${unreadFollows.length} updates from what you follow`, {
      description: `"${first.book.title}" via ${first.via}`,
      action: {
        label: "View",
        onAction: () => {
          setAlertTab("following")
          setAwardsOpen(true)
        },
      },
    })
  }, [follows, unreadFollows, toaster])

  // Announce unread honors once per visit, as soon as they are known.
  const announcedHonors = React.useRef(false)
  React.useEffect(() => {
    if (announcedHonors.current || seenHonors === null) return
    announcedHonors.current = true
    if (unreadHonors.length === 0) return
    const first = unreadHonors[0]
    const verb = isWin(first.honor) ? "Won" : honorStageLabel(first.honor)
    toaster(
      unreadHonors.length === 1
        ? `${verb}: ${awardInfo(first.honor.award).label}`
        : `${unreadHonors.length} new award alerts`,
      {
        description:
          unreadHonors.length === 1
            ? `"${first.book.title}" by ${first.book.author}`
            : `Latest: "${first.book.title}", ${verb.toLowerCase()} ${awardInfo(first.honor.award).short}`,
        action: { label: "View", onAction: () => setAwardsOpen(true) },
      }
    )
  }, [seenHonors, unreadHonors, toaster])

  const visibleBooks = React.useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = allScoredBooks.filter((b) => {
      if (tierFilter === "upcoming") {
        if (b.reading_status === "read" || b.reading_status === "dnf" || b.is_cataloged) return false
      } else if (tierFilter === "reading") {
        if (b.reading_status !== "reading") return false
      } else if (tierFilter === "read") {
        if (b.reading_status !== "read") return false
      } else if (tierFilter === "triggers") {
        if (!b.triggers_email) return false
      } else if (tierFilter === "core" || tierFilter === "watchlist") {
        if (b.tier !== tierFilter) return false
      }
      if (!q) return true
      return (
        b.title.toLowerCase().includes(q) ||
        b.author.toLowerCase().includes(q) ||
        (b.synopsis ?? "").toLowerCase().includes(q) ||
        b.matched_tags.some((t) => t.includes(q))
      )
    })

    return [...list].sort((a, b) =>
      sortBy === "score"
        ? (b.rating ?? 0) * 20 + b.match_score - ((a.rating ?? 0) * 20 + a.match_score)
        : (a.release_date || "9999").localeCompare(b.release_date || "9999") ||
          b.match_score - a.match_score
    )
  }, [allScoredBooks, tierFilter, query, sortBy])

  const selectedBook = React.useMemo(() => {
    return (
      visibleBooks.find((b) => b.id === selectedBookId) ??
      visibleBooks[0] ??
      null
    )
  }, [visibleBooks, selectedBookId])

  // Observations so far per subgenre, for uncertainty-targeted calibration.
  const tagEvidence = React.useMemo(
    // Every book counts here, including dismissed ones: a Pass is evidence too.
    () =>
      evidenceCounts(
        tasteData,
        booksData.books.map((b) => scoreBook(b, authorsData.authors, tasteData, todayIso)),
        authorsData.authors,
        TASTE_MATCHUPS
      ),
    [tasteData, booksData.books, authorsData.authors, todayIso]
  )

  // Each round deals the three cards expected to teach the most about the
  // least certain subgenres (see lib/taste-uncertainty.ts).
  const triagePicks = React.useMemo(() => {
    void calRoundSeed
    if (calFrozenIds) {
      return calFrozenIds
        .map((id) => booksData.books.find((b) => b.id === id))
        .filter((b): b is NonNullable<typeof b> => Boolean(b))
        .map((b) => {
          const book = scoreBook(b, authorsData.authors, tasteData, todayIso)
          return { item: book, probe: describeProbe(probedTags(book), tagEvidence) }
        })
    }
    const unrated = allScoredBooks.filter(
      (b) =>
        !b.user_signal &&
        b.reading_status !== "read" &&
        b.reading_status !== "dnf" &&
        !b.is_cataloged
    )
    return pickMostInformative(unrated, probedTags, tagEvidence, 3, (b) => b.match_score)
  }, [allScoredBooks, calRoundSeed, calFrozenIds, booksData.books, authorsData.authors, tasteData, todayIso, tagEvidence])
  const triageQueue = React.useMemo(() => triagePicks.map((p) => p.item), [triagePicks])

  const freezeCalRound = () => {
    if (!calFrozenIds) setCalFrozenIds(triageQueue.map((b) => b.id))
  }

  const ratePromptBook = React.useMemo(() => {
    if (!ratePromptId) return null
    const b = booksData.books.find((x) => x.id === ratePromptId)
    return b ? scoreBook(b, authorsData.authors, tasteData, todayIso) : null
  }, [ratePromptId, booksData.books, authorsData.authors, tasteData, todayIso])

  const matchupPicks = React.useMemo(() => {
    void calRoundSeed
    if (calFrozenMatchups) {
      return calFrozenMatchups
        .map((id) => TASTE_MATCHUPS.find((m) => m.id === id))
        .filter((m): m is TasteMatchup => Boolean(m))
        .map((m) => ({ item: m, probe: describeProbe(matchupTags(m), tagEvidence) }))
    }
    // Rotate the start so equally informative pairs take turns.
    const offset = calRoundSeed % TASTE_MATCHUPS.length
    const rotated = [...TASTE_MATCHUPS.slice(offset), ...TASTE_MATCHUPS.slice(0, offset)]
    return pickMostInformative(rotated, matchupTags, tagEvidence, 3, (m) => -rotated.indexOf(m))
  }, [calRoundSeed, calFrozenMatchups, tagEvidence])
  const matchupQueue = React.useMemo(() => matchupPicks.map((p) => p.item), [matchupPicks])

  const calProbes = React.useMemo(() => {
    const out: Record<string, Probe> = {}
    for (const p of triagePicks) out[p.item.id] = p.probe
    for (const p of matchupPicks) out[p.item.id] = p.probe
    return out
  }, [triagePicks, matchupPicks])

  useShortcut("mod+k", () => setCommandOpen((o) => !o), {
    description: "Open Command Palette",
  })
  const cmdHint = useShortcutHint("mod+k")

  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return
      if (calOpen) setCalOpen(false)
      else if (dossierOpen) setDossierOpen(false)
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [calOpen, dossierOpen])

  const nudgeTaste = (
    baseTaste: TasteData,
    tags: string[],
    delta: number,
    action: string,
    target: string,
    note: string
  ): { nextTaste: TasteData; applied: Record<string, number> } => {
    const nextWeights = { ...baseTaste.tag_weights }
    const applied: Record<string, number> = {}
    for (const tag of tags.slice(0, 3)) {
      if (nextWeights[tag]) {
        const prev = Number(nextWeights[tag].weight)
        const next = Math.round(Math.max(0.2, Math.min(2.0, prev + delta)) * 100) / 100
        if (next !== prev) {
          nextWeights[tag] = { ...nextWeights[tag], weight: next }
          applied[tag] = Math.round((next - prev) * 100) / 100
        }
      }
    }
    const nextTaste: TasteData = {
      ...baseTaste,
      tag_weights: nextWeights,
      feedback_history: [
        {
          date: localIsoDate(),
          action,
          target,
          note,
          ...(Object.keys(applied).length ? { deltas: applied } : {}),
        },
        ...baseTaste.feedback_history,
      ],
    }
    nextTaste.discovery_focus = computeDiscoveryFocus(nextTaste)
    return { nextTaste, applied }
  }

  const handleBoost = (bookId: string) => {
    const target = booksData.books.find((b) => b.id === bookId)
    if (!target) return
    const scored = scoreBook(target, authorsData.authors, tasteData)
    const turningOn = target.user_signal !== "liked"
    const nextBooks: BooksData = {
      ...booksData,
      books: booksData.books.map((b) =>
        b.id === bookId ? { ...b, user_signal: turningOn ? "liked" : null } : b
      ),
    }
    const { nextTaste } = nudgeTaste(
      tasteData,
      scored.matched_tags,
      turningOn ? 0.04 : -0.04,
      "boost",
      target.title,
      turningOn ? `Boosted "${target.title}" (+8 match)` : `Unboosted "${target.title}"`
    )
    setBooksData(nextBooks)
    setTasteData(nextTaste)
    persistLocal(authorsData, nextTaste, nextBooks)
    if (turningOn) {
      setBoostWave({ bookId, seq: Date.now() })
    }
    toaster(turningOn ? `Boosted "${target.title}"` : `Removed boost`, {
      description: turningOn ? "+8 match score & nudged matching subgenres" : undefined,
    })
  }

  const handleDismiss = (bookId: string) => {
    const target = booksData.books.find((b) => b.id === bookId)
    if (!target) return
    const prevSignal = target.user_signal ?? null
    const scored = scoreBook(target, authorsData.authors, tasteData)
    const nextBooks: BooksData = {
      ...booksData,
      books: booksData.books.map((b) =>
        b.id === bookId ? { ...b, user_signal: "dismissed" } : b
      ),
    }
    const { nextTaste } = nudgeTaste(
      tasteData,
      scored.matched_tags,
      -0.03,
      "dismiss",
      target.title,
      `Dismissed "${target.title}"`
    )
    setBooksData(nextBooks)
    setTasteData(nextTaste)
    persistLocal(authorsData, nextTaste, nextBooks)
    toaster(`Dismissed "${target.title}"`, {
      action: {
        label: "Undo",
        onAction: () => {
          // Restore both the signal and the taste nudge, and persist it, so
          // the undo survives a reload.
          const restoredBooks: BooksData = {
            ...nextBooks,
            books: nextBooks.books.map((b) =>
              b.id === bookId ? { ...b, user_signal: prevSignal } : b
            ),
          }
          setBooksData(restoredBooks)
          setTasteData(tasteData)
          persistLocal(authorsData, tasteData, restoredBooks)
        },
      },
    })
  }

  const handleCalTriage = (book: ScoredBook, choice: "pass" | "radar" | "must") => {
    freezeCalRound()
    const signal = choice === "must" ? "liked" : choice === "pass" ? "dismissed" : "seen"
    const nextBooks: BooksData = {
      ...booksData,
      books: booksData.books.map((b) =>
        b.id === book.id ? { ...b, user_signal: signal } : b
      ),
    }
    const delta = choice === "must" ? 0.06 : choice === "pass" ? -0.04 : 0
    let nextTaste = tasteData
    if (delta !== 0) {
      const res = nudgeTaste(
        tasteData,
        book.matched_tags,
        delta,
        `calibrate-${choice}`,
        book.title,
        `Calibration (${choice}): "${book.title}"`
      )
      nextTaste = res.nextTaste
      setCalDeltas((prev) => {
        const merged = { ...prev }
        for (const [k, v] of Object.entries(res.applied)) {
          merged[k] = Math.round(((merged[k] ?? 0) + v) * 100) / 100
        }
        return merged
      })
    }
    setBooksData(nextBooks)
    setTasteData(nextTaste)
    persistLocal(authorsData, nextTaste, nextBooks)
    setCalIndex((i) => i + 1)
  }

  const handleCalAlreadyRead = (book: ScoredBook) => {
    freezeCalRound()
    const nextBooks: BooksData = {
      ...booksData,
      books: booksData.books.map((b) =>
        b.id === book.id
          ? {
              ...b,
              reading_status: "read",
              read_date: b.read_date ?? localIsoDate(),
              user_signal: b.user_signal ?? "seen",
            }
          : b
      ),
    }
    setBooksData(nextBooks)
    persistLocal(authorsData, tasteData, nextBooks)
    setCalIndex((i) => i + 1)
    if (!book.rating) setRatePromptId(book.id)
    else toaster(`Marked "${book.title}" as Read`)
  }

  const handleOpenDossier = (book: ScoredBook) => {
    if (!visibleBooks.some((b) => b.id === book.id)) {
      setTierFilter("all")
      setQuery("")
    }
    setSelectedBookId(book.id)
    setDossierOpen(true)
    setCalOpen(false)
    setManifestOpen(false)
  }

  const handleCalMatchup = (matchup: TasteMatchup, side: "a" | "b") => {
    if (!calFrozenMatchups) setCalFrozenMatchups(matchupQueue.map((m) => m.id))
    const winner = side === "a" ? matchup.a : matchup.b
    const loser = side === "a" ? matchup.b : matchup.a
    const res1 = nudgeTaste(
      tasteData,
      winner.tags,
      0.07,
      "matchup",
      winner.title,
      `Preferred ${winner.title} over ${loser.title}`
    )
    const loserOnly = loser.tags.filter((t) => !winner.tags.includes(t))
    const res2 = nudgeTaste(
      res1.nextTaste,
      loserOnly,
      -0.03,
      "matchup-soften",
      loser.title,
      `Softened ${loser.title}`
    )
    setTasteData(res2.nextTaste)
    persistLocal(authorsData, res2.nextTaste, booksData)
    setCalDeltas((prev) => {
      const merged = { ...prev }
      for (const [k, v] of [...Object.entries(res1.applied), ...Object.entries(res2.applied)]) {
        merged[k] = Math.round(((merged[k] ?? 0) + v) * 100) / 100
      }
      return merged
    })
    setCalIndex((i) => i + 1)
  }

  // Entering or leaving DNF also moves taste, so it has its own path.
  const handleDnfChange = (bookId: string, status: ReadingStatus) => {
    const target = booksData.books.find((b) => b.id === bookId)
    if (!target || target.reading_status === status) return
    const entering = status === "dnf"
    const today = localIsoDate()
    const scored = scoreBook(target, authorsData.authors, tasteData, todayIso)
    const nextBooks: BooksData = {
      ...booksData,
      books: booksData.books.map((b) =>
        b.id === bookId
          ? {
              ...b,
              reading_status: status,
              dnf_date: entering ? today : undefined,
              started_date:
                status === "reading" ? b.started_date ?? today : b.started_date,
              read_date: status === "read" ? b.read_date ?? today : b.read_date,
            }
          : b
      ),
    }
    const { nextTaste, applied } = nudgeTaste(
      tasteData,
      scored.matched_tags,
      entering ? DNF_TASTE_DELTA : -DNF_TASTE_DELTA,
      entering ? "dnf" : "un-dnf",
      target.title,
      entering ? `Did not finish "${target.title}"` : `Un-marked DNF on "${target.title}"`
    )
    setBooksData(nextBooks)
    setTasteData(nextTaste)
    persistLocal(authorsData, nextTaste, nextBooks)
    if (!entering) {
      if (status === "read" && !target.rating) setRatePromptId(bookId)
      else toaster(`"${target.title}" is back on your list`)
      return
    }
    const softened = Object.keys(applied).map((t) => tasteData.tag_weights[t]?.label ?? t)
    toaster(`Did not finish "${target.title}"`, {
      description: softened.length
        ? `Slightly softened ${softened.join(", ")} (weaker than a low rating)`
        : undefined,
      action: {
        label: "Undo",
        onAction: () => {
          setBooksData(booksData)
          setTasteData(tasteData)
          persistLocal(authorsData, tasteData, booksData)
        },
      },
    })
  }

  const handleSetPages = (bookId: string, pages: number | undefined) => {
    const nextBooks: BooksData = {
      ...booksData,
      books: booksData.books.map((b) => (b.id === bookId ? { ...b, pages } : b)),
    }
    setBooksData(nextBooks)
    persistLocal(authorsData, tasteData, nextBooks)
  }

  const handleSetReadingStatus = (bookId: string, status: ReadingStatus) => {
    const target = booksData.books.find((b) => b.id === bookId)
    if (!target) return
    if (status === "dnf" || target.reading_status === "dnf") return handleDnfChange(bookId, status)
    const nextBooks: BooksData = {
      ...booksData,
      books: booksData.books.map((b) =>
        b.id === bookId
          ? {
              ...b,
              reading_status: status,
              read_date:
                status === "read"
                  ? b.read_date ?? localIsoDate()
                  : b.read_date,
              // Pace and time-to-finish need to know when reading began.
              started_date:
                status === "reading" || status === "read"
                  ? b.started_date ?? (status === "reading" ? localIsoDate() : undefined)
                  : b.started_date,
              // Leaving the queue clears its slot.
              queue_rank: status === "want" ? b.queue_rank : undefined,
            }
          : b
      ),
    }
    setBooksData(nextBooks)
    persistLocal(authorsData, tasteData, nextBooks)
    // Finishing a book asks for a rating straight away.
    if (status === "read" && !target.rating) {
      setRatePromptId(bookId)
      return
    }
    const label =
      status === "read" ? "Read" : status === "reading" ? "Reading" : "Want to Read"
    toaster(`Marked "${target.title}" as ${label}`)
  }

  const handleReorderQueue = (orderedIds: string[]) => {
    const nextBooks: BooksData = { ...booksData, books: rankQueue(booksData.books, orderedIds) }
    setBooksData(nextBooks)
    persistLocal(authorsData, tasteData, nextBooks)
  }

  const handleUpdateProgress = (bookId: string, patch: ReadingProgressPatch) => {
    const nextBooks: BooksData = {
      ...booksData,
      books: booksData.books.map((b) => {
        if (b.id !== bookId) return b
        const next = { ...b, ...patch }
        if (next.pages && next.current_page) next.current_page = Math.min(next.current_page, next.pages)
        return next
      }),
    }
    setBooksData(nextBooks)
    persistLocal(authorsData, tasteData, nextBooks)
  }

  const handleRateBook = (bookId: string, rating: number) => {
    const target = booksData.books.find((b) => b.id === bookId)
    if (!target) return
    const scored = scoreBook(target, authorsData.authors, tasteData, todayIso)
    const nextBooks: BooksData = {
      ...booksData,
      books: booksData.books.map((b) =>
        b.id === bookId
          ? {
              ...b,
              rating,
              reading_status: b.reading_status ?? "read",
              read_date: b.read_date ?? localIsoDate(),
            }
          : b
      ),
    }
    // Proportional to the stars, net of any earlier rating of this book.
    const delta =
      Math.round((ratingTasteDelta(rating) - ratingTasteDelta(target.rating)) * 1000) / 1000
    let nextTaste = tasteData
    if (delta !== 0) {
      nextTaste = nudgeTaste(
        tasteData,
        scored.matched_tags,
        delta,
        "rate",
        target.title,
        `Rated "${target.title}" ${rating.toFixed(1)}★`
      ).nextTaste
    }
    setBooksData(nextBooks)
    setTasteData(nextTaste)
    persistLocal(authorsData, nextTaste, nextBooks)
    toaster(`Rated "${target.title}" ${rating.toFixed(1)} ★`, {
      description:
        delta > 0
          ? "Boosted matching subgenres in Taste Radar"
          : delta < 0
            ? "Softened matching subgenres in Taste Radar"
            : undefined,
    })
  }

  const handleLogBook = (input: LogBookInput) => {
    const id = `${slugify(input.author)}-${slugify(input.title)}`
    const today = localIsoDate()
    const existing = booksData.books.find((b) => b.id === id)
    const nextBooks: BooksData = existing
      ? {
          ...booksData,
          books: booksData.books.map((b) =>
            b.id === id
              ? {
                  ...b,
                  reading_status: input.reading_status,
                  rating: input.rating,
                  tags: input.tags.length ? input.tags : b.tags,
                  user_note: input.user_note || b.user_note,
                  read_date: input.reading_status === "read" ? today : b.read_date,
                }
              : b
          ),
        }
      : {
          ...booksData,
          books: [
            {
              id,
              title: input.title,
              author: input.author,
              author_id: slugify(input.author),
              release_date: today,
              status:
                input.reading_status === "read"
                  ? "Read"
                  : input.reading_status === "reading"
                    ? "Currently Reading"
                    : "Reading List",
              tags: input.tags,
              synopsis: input.user_note || "Logged in your personal reading list.",
              user_note: input.user_note || undefined,
              reading_status: input.reading_status,
              rating: input.rating,
              read_date: input.reading_status === "read" ? today : undefined,
              is_cataloged: true,
              source_name: "Personal Library",
            },
            ...booksData.books,
          ],
        }

    const delta =
      Math.round(
        (ratingTasteDelta(input.rating) - ratingTasteDelta(existing?.rating)) * 1000
      ) / 1000
    let nextTaste = tasteData
    if (delta !== 0 && input.tags.length > 0) {
      nextTaste = nudgeTaste(
        tasteData,
        input.tags,
        delta,
        "catalog",
        input.title,
        `Logged "${input.title}" (${input.rating.toFixed(1)}★)`
      ).nextTaste
    }

    setBooksData(nextBooks)
    setTasteData(nextTaste)
    setSelectedBookId(id)
    if (input.reading_status === "read") setTierFilter("read")
    else if (input.reading_status === "reading") setTierFilter("reading")
    else setTierFilter("all")
    persistLocal(authorsData, nextTaste, nextBooks)
    toaster(`Cataloged "${input.title}" (${input.rating.toFixed(1)} ★)`)
  }

  const handleAddAuthor = (name: string, tier: AuthorTier) => {
    const id = slugify(name)
    if (authorsData.authors.some((a) => a.id === id)) {
      toaster(`${name} is already in your roster`)
      return
    }
    const nextAuthors: AuthorsData = {
      ...authorsData,
      authors: [
        ...authorsData.authors,
        {
          id,
          name,
          tier,
          affinity: tier === "core" ? 5 : 4,
          tags: ["space-opera", "hard-sf"],
          notable_works: [],
          similar_to: [],
        },
      ],
    }
    setAuthorsData(nextAuthors)
    persistLocal(nextAuthors, tasteData, booksData)
    toaster(`Added ${name} to ${tier}`)
  }

  const handleMoveAuthor = (authorId: string, tier: AuthorTier) => {
    const target = authorsData.authors.find((a) => a.id === authorId)
    if (!target) return
    const nextAuthors: AuthorsData = {
      ...authorsData,
      authors: authorsData.authors.map((a) =>
        a.id === authorId
          ? { ...a, tier, affinity: tier === "core" ? 5 : tier === "watchlist" ? 4 : 1 }
          : a
      ),
    }
    const delta = tier === "core" ? 0.08 : tier === "muted" ? -0.08 : 0.02
    const { nextTaste } = nudgeTaste(
      tasteData,
      target.tags,
      delta,
      tier,
      target.name,
      `Moved ${target.name} to ${tier}`
    )
    setAuthorsData(nextAuthors)
    setTasteData(nextTaste)
    persistLocal(nextAuthors, nextTaste, booksData)
    toaster(`Moved ${target.name} to ${tier}`)
  }

  const handleCommitGitHub = async () => {
    if (!ghToken) {
      setSyncOpen(true)
      toaster("Add your GitHub PAT in Sync & Feeds first")
      return
    }
    const now = new Date().toISOString()
    const putFile = async (path: string, obj: unknown, message: string) => {
      const apiUrl = `https://api.github.com/repos/${ghRepo}/contents/${path}`
      const headers = {
        Authorization: `Bearer ${ghToken}`,
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json",
      }
      let sha: string | undefined
      const getRes = await fetch(`${apiUrl}?ref=${encodeURIComponent(ghBranch)}`, { headers })
      if (getRes.ok) sha = (await getRes.json()).sha
      const encoded = btoa(unescape(encodeURIComponent(JSON.stringify(obj, null, 2) + "\n")))
      const putRes = await fetch(apiUrl, {
        method: "PUT",
        headers,
        body: JSON.stringify({ message, content: encoded, branch: ghBranch, sha }),
      })
      if (!putRes.ok) {
        const err = await putRes.json().catch(() => ({}))
        throw new Error(err.message || `HTTP ${putRes.status}`)
      }
    }

    try {
      toaster("Committing calibration to GitHub…")
      await putFile("data/authors.json", { ...authorsData, updated_at: now }, "Perihelion: update authors")
      await putFile("data/taste.json", { ...tasteData, updated_at: now }, "Perihelion: update taste & discovery focus")
      await putFile("data/books.json", { ...booksData, updated_at: now }, "Perihelion: update book signals")
      localStorage.removeItem(LOCAL_STATE_KEY)
      setDirty(false)
      toaster("Synced to GitHub", {
        description: "Tuesday's Antigravity run will use your latest calibration.",
      })
    } catch (err) {
      toaster("GitHub sync failed", {
        description: err instanceof Error ? err.message : "Unknown error",
      })
    }
  }

  const dynamicThemes = React.useMemo(
    () => buildDynamicThemes(tasteData, allScoredBooks),
    [tasteData, allScoredBooks]
  )

  const handleAddCustomTheme = (e: React.FormEvent) => {
    e.preventDefault()
    const clean = newThemeName.trim()
    if (!clean) return
    const key = slugifyTheme(clean)
    if (!key) return
    if (tasteData.tag_weights[key]) {
      setActiveThemeKey(key)
      setAddingTheme(false)
      setNewThemeName("")
      return
    }
    const nextTaste: TasteData = {
      ...tasteData,
      tag_weights: {
        ...tasteData.tag_weights,
        [key]: { label: clean, weight: 1.25 },
      },
      feedback_history: [
        {
          date: localIsoDate(),
          action: "theme_add",
          target: clean,
          note: `Added custom discovery theme "${clean}" (1.25×)`,
        },
        ...tasteData.feedback_history,
      ],
    }
    nextTaste.discovery_focus = computeDiscoveryFocus(nextTaste)
    setTasteData(nextTaste)
    persistLocal(authorsData, nextTaste, booksData)
    setActiveThemeKey(key)
    setAddingTheme(false)
    setNewThemeName("")
    toaster(`Tracking new theme "${clean}"`, {
      description: "Added to Taste Engine — sync to include in Tuesday's scan.",
    })
  }

  const tagLabels = React.useMemo(() => {
    const out: Record<string, string> = {}
    for (const t of dynamicThemes) out[t.key] = t.label
    return out
  }, [dynamicThemes])

  const latestRun = initialRuns.runs[initialRuns.runs.length - 1]
  // "Next perihelion": the soonest dated release that hasn't happened yet.
  const nextApproach = allScoredBooks
    .filter((b) => b.days_until_release !== null && b.days_until_release >= 0)
    .sort((a, b) => (a.days_until_release ?? 0) - (b.days_until_release ?? 0))[0]
  const activeAuthorCount = authorsData.authors.filter((a) => a.tier !== "muted").length
  const activeProfile = profiles.find((p) => p.id === activeProfileId) ?? DEFAULT_PROFILE

  const certaintyPct = Math.round(overallCertainty(tagEvidence) * 100)

  return (
    <div className="relative h-dvh w-screen overflow-hidden bg-[#04060b] text-foreground">
      {/* MAIN SPATIAL STAGE: LINEAR ORBITAL TRAJECTORY (DEFAULT) OR DYNAMIC THEME GALAXY */}
      <main className="fixed inset-0 pt-[104px] pb-[64px]">
        {lens === "trajectory" ? (
          <OrbitalTrajectory
            books={visibleBooks}
            authors={authorsData.authors}
            themes={dynamicThemes}
            selectedBookId={selectedBook?.id ?? null}
            dossierOpen={dossierOpen}
            activeThemeKey={activeThemeKey}
            todayIso={todayIso}
            fallbackIso={booksData.updated_at || "2026-12-09"}
            boostWave={boostWave}
            onSelectBook={(id) => {
              setSelectedBookId(id)
              setDossierOpen(true)
              setCalOpen(false)
            }}
            onDismissDossier={() => setDossierOpen(false)}
          />
        ) : (
          <OrbitalBridge
            books={visibleBooks}
            authors={authorsData.authors}
            themes={dynamicThemes}
            selectedBookId={selectedBook?.id ?? null}
            dossierOpen={dossierOpen}
            activeSector={activeThemeKey}
            boostWave={boostWave}
            onSelectBook={(id) => {
              setSelectedBookId(id)
              setDossierOpen(true)
              setCalOpen(false)
            }}
            onDismissDossier={() => setDossierOpen(false)}
            onToggleSector={setActiveThemeKey}
          />
        )}
      </main>

      {/* FLOATING TOP BRIDGE TELEMETRY HEADER */}
      <header className="bridge-topbar pointer-events-none fixed inset-x-0 top-0 z-30 flex h-16 items-center justify-between gap-3 px-4">
        <div className="pointer-events-auto flex min-w-0 items-center gap-3">
          <div className="flex items-center gap-2.5">
            <span className="neuro-socket inline-flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-full border-amber-400/35 p-0.5 shadow-[0_0_20px_-4px_rgba(249,115,22,0.5)]">
              <SpriteAnimation
                src={spritePath("perihelion-emblem.webp")}
                alt="Perihelion 3D Orbital Orrery"
                frames={8}
                durationMs={1400}
                mode="loop"
                className="size-9 rounded-full"
              />
            </span>
            <div
              className="max-sm:sr-only cursor-default"
              onPointerEnter={() => setBrandDecodeKey((k) => k + 1)}
            >
              <div
                className="glitch font-display text-base font-bold tracking-[0.14em] text-white uppercase"
                data-text="PERIHELION"
              >
                <DecodedText text="PERIHELION" durationMs={700} triggerKey={brandDecodeKey} />
              </div>
              <div className="flex items-center gap-1.5 font-mono text-[9px] tracking-[0.16em] text-slate-400 uppercase">
                <span className="size-1.5 rounded-full bg-orange-500 shadow-[0_0_8px_#f97316]" />
                <span>{allScoredBooks.length} SIGNALS</span>
                <span className="opacity-45">·</span>
                <span>SCAN {latestRun ? latestRun.date.slice(5) : "—"}</span>
              </div>
            </div>
          </div>

          {nextApproach && (
            <button
              type="button"
              onClick={() => handleOpenDossier(nextApproach)}
              className="hidden min-w-0 items-center gap-2 truncate rounded border border-amber-400/35 bg-[#0c111d]/85 px-2.5 py-1 font-mono text-[10.5px] text-amber-200 backdrop-blur-md transition-all hover:border-amber-400/80 hover:bg-amber-500/15 lg:inline-flex"
              title="Lock onto the next upcoming release"
            >
              <span className="neuro-socket inline-flex size-4 shrink-0 items-center justify-center overflow-hidden rounded-full">
                <SpriteAnimation
                  src={spritePath("uplink-beacon.webp")}
                  alt=""
                  frames={8}
                  durationMs={1200}
                  mode="loop"
                  className="size-3.5 rounded-full"
                />
              </span>
              <span className="shrink-0 tracking-[0.14em] text-amber-400/85 uppercase">
                Next Perihelion
              </span>
              <span className="truncate font-semibold text-white">
                {nextApproach.title}
              </span>
              <span className="shrink-0 rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">
                {nextApproach.days_until_release === 0
                  ? "TODAY"
                  : `T-${nextApproach.days_until_release}D`}
              </span>
            </button>
          )}
        </div>

        <div className="bridge-cluster pointer-events-auto flex items-center gap-1">
          <Button
            data-variant="ghost"
            className="h-8 gap-1.5 px-2.5 text-xs text-slate-300 hover:text-cyan-200"
            onClick={() => setCommandOpen(true)}
            aria-keyshortcuts={cmdHint.ariaKeyshortcuts}
          >
            <SearchIcon className="size-3.5" />
            <span className="max-sm:sr-only">Scan</span>
            <kbd className="hidden rounded border border-slate-700/80 bg-slate-900/90 px-1.5 py-0.5 font-mono text-[10px] text-slate-400 sm:inline-block">
              {cmdHint.text}
            </kbd>
          </Button>

          <Button
            data-variant="ghost"
            className="h-8 gap-1.5 px-2 text-xs text-slate-300 hover:text-cyan-200"
            onClick={() => setReadingLogOpen(true)}
          >
            <LibraryIcon className="size-3.5" />
            <span className="max-md:sr-only">Log</span>
          </Button>

          <Button
            data-variant="ghost"
            className="h-8 gap-1.5 px-2 text-xs text-slate-300 hover:text-cyan-200"
            onClick={() => setAuthorsOpen(true)}
          >
            <UsersIcon className="size-3.5" />
            <span className="max-md:sr-only">Authors</span>
            <span className="font-mono text-[10.5px] text-slate-400">
              {activeAuthorCount}
            </span>
          </Button>

          <Button
            data-variant="ghost"
            className="alert-bell h-8 gap-1.5 px-2 text-xs text-slate-300 hover:text-amber-200"
            data-unread={unreadHonors.length + unreadFollows.length > 0 || undefined}
            onClick={() => {
              setAlertTab(
                unreadHonors.length === 0 && unreadFollows.length > 0 ? "following" : "awards"
              )
              setAwardsOpen(true)
            }}
          >
            <BellIcon className="size-3.5" />
            <span className="max-md:sr-only">Alerts</span>
            {unreadHonors.length + unreadFollows.length > 0 && (
              <span className="alert-bell-count">
                {unreadHonors.length + unreadFollows.length}
                <span className="sr-only"> new</span>
              </span>
            )}
          </Button>

          <Button
            data-variant="ghost"
            className="h-8 gap-1.5 px-2 text-xs text-slate-300 hover:text-cyan-200"
            onClick={() => setTasteOpen(true)}
          >
            <SlidersHorizontalIcon className="size-3.5" />
            <span className="max-md:sr-only">Taste</span>
          </Button>

          <Button
            data-variant={dirty && activeProfileId === "default" ? "solid" : "outline"}
            className="h-8 gap-1.5 px-2.5 text-xs"
            onClick={() =>
              dirty && activeProfileId === "default"
                ? handleCommitGitHub()
                : setSyncOpen(true)
            }
          >
            <CloudUploadIcon className="size-3.5" />
            <span className="max-sm:sr-only">
              {dirty && activeProfileId === "default" ? "Sync" : "Feeds"}
            </span>
          </Button>

          <Button
            data-variant="outline"
            className="h-8 gap-1.5 px-1.5 pr-2.5 text-xs"
            onClick={() => setProfileOpen(true)}
            aria-label="Switch profile"
          >
            <span className="neuro-socket inline-flex size-6 shrink-0 items-center justify-center overflow-hidden rounded-full p-0.5">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={patchSrcById(activeProfile.patchId)}
                alt=""
                aria-hidden="true"
                className="size-full object-contain"
              />
            </span>
            <span className="hidden max-w-20 truncate font-display text-[11px] font-semibold tracking-wider uppercase sm:inline">
              {activeProfile.name}
            </span>
          </Button>
        </div>
      </header>

      {/* DYNAMIC SELF-EXPANDING THEME RIBBON (UNDER TOPBAR) */}
      <div
        aria-label="Dynamic sci-fi themes"
        className="theme-ribbon fixed inset-x-0 top-16 z-25 flex h-10 items-center gap-2 px-4"
      >
        <div className="theme-ribbon-scroll flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto py-1">
          <button
            type="button"
            data-active={activeThemeKey === null || undefined}
            onClick={() => setActiveThemeKey(null)}
            className="theme-pill pl-2.5"
          >
            <span>All Themes</span>
            <span className="font-mono text-[9.5px] opacity-70">{visibleBooks.length}</span>
          </button>

          {dynamicThemes.map((t) => {
            const active = activeThemeKey === t.key
            const ThemeIcon = t.style.icon
            return (
              <button
                key={t.key}
                type="button"
                data-active={active || undefined}
                style={{ "--pill-hex": t.hex } as React.CSSProperties}
                onClick={() => setActiveThemeKey(active ? null : t.key)}
                title={`${t.label} · taste weight ${t.weight.toFixed(2)}× · ${t.count} releases`}
                className="theme-pill"
              >
                <span className="neuro-socket inline-flex size-5 shrink-0 items-center justify-center overflow-hidden rounded-full">
                  {t.emblemSrc ? (
                    /* eslint-disable-next-line @next/next/no-img-element */
                    <img src={t.emblemSrc} alt="" aria-hidden="true" className="size-full object-contain" />
                  ) : (
                    <ThemeIcon className="size-3" style={{ color: t.hex }} />
                  )}
                </span>
                <span>{t.label}</span>
                <span className="font-mono text-[9.5px] opacity-65">{t.count}</span>
              </button>
            )
          })}

          {addingTheme ? (
            <form onSubmit={handleAddCustomTheme} className="inline-flex shrink-0 items-center gap-1">
              <input
                type="text"
                autoFocus
                value={newThemeName}
                onChange={(e) => setNewThemeName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    setAddingTheme(false)
                    setNewThemeName("")
                  }
                }}
                placeholder="e.g. Science Fantasy, Biopunk…"
                className="h-7 w-44 rounded border border-cyan-400/60 bg-[#060a14] px-2 font-mono text-[11px] text-white outline-none"
              />
              <button
                type="submit"
                className="h-7 rounded bg-amber-500/25 px-2 font-mono text-[10px] font-semibold text-amber-200 uppercase hover:bg-amber-500/40"
              >
                Add
              </button>
            </form>
          ) : (
            <button
              type="button"
              onClick={() => setAddingTheme(true)}
              className="theme-pill border-dashed border-slate-700/90 pl-2 text-slate-400 hover:border-amber-400/60 hover:text-amber-200"
              title="Track an emerging sci-fi theme or motif"
            >
              <PlusIcon className="size-3" />
              <span>Theme</span>
            </button>
          )}
        </div>
      </div>

      {/* FLOATING SLIDE-OVER HOLOGRAPHIC DOSSIER HUD */}
      {dossierOpen && selectedBook && (
        <aside
          aria-label="Holographic Book Dossier"
          className="dossier-hud-shell"
        >
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-800/90 px-4 py-2.5">
            <div className="flex items-center gap-2 font-mono text-[10.5px] tracking-[0.16em] text-cyan-300 uppercase">
              <span className="neuro-socket inline-flex size-5 items-center justify-center overflow-hidden rounded-full p-0.5">
                <SpriteAnimation
                  src={spritePath("uplink-beacon.webp")}
                  alt=""
                  frames={8}
                  durationMs={1200}
                  mode="loop"
                  className="size-4 rounded-full"
                />
              </span>
              <span>
                <DecodedText
                  text={`TARGET LOCK // ${selectedBook.tier.toUpperCase()}`}
                  durationMs={380}
                  triggerKey={selectedBook.id}
                />
              </span>
            </div>
            <button
              type="button"
              onClick={() => setDossierOpen(false)}
              aria-label="Close Dossier HUD"
              className="inline-flex h-7 items-center gap-1 rounded border border-slate-700/80 bg-slate-900/90 px-2 font-mono text-[10px] tracking-wider text-slate-300 uppercase transition-colors hover:border-amber-400/60 hover:text-white"
            >
              <span>ESC</span>
              <XIcon className="size-3.5" />
            </button>
          </div>

          <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-1 pb-6">
            <BookDossier
              key={selectedBook.id}
              book={selectedBook}
              emailThreshold={tasteData.email_threshold}
              onBoost={handleBoost}
              onDismiss={(id) => {
                handleDismiss(id)
                setDossierOpen(false)
              }}
              onSetReadingStatus={handleSetReadingStatus}
              onRateBook={handleRateBook}
              onSetPages={handleSetPages}
              finish={
                todayIso
                  ? estimateFinish(selectedBook, booksData.books, todayIso)
                  : null
              }
              follow={(() => {
                const s = seriesOf(selectedBook)
                return {
                  author: Boolean(follows?.authors[authorIdOf(selectedBook)]),
                  series: s,
                  seriesFollowed: Boolean(s && follows?.series[seriesKey(s.name)]),
                }
              })()}
              onToggleFollowAuthor={handleToggleFollowAuthor}
              onToggleFollowSeries={handleToggleFollowSeries}
            />

            <div className="space-y-4 px-5">
              <BookConstellation
                book={selectedBook}
                books={allScoredBooks}
                authors={authorsData.authors}
                tagLabels={tagLabels}
                onSelectBook={handleOpenDossier}
              />

              <WildcardCard
                books={allScoredBooks}
                authors={authorsData.authors}
                taste={tasteData}
                todayIso={todayIso}
                onOpen={handleOpenDossier}
              />
            </div>
          </div>
        </aside>
      )}

      {/* FLOATING SIGNAL CALIBRATION POP-UP (ANCHORED ABOVE COMMAND DOCK) */}
      {calOpen && (
        <section
          aria-label="Signal Calibration Deck"
          className="calibration-popover p-4"
        >
          <div className="mb-3 flex items-center justify-between border-b border-slate-800/80 pb-2.5">
            <div className="flex items-center gap-2 font-display text-xs font-bold tracking-[0.16em] text-amber-300 uppercase">
              <SparklesIcon className="size-3.5 text-orange-400" />
              <span>Signal Calibration · {certaintyPct}% Certainty</span>
            </div>
            <button
              type="button"
              onClick={() => setCalOpen(false)}
              aria-label="Close Calibration Deck"
              className="inline-flex size-6 items-center justify-center rounded border border-slate-700/80 text-slate-400 hover:border-cyan-400/60 hover:text-white"
            >
              <XIcon className="size-3.5" />
            </button>
          </div>

          <div className="space-y-4">
            <CalibrationDeck
              open={true}
              onOpenChange={(next) => {
                if (!next) setCalOpen(false)
              }}
              mode={
                calMode === "triage" && triageQueue.length === 0
                  ? "matchup"
                  : calMode
              }
              index={calIndex}
              triageQueue={triageQueue}
              matchupQueue={matchupQueue}
              deltas={calDeltas}
              probes={calProbes}
              certainty={overallCertainty(tagEvidence)}
              taste={tasteData}
              onSwitchMode={() => {
                setCalMode((m) => (m === "triage" ? "matchup" : "triage"))
                setCalIndex(0)
                setCalDeltas({})
                setCalFrozenIds(null)
                setCalFrozenMatchups(null)
              }}
              onTriage={handleCalTriage}
              onAlreadyRead={handleCalAlreadyRead}
              onOpenDossier={handleOpenDossier}
              onMatchup={handleCalMatchup}
              onNextRound={() => {
                setCalRoundSeed((s) => s + 1)
                setCalIndex(0)
                setCalDeltas({})
                setCalFrozenIds(null)
                setCalFrozenMatchups(null)
              }}
              onSyncGitHub={handleCommitGitHub}
            />

            <div className="grid grid-cols-1 items-center gap-4 rounded-lg border border-slate-800/90 bg-[#070b14]/90 p-4 sm:grid-cols-[200px_1fr]">
              <TasteDrift taste={tasteData} todayIso={todayIso} />
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[10.5px] tracking-wider text-slate-400 uppercase">
                    Live Taste Vector
                  </span>
                  <Button
                    data-variant="ghost"
                    className="h-7 px-2 text-xs text-cyan-300"
                    onClick={() => {
                      setCalOpen(false)
                      setTasteOpen(true)
                    }}
                  >
                    Tune sliders →
                  </Button>
                </div>
                <p className="text-xs leading-relaxed text-slate-400">
                  Your polygon updates live as you triage or boost releases. Tuesday&apos;s scan focuses on:
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {(tasteData.discovery_focus ?? []).map((tag) => {
                    const st = getSubgenreStyle(tag)
                    return (
                      <span
                        key={tag}
                        className="inline-flex items-center gap-1.5 rounded-full border border-slate-700/80 bg-[#0b101d] px-2.5 py-0.5 font-mono text-[10.5px] text-slate-200"
                      >
                        <span className="size-1.5 rounded-full" style={{ backgroundColor: st.hex }} />
                        {tasteData.tag_weights[tag]?.label ?? tag}
                      </span>
                    )
                  })}
                </div>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* FLOATING BOTTOM TACTICAL COMMAND DOCK */}
      <nav aria-label="Orbital Bridge Controls" className="command-dock">
        <div className="flex items-center rounded border border-slate-800 bg-[#060912] p-0.5">
          <button
            type="button"
            onClick={() => setLens("trajectory")}
            aria-pressed={lens === "trajectory"}
            className={`inline-flex h-7 items-center gap-1.5 rounded px-2.5 font-display text-[11px] font-semibold tracking-wider uppercase transition-all ${
              lens === "trajectory"
                ? "bg-orange-500/20 text-amber-300 shadow-[inset_0_-2px_0_#f97316]"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <OrbitIcon className="size-3.5" />
            <span>Trajectory</span>
          </button>
          <button
            type="button"
            onClick={() => setLens("galaxy")}
            aria-pressed={lens === "galaxy"}
            className={`inline-flex h-7 items-center gap-1.5 rounded px-2.5 font-display text-[11px] font-semibold tracking-wider uppercase transition-all ${
              lens === "galaxy"
                ? "bg-cyan-500/20 text-cyan-300 shadow-[inset_0_-2px_0_#22d3ee]"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <WaypointsIcon className="size-3.5" />
            <span>Galaxy</span>
          </button>
        </div>

        <div className="hidden h-5 w-px bg-slate-800 sm:block" />

        <div className="hidden sm:block">
          <SegmentedControl
            aria-label="Filter orbital releases"
            value={tierFilter}
            onValueChange={(v) => setTierFilter(v ?? "all")}
          >
            <SegmentedControlIndicator />
            <SegmentedControlItem value="all">All</SegmentedControlItem>
            <SegmentedControlItem value="upcoming">Upcoming</SegmentedControlItem>
            <SegmentedControlItem value="reading">Reading</SegmentedControlItem>
            <SegmentedControlItem value="read">Read</SegmentedControlItem>
          </SegmentedControl>
        </div>

        <div className="h-5 w-px bg-slate-800" />

        <Button
          data-variant={calOpen ? "solid" : "outline"}
          className="h-8 gap-1.5 px-2.5 text-xs"
          onClick={() => {
            setCalOpen((o) => !o)
            setDossierOpen(false)
          }}
        >
          <SparklesIcon className="size-3.5" />
          <span>Calibrate</span>
          <span className="hidden font-mono text-[10px] opacity-80 md:inline">
            {certaintyPct}%
          </span>
        </Button>

        <Button
          data-variant={manifestOpen ? "solid" : "outline"}
          className="h-8 gap-1.5 px-2.5 text-xs"
          onClick={() => setManifestOpen(true)}
        >
          <ListIcon className="size-3.5" />
          <span className="max-sm:sr-only">Manifest</span>
          <span className="font-mono text-[10px] opacity-80">{visibleBooks.length}</span>
        </Button>

        <Button
          data-variant="outline"
          className="h-8 gap-1 px-2.5 text-xs"
          onClick={() => setLogBookOpen(true)}
          title="Log a book you read or want to track"
        >
          <BookPlusIcon className="size-3.5" />
          <span className="hidden md:inline">Log</span>
        </Button>
      </nav>

      {/* SLIDE-OVER MANIFEST / TIMELINE DRAWER (WITH 36PX 3D SUBGENRE MEDALLIONS) */}
      <Drawer open={manifestOpen} onOpenChange={setManifestOpen} side="left">
        <DrawerBackdrop className="bg-black/55 backdrop-blur-[2px]" />
        <DrawerContent className="flex h-full w-full max-w-md flex-col gap-3 border-r border-slate-800 p-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <DrawerTitle className="font-display text-base font-bold tracking-[0.12em] text-white uppercase">
                Signal Manifest
              </DrawerTitle>
              <DrawerDescription className="font-mono text-[11px] text-slate-400">
                Chronological feed &amp; rapid filter across {visibleBooks.length} releases
              </DrawerDescription>
            </div>
            <DrawerClose data-variant="ghost" className="h-7 px-2 text-xs">
              Done
            </DrawerClose>
          </div>

          <div className="space-y-2 border-b border-slate-800/90 pb-3">
            <div className="flex items-center justify-between gap-2">
              <SegmentedControl
                aria-label="Filter releases"
                value={tierFilter}
                onValueChange={(v) => setTierFilter(v ?? "all")}
              >
                <SegmentedControlIndicator />
                <SegmentedControlItem value="all">All</SegmentedControlItem>
                <SegmentedControlItem value="upcoming">Upcoming</SegmentedControlItem>
                <SegmentedControlItem value="reading">Reading</SegmentedControlItem>
                <SegmentedControlItem value="read">Read</SegmentedControlItem>
              </SegmentedControl>

              <Button
                data-variant="ghost"
                className="h-7 px-2 font-mono text-[11px] text-slate-400"
                onClick={() => setSortBy((s) => (s === "date" ? "score" : "date"))}
              >
                <span key={sortBy} className="gyro-flip inline-block">
                  {sortBy === "date" ? "Date ↑" : "Score ↓"}
                </span>
              </Button>
            </div>

            <div className="relative">
              <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-slate-500" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Filter manifest by title, author, tag…"
                className="hud-input h-8 w-full rounded-md border border-slate-800 bg-[#060912] pr-2.5 pl-8 text-xs text-slate-100 outline-none"
              />
            </div>
          </div>

          <div className="timeline-scroll relative min-h-0 flex-1 overflow-y-auto pr-1">
            {visibleBooks.length === 0 ? (
              <div className="sonar-empty py-10 text-center">
                <span aria-hidden="true" className="sonar">
                  <span />
                  <span />
                  <span />
                </span>
                <p className="mt-4 text-xs font-medium text-slate-300">No signals in range</p>
                <p className="mt-1 text-xs text-slate-500">
                  Widen the filter or clear search terms.
                </p>
              </div>
            ) : (
              <Timeline
                key={`${tierFilter}|${sortBy}`}
                aria-label="Upcoming book releases"
                className="relative space-y-1.5"
              >
                {visibleBooks.map((book, idx) => {
                  const active = selectedBook?.id === book.id
                  const { style: subStyle } = getPrimarySubgenre(book.matched_tags)
                  const SubIcon = subStyle.icon
                  const relic = firstSubgenreEmblem(book.matched_tags)
                  const isLast = idx === visibleBooks.length - 1
                  const proximity = orbitalProximity(book.days_until_release)
                  const monthKey = waypointKey(book.release_date)
                  const waypoint =
                    sortBy === "date" &&
                    (idx === 0 || waypointKey(visibleBooks[idx - 1].release_date) !== monthKey)
                      ? waypointLabel(monthKey, todayIso)
                      : undefined
                  return (
                    <TimelineItem
                      key={book.id}
                      onClick={() => handleOpenDossier(book)}
                      data-active={active || undefined}
                      data-waypoint={waypoint}
                      style={{ "--i": Math.min(idx, 14) } as React.CSSProperties}
                      className={`timeline-card group relative flex cursor-pointer items-start gap-3 rounded-lg border px-2.5 py-2.5 ${
                        active
                          ? "border-cyan-500/45 bg-[#101829]"
                          : "border-transparent hover:border-slate-800 hover:bg-[#0d1422]/85"
                      }`}
                    >
                      <div className="relative flex flex-col items-center pt-0.5">
                        <TimelineMarker
                          className="neuro-socket relative z-10 flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-full p-0.5 transition-transform duration-200 group-hover:scale-110"
                          style={{
                            borderColor: active ? subStyle.hex : subStyle.border,
                          }}
                        >
                          {proximity && (
                            <span
                              aria-hidden="true"
                              className="proximity-orbit"
                              style={
                                {
                                  "--orbit-r": `${proximity.radius}px`,
                                  "--orbit-period": `${proximity.period}s`,
                                  "--orbit-strength": proximity.strength,
                                  "--orbit-color": subStyle.hex,
                                } as React.CSSProperties
                              }
                            />
                          )}
                          {relic ? (
                            /* eslint-disable-next-line @next/next/no-img-element */
                            <img
                              src={relic}
                              alt=""
                              aria-hidden="true"
                              className="size-full rounded-full object-contain"
                            />
                          ) : (
                            <SubIcon className="relative size-4" style={{ color: subStyle.hex }} />
                          )}
                        </TimelineMarker>
                        {!isLast && (
                          <TimelineConnector
                            className="mt-1 min-h-6 w-px flex-1 bg-slate-800 transition-colors"
                            style={
                              active
                                ? {
                                    background: `linear-gradient(to bottom, ${subStyle.hex}, transparent)`,
                                  }
                                : undefined
                            }
                          />
                        )}
                      </div>

                      <div className="flex min-w-0 flex-1 items-start justify-between gap-2">
                        <div className="min-w-0">
                          <TimelineTitle className="font-display truncate text-sm font-semibold text-slate-100">
                            {book.title}
                          </TimelineTitle>
                          <TimelineDescription className="truncate text-xs text-slate-400">
                            {book.author}
                          </TimelineDescription>
                          <TimelineTime
                            dateTime={book.release_date}
                            className="mt-1 block font-mono text-[10.5px] text-slate-400"
                          >
                            {formatRelativeDate(book.days_until_release, book.release_date)}
                          </TimelineTime>
                        </div>
                        <div className="flex shrink-0 flex-col items-end gap-1">
                          <span
                            className="rounded border border-slate-700/80 bg-[#080d18] px-1.5 py-0.5 font-mono text-[11px] font-semibold"
                            style={
                              active
                                ? {
                                    borderColor: subStyle.border,
                                    color: subStyle.hex,
                                  }
                                : undefined
                            }
                          >
                            {book.rating ? `${book.rating.toFixed(1)}★` : book.match_score}
                          </span>
                          {book.reading_status === "read" && (
                            <span className="font-mono text-[9.5px] text-emerald-400 uppercase">
                              Read
                            </span>
                          )}
                          {book.reading_status === "dnf" && (
                            <span className="font-mono text-[9.5px] text-rose-400 uppercase">
                              DNF
                            </span>
                          )}
                          {book.reading_status === "reading" && (
                            <span className="font-mono text-[9.5px] text-cyan-400 uppercase">
                              Reading
                            </span>
                          )}
                          <HonorPip honors={book.honors} />
                          {book.user_signal === "liked" && !book.reading_status && (
                            <StarIcon
                              className="size-3 fill-current"
                              style={{ color: "#fb923c" }}
                            />
                          )}
                        </div>
                      </div>
                    </TimelineItem>
                  )
                })}
              </Timeline>
            )}
          </div>
        </DrawerContent>
      </Drawer>

      <LaunchSequence
        books={allScoredBooks}
        todayIso={todayIso}
        onOpenBook={handleOpenDossier}
        onWantToRead={(book) => handleSetReadingStatus(book.id, "want")}
      />

      {/* Command Palette (⌘K) */}
      <RatePrompt
        book={ratePromptBook}
        taste={tasteData}
        onRate={handleRateBook}
        onClose={() => setRatePromptId(null)}
      />

      <CommandPalette
        open={commandOpen}
        onOpenChange={setCommandOpen}
        books={allScoredBooks}
        onSelectBook={(id) => {
          setSelectedBookId(id)
          setDossierOpen(true)
        }}
        onOpenAuthors={() => setAuthorsOpen(true)}
        onOpenTaste={() => setTasteOpen(true)}
        onOpenSync={() => setSyncOpen(true)}
        onToggleCalibration={() => setCalOpen((o) => !o)}
        onCommitGitHub={handleCommitGitHub}
      />

      <AwardWatchDrawer
        open={awardsOpen}
        onOpenChange={setAwardsOpen}
        alerts={honorAlerts}
        seen={seenHonors ?? new Set()}
        onOpenBook={(bookId, key) => {
          markHonorsSeen([key])
          setAwardsOpen(false)
          const book = allScoredBooks.find((b) => b.id === bookId)
          if (book) handleOpenDossier(book)
        }}
        onMarkAllRead={() => markHonorsSeen(honorAlerts.map((a) => a.key))}
        tab={alertTab}
        onTabChange={setAlertTab}
        followingUnread={unreadFollows.length}
        following={
          <FollowingPanel
            books={allScoredBooks}
            authors={authorsData.authors}
            follows={follows ?? EMPTY_FOLLOWS}
            alerts={followAlerts}
            onToggleAuthor={(id) => {
              const a = authorsData.authors.find((x) => x.id === id)
              handleToggleFollowAuthor({ author: a?.name ?? id, author_id: id })
            }}
            onToggleSeries={handleToggleFollowSeries}
            onOpenBook={(bookId, key) => {
              if (key && follows) {
                const alert = followAlerts.find((a) => a.key === key)
                if (alert) updateFollows(markAlertsSeen(follows, [alert]))
              }
              setAwardsOpen(false)
              const book = allScoredBooks.find((b) => b.id === bookId)
              if (book) handleOpenDossier(book)
            }}
            onMarkAllRead={() => follows && updateFollows(markAlertsSeen(follows, unreadFollows))}
          />
        }
      />

      <ReadingLogDrawer
        open={readingLogOpen}
        onOpenChange={setReadingLogOpen}
        books={allScoredBooks}
        taste={tasteData}
        todayIso={todayIso}
        onReorderQueue={handleReorderQueue}
        onStartReading={(id) => handleSetReadingStatus(id, "reading")}
        onFinish={(id) => handleSetReadingStatus(id, "read")}
        onUpdateProgress={handleUpdateProgress}
        onOpenBook={(id) => {
          setReadingLogOpen(false)
          const book = allScoredBooks.find((b) => b.id === id)
          if (book) handleOpenDossier(book)
        }}
      />

      {/* Draggable Drawers */}
      <ProfileDrawer
        open={profileOpen}
        onOpenChange={setProfileOpen}
        profiles={profiles}
        activeProfileId={activeProfileId}
        onSwitchProfile={handleSwitchProfile}
        onCreateProfile={handleCreateProfile}
        onUpdateProfilePatch={handleUpdateProfilePatch}
        onDeleteProfile={handleDeleteProfile}
        onExportProfile={handleExportProfile}
        onImportProfile={handleImportProfile}
      />

      <LogBookDrawer
        open={logBookOpen}
        onOpenChange={setLogBookOpen}
        authors={authorsData.authors}
        taste={tasteData}
        onLogBook={handleLogBook}
      />

      <AuthorsDrawer
        open={authorsOpen}
        onOpenChange={setAuthorsOpen}
        authors={authorsData.authors}
        onAddAuthor={handleAddAuthor}
        onMoveAuthor={handleMoveAuthor}
      />

      <TasteDrawer
        open={tasteOpen}
        onOpenChange={setTasteOpen}
        taste={tasteData}
        onChangeThreshold={(val) => {
          const nextTaste = { ...tasteData, email_threshold: val }
          setTasteData(nextTaste)
          persistLocal(authorsData, nextTaste, booksData)
        }}
        onChangeWeight={(tagKey, val) => {
          const prevWeight = Number(tasteData.tag_weights[tagKey]?.weight ?? val)
          const nextTaste: TasteData = {
            ...tasteData,
            feedback_history: recordTune(
              tasteData.feedback_history,
              tagKey,
              tasteData.tag_weights[tagKey]?.label ?? tagKey,
              Math.round((val - prevWeight) * 1000) / 1000,
              localIsoDate()
            ),
            tag_weights: {
              ...tasteData.tag_weights,
              [tagKey]: { ...tasteData.tag_weights[tagKey], weight: val },
            },
          }
          nextTaste.discovery_focus = computeDiscoveryFocus(nextTaste)
          setTasteData(nextTaste)
          persistLocal(authorsData, nextTaste, booksData)
        }}
      />

      <SyncDrawer
        open={syncOpen}
        onOpenChange={setSyncOpen}
        initialRepo={ghRepo}
        initialBranch={ghBranch}
        initialToken={ghToken}
        onSaveSettings={(r, b, t) => {
          setGhRepo(r)
          setGhBranch(b)
          setGhToken(t)
          localStorage.setItem("perihelion_gh_repo", r)
          localStorage.setItem("perihelion_gh_branch", b)
          if (t) localStorage.setItem("perihelion_gh_token", t)
          else localStorage.removeItem("perihelion_gh_token")
          toaster("Saved GitHub sync settings locally")
        }}
        onClearToken={() => {
          setGhToken("")
          localStorage.removeItem("perihelion_gh_token")
          toaster("Cleared saved GitHub token")
        }}
        onCommitGitHub={handleCommitGitHub}
        onCopyUrl={(url) => {
          navigator.clipboard?.writeText(url)
          toaster("Copied feed URL")
        }}
      />

      {/* Toast Region */}
      <ToastRegion toaster={toaster}>
        {() => (
          <Toast>
            <div data-slot="stack">
              <ToastTitle />
              <ToastDescription />
            </div>
            <ToastAction data-variant="solid" />
          </Toast>
        )}
      </ToastRegion>
    </div>
  )
}
