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
  Author,
  AuthorsData,
  AuthorTier,
  BookRecord,
  BooksData,
  PairSide,
  ReadingStatus,
  RunsData,
  ScoredBook,
  TasteData,
  ThemesData,
} from "@/lib/types"
import {
  computeDiscoveryFocus,
  formatPrediction,
  localIsoDate,
  scoreBooks,
  slugify,
  type ModelScoredBook,
} from "@/lib/scoring"
import { buildModel, savePosterior, tagWeightView, type ModelInputs, type ThemeDecisionArgs } from "@/lib/model"
import {
  ARCHETYPES,
  LEGACY_PAIRS,
  answeredPairKeys,
  certainty,
  matchupProbe,
  pairRecord,
  pickMatchups,
  pickTriageRound,
  readChanceOf,
  shouldStop,
  triageProbe,
  type Matchup,
  type Probe,
} from "@/lib/calibration"
import { isBacklist, onReleaseRadar, releaseLabel } from "@/lib/backlist"
import {
  recordAddAuthor,
  recordAlreadyRead,
  recordBoost,
  recordDismiss,
  recordDnf,
  recordLog,
  recordMatchup,
  recordMoveAuthor,
  recordRating,
  recordRemoveAuthor,
  recordThemeDecision,
  recordTriage,
  type SignalResult,
  type SignalState,
} from "@/lib/signals"
import { rebaseAfterSync, sameContent } from "@/lib/merge"
import { parseSnapshot } from "@/lib/schema"
import { syncToGitHub } from "@/lib/sync"
import {
  DEFAULT_EDITION_LANGUAGE,
  type EditionLanguage,
  type LiveAuthorHit,
  canonicalAuthorId,
  dedupeLiveBooks,
  fetchBooksForAuthor,
  fetchBooksForRoster,
  fetchExpansionAuthorsLive,
  findCanonicalAuthor,
  getEditionLanguageOption,
  mergeFetchedBooks,
  normalizeEditionLanguage,
  pruneUntouchedLiveBooks,
  searchBooksLiveByQuery,
} from "@/lib/live-catalog"
import { normalize, stripSeriesSuffix } from "@/lib/covers"
import {
  type BookAuthorEngagementReason,
  expandAuthorFromBook,
  pickExpansionTargetTags,
  seedTasteFromRoster,
  suggestExpansionAuthors,
} from "@/lib/expansion"
import {
  type CatalogUpdateDiff,
  type LocalFileHandle,
  type MemoryFileEnvelope,
  clearStoredFileHandle,
  computeCatalogFingerprint,
  ensureHandlePermission,
  inspectCatalogUpdate,
  linkNewMemoryFile,
  loadStoredFileHandle,
  mergeCatalogUpdateSafely,
  openLinkedMemoryFile,
  parseMemoryEnvelope,
  supportsFileSystemAccess,
  writeEnvelopeToHandle,
} from "@/lib/local-memory"
import {
  type CloudSyncMeta,
  type CloudSyncState,
  cloudSyncStorageKey,
  ensureCloudSyncMeta,
  extractSyncKeyFromHash,
  mergeMemoryEnvelopes,
  normalizeSyncKey,
  pullCloudProfile,
  pushCloudProfile,
  requestPersistentStorage,
  saveCloudSyncMeta,
} from "@/lib/cloud-sync"
import { NO_HINTS, compareByHints, type DiscoveryHints } from "@/lib/discovery-hints"
import { AuthorOnboarding, STARTER_POOL } from "./author-onboarding"
import { BookDossier } from "./book-dossier"
import { CalibrationDeck, type TasteMatchup } from "./calibration-deck"
import { CommandPalette } from "./command-palette"
import { RatePrompt } from "./rate-prompt"
import { SaveProfilePopover } from "./save-profile-popover"
import {
  AuthorsDrawer,
  LogBookDrawer,
  ProfileDrawer,
  SyncDrawer,
  TasteDrawer,
  type AddAuthorMeta,
  type LogBookInput,
  type SoftProfileMeta,
} from "./drawers"
import { firstSubgenreEmblem, patchSrcById, spritePath } from "@/lib/assets"
import {
  horizonCutoff,
  buildDynamicThemes,
  pickHorizonNudges,
  slugifyTheme,
  themeDistribution,
  themeSearchQuery,
} from "@/lib/themes"
import { SpriteAnimation } from "./sprite-animation"
import { DecodedText } from "./decoded-text"
import { OrbitalBridge } from "./orbital-bridge"
import { OrbitalTrajectory } from "./orbital-trajectory"
import { isoWeek } from "@/lib/similarity"
import { screenScouted } from "@/lib/discovery"
import { HonorPip } from "./honor-badge"
import { AwardWatchDrawer, type AlertTab } from "./award-watch"
import { FollowingPanel } from "./following-panel"
import {
  EMPTY_FOLLOWS,
  collectFollowAlerts,
  followAuthor,
  followAuthors,
  loadFollows,
  makeAuthorResolver,
  markAlertsSeen,
  sameAuthor,
  saveFollows,
  seriesKey,
  seriesOf,
  snapshotFor,
  toggleAuthor,
  toggleSeries,
  unfollowAuthor,
  type FollowState,
} from "@/lib/follows"
import { ReadingLogDrawer, type ReadingProgressPatch } from "./reading-log"
import { rankQueue } from "@/lib/reading-stats"
import {
  awardInfo,
  collectHonorAlerts,
  groupHonorAlertsByBook,
  honorStageLabel,
  isWin,
  seenAlertKeys,
  unseenHonorAlerts,
} from "@/lib/honors"
import { TasteDrift } from "./taste-drift"
import { WildcardCard } from "./wildcard-card"
import { BookConstellation } from "./book-constellation"
import { LaunchSequence } from "./launch-sequence"
import { estimateFinish } from "@/lib/reading-stats"
import { recordTune } from "@/lib/taste-history"
import { getPrimarySubgenre, getSubgenreStyle } from "@/lib/subgenres"
import {
  computePerihelionProgression,
  createBaselineProgressionRecord,
  detectProgressionEvents,
  loadProgressionRecord,
  progressionStorageKey,
  saveProgressionRecord,
  syncProgressionRecord,
  type OrbitalRank,
  type ProgressionRecord,
} from "@/lib/progression"
import {
  TelemetryCelebrationOverlay,
  TelemetryRankDrawer,
  eventToCelebrationPayload,
  type TelemetryCelebrationPayload,
} from "./progression-celebration"

const LOCAL_STATE_KEY = "perihelion_local_state_v1"
const PROFILES_INDEX_KEY = "perihelion_profiles_index_v1"
const ACTIVE_PROFILE_KEY = "perihelion_active_profile_v1"
const HONOR_SEEN_KEY = "perihelion_honor_seen_v1"
const INITIATED_KEY = "perihelion_initiated_v1"
const PROFILE_WIZARD_KEY = "perihelion_profile_wizard_v1"
const SAVE_NUDGE_DISMISSED_KEY = "perihelion_save_nudge_dismissed_v1"
const PREFERRED_LANGUAGE_KEY = "perihelion_preferred_language_v1"
const DISMISSED_EXPANSION_KEY = "perihelion_dismissed_expansion_v1"

const DEFAULT_PROFILE: SoftProfileMeta = {
  id: "default",
  name: "David",
  createdAt: "2026-12-07",
  patchId: "patch-1",
}

const subscribeToNothing = () => () => {}

/** Award key → taste.award_boosts name, for the model's honor features. */
const AWARD_BOOST_OF = (key: string) => awardInfo(key).boost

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
  /** Weekly-enrichment tie-breakers for ranking (lib/discovery-hints.ts). */
  discoveryHints?: DiscoveryHints
  /** Theme vocabulary from data/themes.json (plan F); decisions replay from feedback_history. */
  themesData?: ThemesData
}

export function BookRadarWorkspace({
  initialAuthors,
  initialTaste,
  initialBooks,
  initialRuns,
  discoveryHints = NO_HINTS,
  themesData,
}: BookRadarWorkspaceProps) {
  const [toaster] = React.useState(() => createToaster())
  React.useEffect(() => () => toaster.dismiss(), [toaster])

  const [authorsData, setAuthorsData] = React.useState<AuthorsData>(initialAuthors)
  const [tasteData, setTasteData] = React.useState<TasteData>(initialTaste)
  const [booksData, setBooksData] = React.useState<BooksData>(initialBooks)
  // Latest state for async handlers (A6: actions taken while a sync is in flight must survive it).
  const latestRef = React.useRef({ authorsData, tasteData, booksData })
  React.useEffect(() => {
    latestRef.current = { authorsData, tasteData, booksData }
  }, [authorsData, tasteData, booksData])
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
  const [frontierOnly, setFrontierOnly] = React.useState(false)
  const [scoutingThemeKey, setScoutingThemeKey] = React.useState<string | null>(null)
  const [addingTheme, setAddingTheme] = React.useState(false)
  const [newThemeName, setNewThemeName] = React.useState("")
  const [brandDecodeKey, setBrandDecodeKey] = React.useState(0)
  const [boostWave, setBoostWave] = React.useState<{ bookId: string; seq: number } | null>(null)
  const [calMode, setCalMode] = React.useState<"triage" | "matchup">("triage")
  const [calIndex, setCalIndex] = React.useState(0)
  // The model's subgenre weights (slider scale) when the round started, so
  // the end of a round can show how far the answers moved them.
  const [calBaseline, setCalBaseline] = React.useState<Record<string, number> | null>(null)
  const [calRoundSeed, setCalRoundSeed] = React.useState(0)
  // The round's cards are frozen at the first answer, so answering a card
  // (which changes the model and the pool) can't reshuffle the cards still
  // to come. Matchups are generated, so the cards themselves are frozen.
  const [calFrozenIds, setCalFrozenIds] = React.useState<string[] | null>(null)
  const [calFrozenMatchups, setCalFrozenMatchups] = React.useState<Matchup[] | null>(null)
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
  const [profileNameInput, setProfileNameInput] = React.useState<string>(DEFAULT_PROFILE.name)
  const [onboardingOpen, setOnboardingOpen] = React.useState(false)
  const [onboardingSessionKey, setOnboardingSessionKey] = React.useState(0)
  const [isFirstLaunch, setIsFirstLaunch] = React.useState(false)
  const [canCloseOnboarding, setCanCloseOnboarding] = React.useState(true)
  const [fetchingStatus, setFetchingStatus] = React.useState<string | null>(null)

  const [ghRepo, setGhRepo] = React.useState("drphagefordays/perihelion")
  const [ghBranch, setGhBranch] = React.useState("main")
  const [ghToken, setGhToken] = React.useState("")
  const [pendingUpdate, setPendingUpdate] = React.useState<CatalogUpdateDiff | null>(null)
  const [linkedFileName, setLinkedFileName] = React.useState<string | null>(null)
  const [linkedFileNeedsReconnect, setLinkedFileNeedsReconnect] = React.useState(false)
  const [diskSupported, setDiskSupported] = React.useState(false)
  const [handleChecked, setHandleChecked] = React.useState(false)
  const [saveNudgeDismissed, setSaveNudgeDismissed] = React.useState(true)
  const [cloudSyncKey, setCloudSyncKey] = React.useState<string>("")
  const [cloudSyncStatus, setCloudSyncStatus] = React.useState<CloudSyncState>("idle")
  const [cloudSyncVersion, setCloudSyncVersion] = React.useState<number>(0)
  const [cloudSyncLastAt, setCloudSyncLastAt] = React.useState<string | null>(null)
  const [cloudSyncError, setCloudSyncError] = React.useState<string | null>(null)
  const [preferredLanguage, setPreferredLanguage] = React.useState<EditionLanguage>(DEFAULT_EDITION_LANGUAGE)
  const [dismissedSuggestions, setDismissedSuggestions] = React.useState<Set<string>>(() => new Set())
  const [liveExpansionHits, setLiveExpansionHits] = React.useState<(LiveAuthorHit & { matchedTag: string })[]>([])
  const [scoutingExpansion, setScoutingExpansion] = React.useState(false)
  const [rankDrawerOpen, setRankDrawerOpen] = React.useState(false)
  const [activeCelebration, setActiveCelebration] = React.useState<TelemetryCelebrationPayload | null>(null)
  const [floatingTp, setFloatingTp] = React.useState<{ delta: number; seq: number } | null>(null)

  const fileHandleRef = React.useRef<LocalFileHandle | null>(null)
  const progressionRecordRef = React.useRef<ProgressionRecord | null>(null)
  const progressionHydratedRef = React.useRef<boolean>(false)
  const prevPointsRef = React.useRef<number | null>(null)
  const celebrationSeqRef = React.useRef<number>(1)
  const cloudMetaRef = React.useRef<CloudSyncMeta | null>(null)
  const cloudTimerRef = React.useRef<number | null>(null)
  const cloudInFlightRef = React.useRef<boolean>(false)
  const cloudPendingRef = React.useRef<boolean>(false)
  const flushCloudSyncRef = React.useRef<((silent?: boolean) => Promise<void>) | null>(null)
  const applyEnvelopeRef = React.useRef<((env: MemoryFileEnvelope, opts?: { skipCloudPush?: boolean }) => void) | null>(null)
  const followsRef = React.useRef<FollowState>(EMPTY_FOLLOWS)
  const seenHonorsRef = React.useRef<Set<string>>(new Set())
  const profilesRef = React.useRef<SoftProfileMeta[]>([DEFAULT_PROFILE])
  const activeProfileIdRef = React.useRef<string>("default")
  const profileNameRef = React.useRef<string>(DEFAULT_PROFILE.name)
  const preferredLanguageRef = React.useRef<EditionLanguage>(DEFAULT_EDITION_LANGUAGE)
  React.useEffect(() => {
    if (follows) followsRef.current = follows
  }, [follows])
  React.useEffect(() => {
    if (seenHonors) seenHonorsRef.current = seenHonors
  }, [seenHonors])
  React.useEffect(() => {
    profilesRef.current = profiles
  }, [profiles])
  React.useEffect(() => {
    activeProfileIdRef.current = activeProfileId
  }, [activeProfileId])
  React.useEffect(() => {
    profileNameRef.current = profileNameInput
  }, [profileNameInput])
  React.useEffect(() => {
    preferredLanguageRef.current = preferredLanguage
  }, [preferredLanguage])

  const upstreamSnapshot = React.useMemo(
    () => ({ authorsData: initialAuthors, tasteData: initialTaste, booksData: initialBooks }),
    [initialAuthors, initialTaste, initialBooks]
  )
  const upstreamCatalogFp = React.useMemo(
    () => computeCatalogFingerprint(upstreamSnapshot),
    [upstreamSnapshot]
  )
  const catalogFpKey = (profileId: string) => `perihelion_catalog_fp_${profileId}_v1`

  // Null on the server (static export), the reader's local date on the client.
  const todayIso = React.useSyncExternalStore(
    subscribeToNothing,
    localIsoDate,
    () => null
  )

  const loadProfileData = React.useCallback(
    (profileId: string) => {
      const loadedFollows = loadFollows(profileId)
      followsRef.current = loadedFollows
      setFollows(loadedFollows)
      progressionRecordRef.current = loadProgressionRecord(profileId)
      progressionHydratedRef.current = false
      prevPointsRef.current = null
      try {
        const saved = JSON.parse(
          localStorage.getItem(profileStorageKey(profileId)) || "null"
        )
        const { snapshot, issues } = saved ? parseSnapshot(saved) : { snapshot: null, issues: [] }
        if (issues.length) console.warn("Perihelion: saved profile had problems", issues)
        if (snapshot) {
          const isDefault = profileId === "default"
          const activeLang = normalizeEditionLanguage(localStorage.getItem(PREFERRED_LANGUAGE_KEY))
          const { books: cleanedBooks, removedCount } = dedupeLiveBooks(snapshot.booksData.books, activeLang)
          const nextBooksData =
            removedCount > 0 ? { ...snapshot.booksData, books: cleanedBooks } : snapshot.booksData
          // Keep user's saved personal memory intact on load; surface an
          // opt-in update banner when upstream catalog data has changed.
          setAuthorsData(snapshot.authorsData)
          setTasteData(snapshot.tasteData)
          setBooksData(nextBooksData)
          setDirty(isDefault && saved.synced !== true)

          const seenFp = localStorage.getItem(catalogFpKey(profileId))
          if (!seenFp) {
            localStorage.setItem(catalogFpKey(profileId), upstreamCatalogFp)
            setPendingUpdate(null)
          } else if (seenFp !== upstreamCatalogFp) {
            const includeStarter = isDefault && localStorage.getItem(INITIATED_KEY) !== "custom"
            const diff = inspectCatalogUpdate(snapshot, upstreamSnapshot, includeStarter)
            if (diff.newBooksForUser + diff.newStarterBooks + diff.updatedMetadata > 0) {
              setPendingUpdate(diff)
            } else {
              localStorage.setItem(catalogFpKey(profileId), upstreamCatalogFp)
              setPendingUpdate(null)
            }
          } else {
            setPendingUpdate(null)
          }
          return
        }
      } catch {
        // Fall through to initial data
      }
      setAuthorsData(initialAuthors)
      setTasteData(initialTaste)
      setBooksData(initialBooks)
      setDirty(false)
      setPendingUpdate(null)
      try {
        localStorage.setItem(catalogFpKey(profileId), upstreamCatalogFp)
      } catch {
        // Ignore storage errors
      }
    },
    [initialAuthors, initialTaste, initialBooks, upstreamCatalogFp, upstreamSnapshot]
  )

  const buildMemoryEnvelope = React.useCallback(
    (
      nextAuthors: AuthorsData,
      nextTaste: TasteData,
      nextBooks: BooksData,
      nextProfileName?: string,
      nextLanguage?: EditionLanguage
    ): MemoryFileEnvelope => {
      const cleanName = (nextProfileName ?? profileNameRef.current).trim()
      const liveSummary = computePerihelionProgression({
        authors: nextAuthors.authors,
        books: nextBooks.books,
        taste: nextTaste,
        follows: followsRef.current,
      })
      const progressionSnapshot = syncProgressionRecord(progressionRecordRef.current, liveSummary)
      return {
        app: "perihelion",
        schema_version: 1,
        saved_at: new Date().toISOString(),
        profile_name: cleanName || undefined,
        preferred_language: nextLanguage ?? preferredLanguageRef.current,
        catalog_fingerprint: upstreamCatalogFp,
        state: { authorsData: nextAuthors, tasteData: nextTaste, booksData: nextBooks },
        follows: followsRef.current,
        seen_honors: [...seenHonorsRef.current],
        progression: progressionSnapshot,
      }
    },
    [upstreamCatalogFp]
  )

  const flushCloudSyncNow = React.useCallback(
    async (silent = true) => {
      const meta = cloudMetaRef.current
      if (!meta || !meta.enabled || !meta.syncKey) return
      if (cloudInFlightRef.current) {
        cloudPendingRef.current = true
        return
      }
      cloudInFlightRef.current = true
      setCloudSyncStatus("syncing")
      setCloudSyncError(null)
      const pid = activeProfileIdRef.current
      const cur = latestRef.current
      const envelope = buildMemoryEnvelope(cur.authorsData, cur.tasteData, cur.booksData)

      const res = await pushCloudProfile({
        app: "perihelion",
        syncKey: meta.syncKey,
        envelope,
        expectedVersion: meta.version,
      })

      cloudInFlightRef.current = false
      if (res.status === "ok") {
        const nextMeta: CloudSyncMeta = {
          ...meta,
          version: res.version,
          lastSyncedAt: res.updatedAt,
        }
        cloudMetaRef.current = nextMeta
        saveCloudSyncMeta(cloudSyncStorageKey("perihelion", pid), nextMeta)
        setCloudSyncVersion(res.version)
        setCloudSyncLastAt(res.updatedAt)
        setCloudSyncStatus("synced")
        setCloudSyncError(null)
        if (res.mergedEnvelope) {
          applyEnvelopeRef.current?.(res.mergedEnvelope, { skipCloudPush: true })
        }
        if (!silent) {
          toaster(`Encrypted cloud profile synced (v${res.version})`)
        }
      } else {
        setCloudSyncStatus(res.offline ? "offline" : "error")
        setCloudSyncError(res.offline ? null : res.message)
        if (!silent) {
          toaster("Cloud sync failed", { description: res.message })
        }
      }

      if (cloudPendingRef.current) {
        cloudPendingRef.current = false
        if (cloudTimerRef.current) window.clearTimeout(cloudTimerRef.current)
        cloudTimerRef.current = window.setTimeout(() => {
          cloudTimerRef.current = null
          void flushCloudSyncRef.current?.(true)
        }, 500)
      }
    },
    [buildMemoryEnvelope, toaster]
  )
  React.useEffect(() => {
    flushCloudSyncRef.current = flushCloudSyncNow
  }, [flushCloudSyncNow])

  const scheduleCloudPush = React.useCallback(
    (delayMs = 1500) => {
      const meta = cloudMetaRef.current
      if (!meta || !meta.enabled || !meta.syncKey) return
      if (cloudTimerRef.current) window.clearTimeout(cloudTimerRef.current)
      cloudTimerRef.current = window.setTimeout(() => {
        cloudTimerRef.current = null
        void flushCloudSyncNow(true)
      }, delayMs)
    },
    [flushCloudSyncNow]
  )

  const handleLinkCloudKey = React.useCallback(async (rawKey: string): Promise<boolean> => {
    const normalized = normalizeSyncKey(rawKey)
    if (!normalized) return false
    setCloudSyncStatus("syncing")
    setCloudSyncError(null)
    const res = await pullCloudProfile({ app: "perihelion", syncKey: normalized })
    if (res.status === "ok") {
      const pid = activeProfileIdRef.current
      const nextMeta: CloudSyncMeta = {
        syncKey: normalized,
        version: res.version,
        lastSyncedAt: res.updatedAt,
        enabled: true,
      }
      cloudMetaRef.current = nextMeta
      saveCloudSyncMeta(cloudSyncStorageKey("perihelion", pid), nextMeta)
      setCloudSyncKey(normalized)
      setCloudSyncVersion(res.version)
      setCloudSyncLastAt(res.updatedAt)
      setCloudSyncStatus("synced")
      setCloudSyncError(null)
      applyEnvelopeRef.current?.(res.envelope, { skipCloudPush: true })
      toaster("Restored encrypted profile from Cloud Sync", {
        description: `Vault v${res.version} linked to this browser`,
      })
      return true
    }
    if (res.status === "error") {
      setCloudSyncStatus(res.offline ? "offline" : "error")
      setCloudSyncError(res.message)
    } else {
      setCloudSyncStatus(cloudMetaRef.current?.version ? "synced" : "idle")
    }
    return false
  }, [toaster])

  // Restore browser localStorage profiles, calibration & GitHub settings after mount
  // localStorage is only readable after hydration (the page is a static
  // export), so restoring from it in an effect is the intended sync.
  React.useEffect(() => {
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setGhRepo(localStorage.getItem("perihelion_gh_repo") || "drphagefordays/perihelion")
      setGhBranch(localStorage.getItem("perihelion_gh_branch") || "main")
      setGhToken(localStorage.getItem("perihelion_gh_token") || "")
      try {
        const rawSeen = localStorage.getItem(HONOR_SEEN_KEY)
        if (rawSeen === null) {
          // First visit: baseline-seed existing catalog honors so they remain
          // browsable in Award Watch ("Earlier") without popping an immediate
          // unsolicited toast on launch. Future new honors/upgrades will alert.
          const baseline = collectHonorAlerts(initialBooks.books).map((a) => a.key)
          const baselineSet = new Set(baseline)
          seenHonorsRef.current = baselineSet
          setSeenHonors(baselineSet)
          try {
            localStorage.setItem(HONOR_SEEN_KEY, JSON.stringify(baseline))
          } catch {
            // Ignore storage errors
          }
        } else {
          const parsed = JSON.parse(rawSeen)
          const loaded = new Set<string>(
            Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : []
          )
          seenHonorsRef.current = loaded
          setSeenHonors(loaded)
        }
      } catch {
        const baselineSet = new Set(collectHonorAlerts(initialBooks.books).map((a) => a.key))
        seenHonorsRef.current = baselineSet
        setSeenHonors(baselineSet)
      }

      const savedProfiles = JSON.parse(
        localStorage.getItem(PROFILES_INDEX_KEY) || "null"
      ) as SoftProfileMeta[] | null
      const list =
        Array.isArray(savedProfiles) && savedProfiles.length > 0
          ? savedProfiles
          : [DEFAULT_PROFILE]
      profilesRef.current = list
      setProfiles(list)

      const savedActive = localStorage.getItem(ACTIVE_PROFILE_KEY) || "default"
      const validActive = list.some((p) => p.id === savedActive)
        ? savedActive
        : "default"
      activeProfileIdRef.current = validActive
      setActiveProfileId(validActive)
      loadProfileData(validActive)
      setDiskSupported(supportsFileSystemAccess())

      const savedLang = normalizeEditionLanguage(localStorage.getItem(PREFERRED_LANGUAGE_KEY))
      preferredLanguageRef.current = savedLang
      setPreferredLanguage(savedLang)
      try {
        const rawDismissed = JSON.parse(localStorage.getItem(DISMISSED_EXPANSION_KEY) || "[]")
        if (Array.isArray(rawDismissed)) {
          setDismissedSuggestions(new Set(rawDismissed.filter((x): x is string => typeof x === "string")))
        }
      } catch {
        // Ignore storage errors
      }

      const activeMeta = list.find((p) => p.id === validActive) ?? DEFAULT_PROFILE
      const initiatedMode = localStorage.getItem(INITIATED_KEY)
      const nudgeDismissed = localStorage.getItem(SAVE_NUDGE_DISMISSED_KEY) === "1"
      setSaveNudgeDismissed(nudgeDismissed)

      const hasExistingData = Boolean(
        localStorage.getItem(profileStorageKey(validActive)) ||
          (Array.isArray(savedProfiles) && savedProfiles.length > 0)
      )
      const hashSyncKey = extractSyncKeyFromHash(window.location.hash)
      if (!initiatedMode && !hasExistingData && !hashSyncKey) {
        profileNameRef.current = ""
        setProfileNameInput("")
        setIsFirstLaunch(true)
        setCanCloseOnboarding(false)
        setOnboardingSessionKey((k) => k + 1)
        setOnboardingOpen(true)
        localStorage.setItem(catalogFpKey(validActive), upstreamCatalogFp)
      } else {
        if (!initiatedMode && !hashSyncKey) localStorage.setItem(INITIATED_KEY, "existing")
        profileNameRef.current = activeMeta.name
        setProfileNameInput(activeMeta.name)
      }

      // Restore previously linked local disk file handle if available
      void loadStoredFileHandle("perihelion").then(async (handle) => {
        if (handle) {
          fileHandleRef.current = handle
          setLinkedFileName(handle.name)
          const granted = await ensureHandlePermission(handle, "readwrite", false)
          setLinkedFileNeedsReconnect(!granted)
        }
        setHandleChecked(true)
      })

      // Initialize zero-knowledge encrypted Cloud Sync (auto-generates Sync Key or imports #sync= link)
      void requestPersistentStorage()
      if (hashSyncKey) {
        try {
          window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`)
        } catch {
          // Ignore history errors
        }
        void handleLinkCloudKey(hashSyncKey).then((found) => {
          if (!found) {
            const nextMeta: CloudSyncMeta = {
              syncKey: hashSyncKey,
              version: 0,
              lastSyncedAt: null,
              enabled: true,
            }
            cloudMetaRef.current = nextMeta
            saveCloudSyncMeta(cloudSyncStorageKey("perihelion", validActive), nextMeta)
            setCloudSyncKey(hashSyncKey)
            setCloudSyncVersion(0)
            setCloudSyncLastAt(null)
            scheduleCloudPush(400)
          }
        })
      } else {
        const meta = ensureCloudSyncMeta(cloudSyncStorageKey("perihelion", validActive))
        cloudMetaRef.current = meta
        setCloudSyncKey(meta.syncKey)
        setCloudSyncVersion(meta.version)
        setCloudSyncLastAt(meta.lastSyncedAt)
        setCloudSyncStatus(meta.version > 0 ? "synced" : "idle")

        if (meta.version > 0) {
          void pullCloudProfile({ app: "perihelion", syncKey: meta.syncKey }).then((res) => {
            if (res.status === "ok" && res.version > meta.version) {
              const cur = latestRef.current
              const localEnv = buildMemoryEnvelope(cur.authorsData, cur.tasteData, cur.booksData)
              const merged = mergeMemoryEnvelopes(res.envelope, localEnv)
              const nextMeta: CloudSyncMeta = {
                ...meta,
                version: res.version,
                lastSyncedAt: res.updatedAt,
              }
              cloudMetaRef.current = nextMeta
              saveCloudSyncMeta(cloudSyncStorageKey("perihelion", validActive), nextMeta)
              setCloudSyncVersion(res.version)
              setCloudSyncLastAt(res.updatedAt)
              setCloudSyncStatus("synced")
              applyEnvelopeRef.current?.(merged, { skipCloudPush: true })
            }
          })
        } else if (initiatedMode || hasExistingData) {
          scheduleCloudPush(1600)
        }
      }
    } catch {
      setHandleChecked(true)
    }
  }, [buildMemoryEnvelope, handleLinkCloudKey, initialBooks.books, loadProfileData, scheduleCloudPush, upstreamCatalogFp])

  // Flush pending encrypted cloud sync on tab hide or network reconnect
  React.useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === "hidden" && cloudTimerRef.current) {
        window.clearTimeout(cloudTimerRef.current)
        cloudTimerRef.current = null
        void flushCloudSyncNow(true)
      }
    }
    const onOnline = () => {
      if (cloudMetaRef.current?.enabled) {
        void flushCloudSyncNow(true)
      }
    }
    document.addEventListener("visibilitychange", onVisibility)
    window.addEventListener("online", onOnline)
    return () => {
      document.removeEventListener("visibilitychange", onVisibility)
      window.removeEventListener("online", onOnline)
    }
  }, [flushCloudSyncNow])

  const persistLocal = React.useCallback(
    (
      nextAuthors: AuthorsData,
      nextTaste: TasteData,
      nextBooks: BooksData,
      targetProfileId?: string,
      opts?: { skipCloudPush?: boolean }
    ) => {
      latestRef.current = { authorsData: nextAuthors, tasteData: nextTaste, booksData: nextBooks }
      const pid = targetProfileId ?? activeProfileIdRef.current
      try {
        localStorage.setItem(
          profileStorageKey(pid),
          JSON.stringify({
            saved_at: new Date().toISOString(),
            authorsData: nextAuthors,
            tasteData: nextTaste,
            booksData: nextBooks,
          })
          // No `synced` flag: this copy has changes GitHub doesn't have yet.
        )
      } catch {
        // Ignore quota errors
      }
      if (pid === "default") setDirty(true)
      const handle = fileHandleRef.current
      if (handle) {
        void writeEnvelopeToHandle(handle, buildMemoryEnvelope(nextAuthors, nextTaste, nextBooks), false).then((ok) => {
          if (!ok) setLinkedFileNeedsReconnect(true)
        })
      }
      if (!opts?.skipCloudPush) {
        scheduleCloudPush()
      }
    },
    [buildMemoryEnvelope, scheduleCloudPush]
  )

  const handleSwitchProfile = (profileId: string) => {
    activeProfileIdRef.current = profileId
    setActiveProfileId(profileId)
    localStorage.setItem(ACTIVE_PROFILE_KEY, profileId)
    setActiveCelebration(null)
    setFloatingTp(null)
    loadProfileData(profileId)
    setCalIndex(0)
    setCalBaseline(null)
    setCalFrozenIds(null)
    setCalFrozenMatchups(null)
    setProfileOpen(false)
    const found = profilesRef.current.find((p) => p.id === profileId)
    const nextName = found?.name ?? profileId
    profileNameRef.current = nextName
    setProfileNameInput(nextName)
    const nextCloud = ensureCloudSyncMeta(cloudSyncStorageKey("perihelion", profileId))
    cloudMetaRef.current = nextCloud
    setCloudSyncKey(nextCloud.syncKey)
    setCloudSyncVersion(nextCloud.version)
    setCloudSyncLastAt(nextCloud.lastSyncedAt)
    setCloudSyncStatus(nextCloud.version > 0 ? "synced" : "idle")
    setCloudSyncError(null)
    toaster(`Switched to ${nextName}`)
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
    profilesRef.current = nextProfiles
    setProfiles(nextProfiles)
    localStorage.setItem(PROFILES_INDEX_KEY, JSON.stringify(nextProfiles))
    localStorage.setItem(ACTIVE_PROFILE_KEY, id)
    activeProfileIdRef.current = id
    profileNameRef.current = name
    setProfileNameInput(name)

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
    const freshFollows = loadFollows(id)
    followsRef.current = freshFollows
    setFollows(freshFollows)
    const freshSummary = computePerihelionProgression({
      authors: nextAuthors.authors,
      books: nextBooks.books,
      taste: nextTaste,
      follows: freshFollows,
    })
    const freshProg = createBaselineProgressionRecord(freshSummary)
    progressionRecordRef.current = freshProg
    prevPointsRef.current = freshSummary.points
    progressionHydratedRef.current = true
    saveProgressionRecord(id, freshProg)
    setActiveCelebration(null)
    setFloatingTp(null)
    const nextCloud = ensureCloudSyncMeta(cloudSyncStorageKey("perihelion", id))
    cloudMetaRef.current = nextCloud
    setCloudSyncKey(nextCloud.syncKey)
    setCloudSyncVersion(nextCloud.version)
    setCloudSyncLastAt(nextCloud.lastSyncedAt)
    setCloudSyncStatus("idle")
    setCloudSyncError(null)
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
    localStorage.removeItem(progressionStorageKey(profileId))
    if (activeProfileId === profileId) {
      handleSwitchProfile("default")
    } else {
      toaster("Deleted profile")
    }
  }

  const handleChangeProfileName = React.useCallback(
    (nextName: string) => {
      profileNameRef.current = nextName
      setProfileNameInput(nextName)
      const clean = nextName.trim()
      const pid = activeProfileIdRef.current
      const nextProfiles = profilesRef.current.map((p) =>
        p.id === pid ? { ...p, name: clean || (pid === "default" ? DEFAULT_PROFILE.name : p.name) } : p
      )
      profilesRef.current = nextProfiles
      setProfiles(nextProfiles)
      try {
        localStorage.setItem(PROFILES_INDEX_KEY, JSON.stringify(nextProfiles))
      } catch {
        // Ignore storage errors
      }
      const handle = fileHandleRef.current
      if (handle) {
        const cur = latestRef.current
        void writeEnvelopeToHandle(
          handle,
          buildMemoryEnvelope(cur.authorsData, cur.tasteData, cur.booksData, nextName),
          false
        ).then((ok) => {
          if (!ok) setLinkedFileNeedsReconnect(true)
        })
      }
      scheduleCloudPush()
    },
    [buildMemoryEnvelope, scheduleCloudPush]
  )

  const handleExportProfile = () => {
    const cur = latestRef.current
    const payload = buildMemoryEnvelope(cur.authorsData, cur.tasteData, cur.booksData)
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: "application/json",
    })
    const a = document.createElement("a")
    const nameSlug = payload.profile_name ? slugify(payload.profile_name) : ""
    a.href = URL.createObjectURL(blob)
    a.download = nameSlug
      ? `perihelion-${nameSlug}-profile-${localIsoDate()}.json`
      : `perihelion-profile-${localIsoDate()}.json`
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 0)
    try {
      localStorage.setItem(SAVE_NUDGE_DISMISSED_KEY, "1")
    } catch {
      // Ignore storage errors
    }
    setSaveNudgeDismissed(true)
    toaster("Downloaded local profile backup")
  }

  const applyMemoryEnvelope = React.useCallback(
    (env: MemoryFileEnvelope, opts?: { skipCloudPush?: boolean }) => {
      if (env.profile_name !== undefined) {
        profileNameRef.current = env.profile_name
        setProfileNameInput(env.profile_name)
        const pid = activeProfileIdRef.current
        const nextProfiles = profilesRef.current.map((p) =>
          p.id === pid ? { ...p, name: env.profile_name || p.name } : p
        )
        profilesRef.current = nextProfiles
        setProfiles(nextProfiles)
        try {
          localStorage.setItem(PROFILES_INDEX_KEY, JSON.stringify(nextProfiles))
        } catch {
          // Ignore storage errors
        }
      }
      if (env.preferred_language) {
        const nextLang = normalizeEditionLanguage(env.preferred_language)
        preferredLanguageRef.current = nextLang
        setPreferredLanguage(nextLang)
        try {
          localStorage.setItem(PREFERRED_LANGUAGE_KEY, nextLang)
        } catch {
          // Ignore storage errors
        }
      }
      if (env.follows) {
        followsRef.current = env.follows
        setFollows(env.follows)
        saveFollows(activeProfileIdRef.current, env.follows)
      }
      if (env.seen_honors) {
        const nextSeen = new Set(env.seen_honors)
        seenHonorsRef.current = nextSeen
        setSeenHonors(nextSeen)
        try {
          localStorage.setItem(HONOR_SEEN_KEY, JSON.stringify(env.seen_honors))
        } catch {
          // Ignore storage errors
        }
      }
      if (env.progression) {
        progressionRecordRef.current = env.progression
        saveProgressionRecord(activeProfileIdRef.current, env.progression)
      }
      progressionHydratedRef.current = false
      prevPointsRef.current = null
      setAuthorsData(env.state.authorsData)
      setTasteData(env.state.tasteData)
      setBooksData(env.state.booksData)
      persistLocal(env.state.authorsData, env.state.tasteData, env.state.booksData, undefined, opts)
      try {
        localStorage.setItem(INITIATED_KEY, "custom")
        localStorage.setItem(PROFILE_WIZARD_KEY, "done")
        localStorage.setItem(SAVE_NUDGE_DISMISSED_KEY, "1")
        if (env.catalog_fingerprint) {
          localStorage.setItem(catalogFpKey(activeProfileIdRef.current), env.catalog_fingerprint)
        }
      } catch {
        // Ignore storage errors
      }
      setSaveNudgeDismissed(true)
      setIsFirstLaunch(false)
      setCanCloseOnboarding(true)
      setOnboardingOpen(false)
    },
    [persistLocal]
  )
  React.useEffect(() => {
    applyEnvelopeRef.current = applyMemoryEnvelope
  }, [applyMemoryEnvelope])

  const handleImportProfile = (jsonText: string) => {
    try {
      const env = parseMemoryEnvelope(jsonText, "perihelion")
      if (env) {
        applyMemoryEnvelope(env)
        toaster("Loaded local memory file into active profile")
        return
      }
      const { snapshot, issues } = parseSnapshot(JSON.parse(jsonText))
      if (!snapshot) {
        throw new Error(issues[0] ?? "Invalid Perihelion profile JSON")
      }
      setAuthorsData(snapshot.authorsData)
      setTasteData(snapshot.tasteData)
      setBooksData(snapshot.booksData)
      persistLocal(snapshot.authorsData, snapshot.tasteData, snapshot.booksData)
      try {
        localStorage.setItem(INITIATED_KEY, "custom")
        localStorage.setItem(PROFILE_WIZARD_KEY, "done")
        localStorage.setItem(SAVE_NUDGE_DISMISSED_KEY, "1")
      } catch {
        // Ignore storage errors
      }
      setSaveNudgeDismissed(true)
      setIsFirstLaunch(false)
      setCanCloseOnboarding(true)
      setOnboardingOpen(false)
      toaster("Imported profile data into active session", {
        description: issues.length ? `Skipped ${issues.length} invalid entr${issues.length === 1 ? "y" : "ies"}` : undefined,
      })
    } catch (err) {
      toaster("Import failed", {
        description: err instanceof Error ? err.message : "Invalid file",
      })
    }
  }

  const handleImportArchiveFile = (file: File) => {
    void file.text().then((text) => handleImportProfile(text))
  }

  const handleLinkNewMemoryFile = () => {
    const cur = latestRef.current
    void linkNewMemoryFile("perihelion", buildMemoryEnvelope(cur.authorsData, cur.tasteData, cur.booksData)).then(
      (handle) => {
        if (!handle) return
        fileHandleRef.current = handle
        setLinkedFileName(handle.name)
        setLinkedFileNeedsReconnect(false)
        setSaveNudgeDismissed(true)
        try {
          localStorage.setItem(SAVE_NUDGE_DISMISSED_KEY, "1")
        } catch {
          // Ignore storage errors
        }
        toaster(`Linked auto-saving memory file: ${handle.name}`)
      }
    )
  }

  const handleOpenMemoryFile = () => {
    void openLinkedMemoryFile("perihelion").then((res) => {
      if (!res) return
      fileHandleRef.current = res.handle
      setLinkedFileName(res.handle.name)
      setLinkedFileNeedsReconnect(false)
      applyMemoryEnvelope(res.envelope)
      toaster(`Loaded & linked ${res.handle.name}`)
    })
  }

  const handleReconnectMemoryFile = () => {
    const handle = fileHandleRef.current
    if (!handle) return
    const cur = latestRef.current
    void writeEnvelopeToHandle(handle, buildMemoryEnvelope(cur.authorsData, cur.tasteData, cur.booksData), true).then(
      (ok) => {
        if (ok) {
          setLinkedFileNeedsReconnect(false)
          toaster(`Auto-save resumed on ${handle.name}`)
        }
      }
    )
  }

  const handleUnlinkMemoryFile = () => {
    fileHandleRef.current = null
    setLinkedFileName(null)
    setLinkedFileNeedsReconnect(false)
    void clearStoredFileHandle("perihelion")
    toaster("Unlinked local disk file (browser storage remains active)")
  }

  const handleMergeUpstreamCatalog = () => {
    const isDefault = activeProfileId === "default"
    const initiatedMode = typeof window !== "undefined" ? localStorage.getItem(INITIATED_KEY) : null
    const includeNewStarterBooks = isDefault && initiatedMode !== "custom"
    const merged = mergeCatalogUpdateSafely(latestRef.current, upstreamSnapshot, {
      includeNewStarterBooks,
    })
    setAuthorsData(merged.authorsData)
    setTasteData(includeNewStarterBooks ? merged.tasteData : latestRef.current.tasteData)
    setBooksData(merged.booksData)
    persistLocal(
      merged.authorsData,
      includeNewStarterBooks ? merged.tasteData : latestRef.current.tasteData,
      merged.booksData
    )
    try {
      localStorage.setItem(catalogFpKey(activeProfileId), upstreamCatalogFp)
    } catch {
      // Ignore storage errors
    }
    setPendingUpdate(null)
    toaster("Merged catalog updates while keeping all your ratings, authors & notes")
  }

  const handleDismissUpstreamUpdate = () => {
    try {
      localStorage.setItem(catalogFpKey(activeProfileId), upstreamCatalogFp)
    } catch {
      // Ignore storage errors
    }
    setPendingUpdate(null)
    toaster("Kept your library untouched")
  }

  // The one preference model (lib/model): slider prior + every recorded
  // event, replayed. Everything that scores, ranks or calibrates reads it.
  const modelInputs = React.useMemo<ModelInputs>(
    () => ({
      books: booksData.books,
      authors: authorsData.authors,
      taste: tasteData,
      awardBoostOf: AWARD_BOOST_OF,
      legacyPairs: LEGACY_PAIRS,
      today: todayIso ?? undefined,
      themes: themesData,
    }),
    [booksData.books, authorsData.authors, tasteData, todayIso, themesData]
  )
  const model = React.useMemo(() => buildModel(modelInputs), [modelInputs])

  const expansionSuggestions = React.useMemo(() => {
    const pool = [
      ...initialAuthors.authors.map((a) => ({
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
      model,
      authors: authorsData.authors,
      books: booksData.books,
      taste: tasteData,
      candidatePool: pool,
      dismissedIds: dismissedSuggestions,
      limit: 5,
    })
  }, [model, authorsData.authors, booksData.books, tasteData, initialAuthors.authors, dismissedSuggestions])

  // Every book scored (dismissed and muted included: calibration and the
  // wildcard need them); match_score = round(100·P(≥4★)).
  const everyScoredBook = React.useMemo<ModelScoredBook[]>(
    () => scoreBooks(booksData.books, authorsData.authors, tasteData, todayIso ?? "", model),
    [booksData.books, authorsData.authors, tasteData, todayIso, model]
  )
  const scoredById = React.useMemo(
    () => new Map(everyScoredBook.map((b) => [b.id, b])),
    [everyScoredBook]
  )
  const allScoredBooks = React.useMemo<ModelScoredBook[]>(
    () => everyScoredBook.filter((b) => b.tier !== "muted" && b.user_signal !== "dismissed"),
    [everyScoredBook]
  )
  // Tracked releases only (no backlist books, plan B7): alerts, launch day and
  // the countdown beacon.
  const releaseBooks = React.useMemo(() => allScoredBooks.filter((b) => !isBacklist(b)), [allScoredBooks])

  // The taste the model has learned, on the slider scale, for display (the
  // radar, the focus chips). tasteData.tag_weights stays the slider prior.
  const learnedTaste = React.useMemo<TasteData>(() => {
    const view = tagWeightView(model.post, tasteData)
    const tag_weights = { ...tasteData.tag_weights }
    for (const [k, v] of Object.entries(view)) {
      if (tag_weights[k]) tag_weights[k] = { ...tag_weights[k], weight: v.weight }
    }
    return { ...tasteData, tag_weights, discovery_focus: computeDiscoveryFocus(tasteData, model) }
  }, [model, tasteData])

  // Radar axes (plan F6/I10): the model's theme distribution, parents with
  // their strongest children, posterior mean ± sd on the slider scale.
  const themeAxes = React.useMemo(
    () => themeDistribution(model, model.themes ?? [], 8, { taste: tasteData }),
    [model, tasteData]
  )
  // Themes the weekly scan proposed that wait for the reader's call (F4), and
  // where one can be merged: active themes, then subgenres.
  const themeCandidates = React.useMemo(
    () => (model.themes ?? []).filter((t) => t.status === "candidate"),
    [model.themes]
  )
  const themeTargets = React.useMemo(() => {
    const out = (model.themes ?? [])
      .filter((t) => t.status !== "retired")
      .map((t) => ({ key: t.key, label: t.status === "candidate" ? `${t.label} (candidate)` : t.label }))
    const seen = new Set(out.map((o) => o.key))
    for (const [key, item] of Object.entries(tasteData.tag_weights ?? {}))
      if (!seen.has(key)) out.push({ key, label: item.label })
    return out
  }, [model.themes, tasteData.tag_weights])

  const authorOf = React.useMemo(
    () => makeAuthorResolver(booksData.books, authorsData.authors),
    [booksData.books, authorsData.authors]
  )
  const hintOrder = React.useMemo(() => compareByHints(discoveryHints), [discoveryHints])

  const honorAlerts = React.useMemo(
    () => collectHonorAlerts(releaseBooks),
    [releaseBooks]
  )
  const unreadHonors = React.useMemo(
    () => (seenHonors ? unseenHonorAlerts(honorAlerts, seenHonors) : []),
    [honorAlerts, seenHonors]
  )
  const unreadHonorGroups = React.useMemo(
    () => groupHonorAlertsByBook(unreadHonors),
    [unreadHonors]
  )
  const seenHonorKeys = React.useMemo(
    () => seenAlertKeys(honorAlerts, seenHonors ?? new Set()),
    [honorAlerts, seenHonors]
  )

  const markHonorsSeen = React.useCallback((keys: string[]) => {
    setSeenHonors((prev) => {
      const next = new Set(prev ?? [])
      for (const k of keys) next.add(k)
      seenHonorsRef.current = next
      try {
        localStorage.setItem(HONOR_SEEN_KEY, JSON.stringify([...next]))
      } catch {
        // Ignore storage errors
      }
      return next
    })
    scheduleCloudPush()
  }, [scheduleCloudPush])

  const followAlerts = React.useMemo(
    () => (follows ? collectFollowAlerts(allScoredBooks, follows, authorsData.authors) : []),
    [allScoredBooks, follows, authorsData.authors]
  )
  const unreadFollows = React.useMemo(() => {
    const seen = new Set(follows?.seen ?? [])
    return followAlerts.filter((a) => !seen.has(a.key))
  }, [followAlerts, follows])

  const updateFollows = (next: FollowState) => {
    followsRef.current = next
    setFollows(next)
    saveFollows(activeProfileId, next)
    scheduleCloudPush()
  }
  const handleToggleFollowAuthor = (book: { author: string; author_id?: string }) => {
    const id = authorOf(book as BookRecord)
    const base = follows ?? EMPTY_FOLLOWS
    const on = !base.authors[id]
    updateFollows(toggleAuthor(base, id, allScoredBooks, localIsoDate(), authorsData.authors))
    toaster(on ? `Following ${book.author}` : `Unfollowed ${book.author}`, {
      description: on ? "New announcements and date changes will ring the alert bell." : undefined,
    })
  }
  const handleToggleFollowSeries = (name: string) => {
    const base = follows ?? EMPTY_FOLLOWS
    const on = !base.series[seriesKey(name)]
    updateFollows(toggleSeries(base, name, allScoredBooks, localIsoDate(), authorsData.authors))
    toaster(on ? `Following the ${name} series` : `Unfollowed ${name}`)
  }

  // Announce unread follow alerts once per visit (never over onboarding).
  const announcedFollows = React.useRef(false)
  React.useEffect(() => {
    if (announcedFollows.current || follows === null || onboardingOpen) return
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
  }, [follows, unreadFollows, onboardingOpen, toaster])

  // Announce genuinely new unread honors once per visit, never over onboarding.
  const announcedHonors = React.useRef(false)
  React.useEffect(() => {
    if (announcedHonors.current || seenHonors === null || onboardingOpen) return
    announcedHonors.current = true
    if (unreadHonorGroups.length === 0) return
    const firstGroup = unreadHonorGroups[0]
    const leadHonor = firstGroup.alerts[0].honor
    const verb = isWin(leadHonor) ? "Won" : honorStageLabel(leadHonor)
    const awardNames = [...new Set(firstGroup.alerts.map((a) => awardInfo(a.honor.award).short))]
    toaster(
      unreadHonorGroups.length === 1
        ? `${verb}: ${awardNames.length === 1 ? awardInfo(leadHonor.award).label : awardNames.join(" & ")}`
        : `${unreadHonorGroups.length} books with new award alerts`,
      {
        description:
          unreadHonorGroups.length === 1
            ? `"${firstGroup.book.title}" by ${firstGroup.book.author}`
            : `Latest: "${firstGroup.book.title}", ${verb.toLowerCase()} ${awardNames.join(" & ")}`,
        action: {
          label: "View",
          onAction: () => {
            setAlertTab("awards")
            setAwardsOpen(true)
          },
        },
      }
    )
  }, [seenHonors, unreadHonorGroups, onboardingOpen, toaster])

  // Per-profile Orbital Telemetry Points (TP) & Rank progression.
  const progression = React.useMemo(
    () =>
      computePerihelionProgression({
        authors: authorsData.authors,
        books: booksData.books,
        taste: tasteData,
        follows,
      }),
    [authorsData.authors, booksData.books, tasteData, follows]
  )

  React.useEffect(() => {
    if (follows === null) return
    const pid = activeProfileIdRef.current
    if (!progressionHydratedRef.current) {
      const existing = progressionRecordRef.current ?? loadProgressionRecord(pid)
      const synced = syncProgressionRecord(existing, progression)
      progressionRecordRef.current = synced
      saveProgressionRecord(pid, synced)
      prevPointsRef.current = progression.points
      progressionHydratedRef.current = true
      return
    }
    if (onboardingOpen) return

    const prevPts = prevPointsRef.current ?? progression.points
    const curRec = progressionRecordRef.current ?? createBaselineProgressionRecord(progression)
    const ev = detectProgressionEvents(prevPts, progression, curRec)
    const nextRec = syncProgressionRecord(curRec, progression)
    progressionRecordRef.current = nextRec
    prevPointsRef.current = progression.points
    saveProgressionRecord(pid, nextRec)

    if (!ev) return
    const seq = ++celebrationSeqRef.current
    const payload = eventToCelebrationPayload(ev, seq)
    const triggerTimer = window.setTimeout(() => {
      if (ev.pointDelta > 0) {
        setFloatingTp({ delta: ev.pointDelta, seq })
      }
      if (payload) {
        setActiveCelebration(payload)
      }
    }, 0)
    const clearFloatTimer =
      ev.pointDelta > 0
        ? window.setTimeout(() => {
            setFloatingTp((cur) => (cur?.seq === seq ? null : cur))
          }, 2200)
        : null
    return () => {
      window.clearTimeout(triggerTimer)
      if (clearFloatTimer !== null) window.clearTimeout(clearFloatTimer)
    }
  }, [progression, follows, onboardingOpen])

  const handlePreviewRankAnimation = React.useCallback((rank: OrbitalRank) => {
    const seq = ++celebrationSeqRef.current
    setRankDrawerOpen(false)
    setActiveCelebration({
      id: seq,
      title: rank.title,
      subtitle: rank.motto,
      badgeLabel: `Rank ${rank.index + 1} Replay · ${rank.animationLabel}`,
      accentHex: rank.accentHex,
      animation: rank.animation === "none" ? "sonar-ping" : rank.animation,
      points: progression.points,
    })
  }, [progression.points])

  const visibleBooks = React.useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = allScoredBooks.filter((b) => {
      if (tierFilter === "upcoming") {
        if (b.reading_status === "read" || b.reading_status === "dnf" || b.is_cataloged) return false
        if (isBacklist(b)) return false // plan B7: calibration material, not a release
      } else if (tierFilter === "backlist") {
        if (!isBacklist(b)) return false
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

    // Model ties (common with 11 hand tags) fall back to the weekly
    // enrichment's candidate rank and taste-query similarity.
    return [...list].sort((a, b) =>
      sortBy === "score"
        ? (b.rating ?? 0) * 20 + b.match_score - ((a.rating ?? 0) * 20 + a.match_score) ||
          b.prediction.utility - a.prediction.utility ||
          hintOrder(a, b)
        : // Backlist books (plan B7) after the releases, so the chronological
          // feed still opens on what is coming.
          Number(isBacklist(a)) - Number(isBacklist(b)) ||
          (a.release_date || "9999").localeCompare(b.release_date || "9999") ||
          b.match_score - a.match_score ||
          hintOrder(a, b)
    )
  }, [allScoredBooks, tierFilter, query, sortBy, hintOrder])

  // The orbital stage is the release radar: untouched backlist books (plan B7)
  // stay in the manifest, search and calibration unless the Backlist filter
  // asks for them.
  const stageBooks = React.useMemo(
    () => (tierFilter === "backlist" ? visibleBooks : visibleBooks.filter(onReleaseRadar)),
    [visibleBooks, tierFilter]
  )

  const selectedBook = React.useMemo(() => {
    return (
      visibleBooks.find((b) => b.id === selectedBookId) ??
      stageBooks[0] ??
      visibleBooks[0] ??
      null
    )
  }, [visibleBooks, stageBooks, selectedBookId])

  // Calibration (lib/calibration.ts): each round deals the cards with the
  // most expected information about the model, greedily under fantasised
  // updates; a fresh round is not dealt once the best card is worth less
  // than STOP_BITS.
  // P(already read) for cards about books that could have been read (backlist
  // or released): those can come back as ratings (lib/calibration.ts, plan B7).
  const readChance = React.useMemo(
    () => readChanceOf(booksData.books, tasteData.feedback_history, todayIso),
    [booksData.books, tasteData.feedback_history, todayIso]
  )
  const triagePicks = React.useMemo(() => {
    void calRoundSeed
    if (calFrozenIds) {
      return calFrozenIds
        .map((id) => scoredById.get(id))
        .filter((b): b is ModelScoredBook => Boolean(b))
        .map((b) => ({
          item: b,
          probe: triageProbe(model, model.vectors.get(b.id) ?? model.featuresOf(b), readChance(b)),
        }))
    }
    const round = pickTriageRound(model, allScoredBooks, 3, { tiebreak: (b) => b.match_score, readChance })
    return shouldStop(round).stop ? [] : round
  }, [allScoredBooks, calRoundSeed, calFrozenIds, scoredById, model, readChance])
  const triageQueue = React.useMemo(() => triagePicks.map((p) => p.item), [triagePicks])

  const learnedWeights = React.useMemo(() => {
    const out: Record<string, number> = {}
    for (const [k, v] of Object.entries(learnedTaste.tag_weights)) out[k] = Number(v.weight)
    return out
  }, [learnedTaste])

  const freezeCalRound = () => {
    if (!calFrozenIds) setCalFrozenIds(triageQueue.map((b) => b.id))
    if (!calBaseline) setCalBaseline(learnedWeights)
  }

  // How far this round's answers moved each learned subgenre weight.
  const calDeltas = React.useMemo(() => {
    const out: Record<string, number> = {}
    if (!calBaseline) return out
    for (const [k, w] of Object.entries(learnedWeights)) {
      const d = Math.round((w - (calBaseline[k] ?? w)) * 100) / 100
      if (d !== 0) out[k] = d
    }
    return out
  }, [calBaseline, learnedWeights])

  const ratePromptBook = React.useMemo(
    () => (ratePromptId ? scoredById.get(ratePromptId) ?? null : null),
    [ratePromptId, scoredById]
  )

  const matchupPicks = React.useMemo(() => {
    void calRoundSeed
    if (calFrozenMatchups) {
      return calFrozenMatchups.map((m) => ({
        item: m,
        probe: matchupProbe(model, m),
      }))
    }
    const round = pickMatchups(
      model,
      everyScoredBook.filter((b) => b.tier !== "muted"),
      ARCHETYPES,
      answeredPairKeys(tasteData.feedback_history),
      3
    )
    return shouldStop(round).stop ? [] : round
  }, [calRoundSeed, calFrozenMatchups, model, everyScoredBook, tasteData.feedback_history])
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

  // ---- Feedback: every action is a recorded event (lib/signals.ts) --------
  // No handler touches tag_weights (only the sliders, which edit the prior);
  // the model replays book state + the log on the next render.

  const signalState = (): SignalState => ({ booksData, authorsData, tasteData })

  /** Commit a signal's new state; false when it was a no-op. */
  const applySignal = (r: SignalResult): boolean => {
    if (!r.entry) return false
    latestRef.current = {
      authorsData: r.state.authorsData,
      tasteData: r.state.tasteData,
      booksData: r.state.booksData,
    }
    setBooksData(r.state.booksData)
    setAuthorsData(r.state.authorsData)
    setTasteData(r.state.tasteData)
    persistLocal(r.state.authorsData, r.state.tasteData, r.state.booksData)
    return true
  }

  /** Accept / reject / rename / merge a proposed theme (a logged event, with Undo). */
  const handleThemeDecision = (args: ThemeDecisionArgs) => {
    const r = recordThemeDecision(signalState(), args, localIsoDate(), themesData)
    if (!applySignal(r)) {
      toaster("Nothing to change", { description: r.reason || undefined })
      return
    }
    const name = themeCandidates.find((t) => t.key === args.theme)?.label ?? args.theme
    const into = themeTargets.find((o) => o.key === args.into)?.label ?? args.into
    const title =
      args.decision === "accept"
        ? `Accepted theme "${name}"`
        : args.decision === "reject"
          ? `Rejected theme "${name}"`
          : args.decision === "rename"
            ? `Renamed "${name}" to "${args.label}"`
            : `Merged "${name}" into ${into}`
    toaster(title, {
      description:
        args.decision === "accept" ? "A finer axis under its subgenre; it learns from books you rate that carry it" : undefined,
      action: { label: "Undo", onAction: () => r.undo && restoreState(r.undo) },
    })
  }

  /** Put back the exact state before a signal (toast Undo). */
  const restoreState = (prev: SignalState) => {
    setBooksData(prev.booksData)
    setAuthorsData(prev.authorsData)
    setTasteData(prev.tasteData)
    persistLocal(prev.authorsData, prev.tasteData, prev.booksData)
  }

  /**
   * Automatically expand or promote the active author roster whenever a reader
   * elects a book to read (Want, Reading, Read, Boost, Log, or Rate >= 3.5★).
   * Respects explicit Muted authors and quietly pulls additional books in the
   * background for brand-new voices.
   */
  const maybeExpandAuthorForBook = React.useCallback(
    (
      book: BookRecord,
      reason: BookAuthorEngagementReason,
      opts?: { rating?: number; baseState?: SignalState }
    ): { action: "none" | "added" | "promoted"; authorName?: string; tier?: AuthorTier } => {
      const today = localIsoDate()
      const base = opts?.baseState ?? latestRef.current
      const res = expandAuthorFromBook(base, {
        book,
        reason,
        todayIso: today,
        catalogAuthors: initialAuthors.authors,
        rating: opts?.rating,
      })
      if (res.action === "none" || !res.author) {
        return { action: "none" }
      }
      const author = res.author
      latestRef.current = {
        authorsData: res.state.authorsData,
        tasteData: res.state.tasteData,
        booksData: res.state.booksData,
      }
      setAuthorsData(res.state.authorsData)
      setBooksData(res.state.booksData)
      setTasteData(res.state.tasteData)

      if (res.action === "added") {
        const nextFollows = followAuthor(
          followsRef.current,
          author.id,
          res.state.booksData.books,
          today,
          res.state.authorsData.authors
        )
        followsRef.current = nextFollows
        setFollows(nextFollows)
        saveFollows(activeProfileIdRef.current, nextFollows)
      }
      persistLocal(res.state.authorsData, res.state.tasteData, res.state.booksData)

      // Quietly fetch additional notable & upcoming titles for newly discovered authors
      if (res.action === "added") {
        const knownTags = Object.keys(res.state.tasteData.tag_weights ?? {})
        void fetchBooksForAuthor(author.name, {
          knownTagKeys: knownTags,
          authorId: author.id,
          aliases: author.aliases,
          tier: author.tier,
          fallbackTags: author.tags,
          maxBooks: 3,
          todayIso: today,
          language: preferredLanguageRef.current,
        }).then((fetched) => {
          const cur = latestRef.current
          const { books: merged, addedCount } = mergeFetchedBooks(cur.booksData.books, fetched)
          if (addedCount > 0) {
            const nextBooksData = { ...cur.booksData, updated_at: new Date().toISOString(), books: merged }
            const snap = snapshotFor(merged, followsRef.current, cur.authorsData.authors)
            const syncedFollows = { ...followsRef.current, ...snap }
            followsRef.current = syncedFollows
            setFollows(syncedFollows)
            saveFollows(activeProfileIdRef.current, syncedFollows)
            setBooksData(nextBooksData)
            persistLocal(cur.authorsData, cur.tasteData, nextBooksData)
          }
        })
      }

      return { action: res.action, authorName: author.name, tier: author.tier }
    },
    [initialAuthors.authors, persistLocal]
  )

  const handleBoost = (bookId: string) => {
    const target = booksData.books.find((b) => b.id === bookId)
    if (!target) return
    const turningOn = target.user_signal !== "liked"
    const res = recordBoost(signalState(), { bookId }, localIsoDate())
    if (!applySignal(res)) return
    let authorNote: string | undefined
    if (turningOn) {
      setBoostWave({ bookId, seq: Date.now() })
      const exp = maybeExpandAuthorForBook(target, "save", { baseState: res.state })
      if (exp.action === "added" && exp.authorName) {
        authorNote = `Added ${exp.authorName} to your roster & fetching their releases`
      }
    }
    toaster(turningOn ? `Boosted "${target.title}"` : `Removed boost`, {
      description: turningOn ? authorNote ?? "Counted as a like: similar books move up" : undefined,
    })
  }

  const handleDismiss = (bookId: string) => {
    const target = booksData.books.find((b) => b.id === bookId)
    if (!target) return
    const r = recordDismiss(signalState(), { bookId }, localIsoDate())
    if (!applySignal(r)) return
    toaster(`Dismissed "${target.title}"`, {
      action: {
        label: "Undo",
        // Restore the signal and the log, and persist it, so the undo
        // survives a reload.
        onAction: () => r.undo && restoreState(r.undo),
      },
    })
  }

  const handleCalTriage = (book: ScoredBook, choice: "pass" | "radar" | "must") => {
    freezeCalRound()
    const res = recordTriage(signalState(), { bookId: book.id, choice }, localIsoDate())
    applySignal(res)
    if (choice === "must") {
      const exp = maybeExpandAuthorForBook(book, "save", { baseState: res.state })
      if (exp.action === "added" && exp.authorName) {
        toaster(`Added ${exp.authorName} to Watchlist`, {
          description: `Auto-tracked from "${book.title}"`,
        })
      }
    }
    setCalIndex((i) => i + 1)
  }

  const handleCalAlreadyRead = (book: ScoredBook) => {
    freezeCalRound()
    const res = recordAlreadyRead(signalState(), { bookId: book.id }, localIsoDate())
    applySignal(res)
    const exp = maybeExpandAuthorForBook(book, "read", { baseState: res.state })
    setCalIndex((i) => i + 1)
    if (!book.rating) {
      setRatePromptId(book.id)
      if (exp.action === "added" && exp.authorName) {
        toaster(`Added ${exp.authorName} to Watchlist`)
      }
    } else {
      toaster(`Marked "${book.title}" as Read`, {
        description:
          exp.action === "added" && exp.authorName
            ? `Added ${exp.authorName} to your roster`
            : exp.action === "promoted" && exp.authorName
              ? `Promoted ${exp.authorName} to Core Authors`
              : undefined,
      })
    }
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
    if (!calFrozenMatchups) setCalFrozenMatchups(matchupQueue)
    if (!calBaseline) setCalBaseline(learnedWeights)
    // Logged as a `pair` record (both sides, with book ids or archetype
    // tags), so the model compares x_a − x_b (Thurstone–Mosteller).
    const pair = pairRecord(matchup, side)
    applySignal(recordMatchup(signalState(), { a: pair.a, b: pair.b, winner: side }, localIsoDate()))
    setCalIndex((i) => i + 1)
  }

  // Entering or leaving DNF is its own recorded signal.
  const handleDnfChange = (bookId: string, status: ReadingStatus) => {
    const target = booksData.books.find((b) => b.id === bookId)
    if (!target || target.reading_status === status) return
    const entering = status === "dnf"
    const r = recordDnf(signalState(), { bookId, status }, localIsoDate())
    if (!applySignal(r)) return
    if (!entering) {
      if (status === "read" && !target.rating) setRatePromptId(bookId)
      else toaster(`"${target.title}" is back on your list`)
      return
    }
    toaster(`Did not finish "${target.title}"`, {
      description: "Counted as a weak negative (weaker than a low rating, and weaker the further you got)",
      action: {
        label: "Undo",
        onAction: () => r.undo && restoreState(r.undo),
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
    const exp =
      status === "want" || status === "reading" || status === "read"
        ? maybeExpandAuthorForBook(target, status, {
            baseState: { authorsData, tasteData, booksData: nextBooks },
          })
        : { action: "none" as const }
    const authorDesc =
      exp.action === "added" && exp.authorName
        ? `Added ${exp.authorName} to ${exp.tier === "core" ? "Core" : "Watchlist"} & checking their releases`
        : exp.action === "promoted" && exp.authorName
          ? `Promoted ${exp.authorName} to Core Authors`
          : undefined
    // Finishing a book asks for a rating straight away.
    if (status === "read" && !target.rating) {
      if (authorDesc) toaster(authorDesc)
      setRatePromptId(bookId)
      return
    }
    const label =
      status === "read" ? "Read" : status === "reading" ? "Reading" : "Want to Read"
    toaster(`Marked "${target.title}" as ${label}`, {
      description: authorDesc,
    })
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
    const res = recordRating(signalState(), { bookId, rating }, localIsoDate())
    applySignal(res)
    const exp =
      rating >= 3.5
        ? maybeExpandAuthorForBook(target, "rate", { rating, baseState: res.state })
        : { action: "none" as const }
    const authorNote =
      exp.action === "added" && exp.authorName
        ? `Added ${exp.authorName} to ${exp.tier === "core" ? "Core" : "Watchlist"}`
        : exp.action === "promoted" && exp.authorName
          ? `Promoted ${exp.authorName} to Core Authors`
          : "Your taste model learned from it"
    toaster(`Rated "${target.title}" ${rating.toFixed(1)} ★`, {
      description: authorNote,
    })
  }

  const handleSaveBookNote = (bookId: string, note: string) => {
    const target = booksData.books.find((b) => b.id === bookId)
    if (!target) return
    const clean = note.trim()
    const nextBooks: BooksData = {
      ...booksData,
      updated_at: new Date().toISOString(),
      books: booksData.books.map((b) =>
        b.id === bookId ? { ...b, user_note: clean || undefined } : b
      ),
    }
    setBooksData(nextBooks)
    persistLocal(authorsData, tasteData, nextBooks)
    toaster(clean ? `Saved field review for "${target.title}"` : `Cleared note for "${target.title}"`, {
      description:
        clean.length >= 350
          ? "Essay review logged (+75 TP total)"
          : clean.length >= 140
            ? "Deep review logged (+50 TP total)"
            : clean.length >= 20
              ? "Field review logged (+30 TP)"
              : undefined,
    })
  }

  const handleLogBook = (input: LogBookInput) => {
    const r = recordLog(signalState(), input, localIsoDate())
    applySignal(r)
    const loggedBook = r.entry?.book_id
      ? r.state.booksData.books.find((b) => b.id === r.entry?.book_id)
      : undefined
    const exp = loggedBook
      ? maybeExpandAuthorForBook(loggedBook, "log", {
          rating: input.rating,
          baseState: r.state,
        })
      : { action: "none" as const }
    if (r.entry?.book_id) setSelectedBookId(r.entry.book_id)
    if (input.reading_status === "read") setTierFilter("read")
    else if (input.reading_status === "reading") setTierFilter("reading")
    else setTierFilter("all")
    toaster(`Cataloged "${input.title}" (${input.rating.toFixed(1)} ★)`, {
      description:
        exp.action === "added" && exp.authorName
          ? `Added ${exp.authorName} to ${exp.tier === "core" ? "Core" : "Watchlist"} & fetching live releases`
          : exp.action === "promoted" && exp.authorName
            ? `Promoted ${exp.authorName} to Core Authors`
            : undefined,
    })
  }

  const [fetchingReleases, setFetchingReleases] = React.useState(false)

  const handleChangePreferredLanguage = (nextLang: EditionLanguage) => {
    const normalized = normalizeEditionLanguage(nextLang)
    const changed = normalized !== preferredLanguageRef.current
    preferredLanguageRef.current = normalized
    setPreferredLanguage(normalized)
    try {
      localStorage.setItem(PREFERRED_LANGUAGE_KEY, normalized)
    } catch {
      // Ignore storage errors
    }
    const label = getEditionLanguageOption(normalized).shortLabel
    const cur = latestRef.current
    const cleanedBooks = pruneUntouchedLiveBooks(cur.booksData.books)
    const nextBooksData: BooksData = {
      ...cur.booksData,
      updated_at: new Date().toISOString(),
      books: cleanedBooks,
    }
    setBooksData(nextBooksData)
    persistLocal(cur.authorsData, cur.tasteData, nextBooksData)

    if (!changed) return
    const activeAuthors = cur.authorsData.authors.filter((a) => a.tier !== "muted")
    if (onboardingOpen || activeAuthors.length === 0) {
      toaster(`Edition language set to ${label}`)
      return
    }

    const today = localIsoDate()
    const knownTags = Object.keys(cur.tasteData.tag_weights ?? {})
    setFetchingReleases(true)
    setFetchingStatus(`Refreshing ${label} editions for ${activeAuthors.length} authors…`)
    toaster(`Edition language switched to ${label} — refreshing live releases…`)

    void fetchBooksForRoster(activeAuthors, knownTags, {
      maxPerAuthor: 3,
      todayIso: today,
      language: normalized,
      onProgress: (done, total, name) => {
        setFetchingStatus(`Loading ${label} editions · ${name} (${done}/${total})`)
      },
      onBatch: (batch) => {
        const latest = latestRef.current
        const { books: merged, addedCount } = mergeFetchedBooks(latest.booksData.books, batch)
        if (addedCount > 0) {
          const updated = { ...latest.booksData, updated_at: new Date().toISOString(), books: merged }
          const snap = snapshotFor(merged, followsRef.current, latest.authorsData.authors)
          const syncedFollows = { ...followsRef.current, ...snap }
          followsRef.current = syncedFollows
          setFollows(syncedFollows)
          saveFollows(activeProfileIdRef.current, syncedFollows)
          setBooksData(updated)
          persistLocal(latest.authorsData, latest.tasteData, updated)
        }
      },
    })
      .then(() => {
        const latest = latestRef.current
        toaster(`Updated radar for ${label} (${latest.booksData.books.length} books)`)
      })
      .finally(() => {
        setFetchingReleases(false)
        setFetchingStatus(null)
      })
  }

  const handleAddAuthor = (
    name: string,
    tier: AuthorTier,
    tags?: string[],
    meta?: AddAuthorMeta
  ) => {
    const clean = name.trim()
    if (!clean) return
    const today = localIsoDate()
    const curState = signalState()
    const knownPool = [...curState.authorsData.authors, ...initialAuthors.authors]
    const canonical = findCanonicalAuthor(clean, knownPool, meta?.aliases ?? [])
    const authorId = canonical?.id ?? canonicalAuthorId(clean, meta?.key)
    const authorName = canonical?.name ?? clean
    const existingEntry = curState.authorsData.authors.find(
      (a) => a.id === authorId || sameAuthor({ id: authorId, name: authorName }, a, curState.authorsData.authors)
    )

    let addedOrRestored = false
    if (existingEntry) {
      if (existingEntry.tier === "muted" || existingEntry.tier !== tier) {
        addedOrRestored = applySignal(recordMoveAuthor(curState, { authorId: existingEntry.id, tier }, today))
      }
    } else {
      const mergedTags = [...new Set([...(canonical?.tags ?? []), ...(tags ?? [])])]
      const notable = [...new Set([...(canonical?.notable_works ?? []), ...(meta?.notable_works ?? [])])]
      const aliases = [
        ...new Set([
          ...(canonical?.aliases ?? []),
          ...(meta?.aliases ?? []),
          ...(canonical && canonical.name.toLowerCase() !== clean.toLowerCase() ? [clean] : []),
        ]),
      ]
      addedOrRestored = applySignal(
        recordAddAuthor(
          curState,
          {
            id: authorId,
            name: authorName,
            tier,
            tags: mergedTags,
            notable_works: notable,
            similar_to: canonical?.similar_to,
            aliases,
          },
          today
        )
      )
    }

    const effectiveId = existingEntry?.id ?? authorId
    const afterState = latestRef.current
    const nextFollows = followAuthor(
      followsRef.current,
      effectiveId,
      afterState.booksData.books,
      today,
      afterState.authorsData.authors
    )
    followsRef.current = nextFollows
    setFollows(nextFollows)
    saveFollows(activeProfileIdRef.current, nextFollows)
    persistLocal(afterState.authorsData, afterState.tasteData, afterState.booksData)

    setLiveExpansionHits((prev) =>
      prev.filter((h) => !sameAuthor(h.name, { id: effectiveId, name: authorName }, afterState.authorsData.authors))
    )

    if (!addedOrRestored) {
      toaster(`${authorName} is already in your roster — checking for books…`)
    } else {
      toaster(`Added ${authorName} to ${tier}`, {
        description: "Fetching live releases from Open Library & Apple Books…",
      })
    }

    const knownTags = Object.keys(afterState.tasteData.tag_weights ?? {})
    const activeAuthor = afterState.authorsData.authors.find((a) => a.id === effectiveId)
    setFetchingReleases(true)
    void fetchBooksForAuthor(authorName, {
      knownTagKeys: knownTags,
      authorId: effectiveId,
      aliases: activeAuthor?.aliases ?? meta?.aliases,
      tier,
      fallbackTags: activeAuthor?.tags ?? tags,
      maxBooks: 4,
      todayIso: today,
      language: preferredLanguageRef.current,
    })
      .then((fetched) => {
        const cur = latestRef.current
        const { books: merged, addedCount } = mergeFetchedBooks(cur.booksData.books, fetched)
        if (addedCount > 0) {
          const nextBooksData = { ...cur.booksData, updated_at: new Date().toISOString(), books: merged }
          const snap = snapshotFor(merged, followsRef.current, cur.authorsData.authors)
          const syncedFollows = { ...followsRef.current, ...snap }
          followsRef.current = syncedFollows
          setFollows(syncedFollows)
          saveFollows(activeProfileIdRef.current, syncedFollows)
          setBooksData(nextBooksData)
          persistLocal(cur.authorsData, cur.tasteData, nextBooksData)
          toaster(`Fetched ${addedCount} ${addedCount === 1 ? "book" : "books"} for ${authorName}`)
        } else if (!addedOrRestored) {
          toaster(`${authorName} is already up to date`)
        }
      })
      .finally(() => setFetchingReleases(false))
  }

  const handleRemoveAuthor = (authorId: string) => {
    const target = authorsData.authors.find((a) => a.id === authorId)
    if (!target) return
    const nextFollows = unfollowAuthor(followsRef.current, authorId)
    followsRef.current = nextFollows
    setFollows(nextFollows)
    saveFollows(activeProfileIdRef.current, nextFollows)
    applySignal(recordRemoveAuthor(signalState(), { authorId }, localIsoDate()))
    toaster(`Removed ${target.name} from roster`)
  }

  const handleDismissSuggestion = (authorId: string) => {
    setDismissedSuggestions((prev) => {
      const next = new Set(prev)
      next.add(authorId)
      try {
        localStorage.setItem(DISMISSED_EXPANSION_KEY, JSON.stringify([...next]))
      } catch {
        // Ignore storage errors
      }
      return next
    })
  }

  const handleScoutLiveExpansion = () => {
    if (scoutingExpansion) return
    const cur = latestRef.current
    const targetTags = pickExpansionTargetTags({
      model,
      authors: cur.authorsData.authors,
      taste: cur.tasteData,
    })
    if (targetTags.length === 0) return
    setScoutingExpansion(true)
    void fetchExpansionAuthorsLive({
      targetTags,
      excludeAuthors: cur.authorsData.authors,
      knownTagKeys: Object.keys(cur.tasteData.tag_weights ?? {}),
      language: preferredLanguageRef.current,
      limit: 5,
    })
      .then((hits) => {
        setLiveExpansionHits(hits)
        if (hits.length === 0) toaster("No new Open Library voices found right now — try again shortly")
      })
      .finally(() => setScoutingExpansion(false))
  }

  const handleRefreshReleases = () => {
    if (fetchingReleases) return
    const active = latestRef.current.authorsData.authors.filter((a) => a.tier !== "muted")
    if (active.length === 0) return
    const today = localIsoDate()
    const knownTags = Object.keys(latestRef.current.tasteData.tag_weights ?? {})
    setFetchingReleases(true)
    toaster(`Scouring Open Library & Apple Books for ${active.length} authors…`)
    void fetchBooksForRoster(active, knownTags, {
      maxPerAuthor: 3,
      todayIso: today,
      language: preferredLanguageRef.current,
    })
      .then((fetched) => {
        const cur = latestRef.current
        const { books: merged, addedCount } = mergeFetchedBooks(cur.booksData.books, fetched)
        if (addedCount > 0) {
          const nextBooksData = { ...cur.booksData, updated_at: new Date().toISOString(), books: merged }
          setBooksData(nextBooksData)
          persistLocal(cur.authorsData, cur.tasteData, nextBooksData)
          toaster(`Discovered ${addedCount} new ${addedCount === 1 ? "book" : "books"} across your roster`)
        } else {
          toaster("All tracked authors are already up to date")
        }
      })
      .finally(() => setFetchingReleases(false))
  }

  const handleMoveAuthor = (authorId: string, tier: AuthorTier) => {
    const target = authorsData.authors.find((a) => a.id === authorId)
    if (!target) return
    if (tier === "muted") {
      const nextFollows = unfollowAuthor(followsRef.current, authorId)
      followsRef.current = nextFollows
      setFollows(nextFollows)
      saveFollows(activeProfileIdRef.current, nextFollows)
    }
    // The tier is a model feature; moving an author changes their books' x.
    applySignal(recordMoveAuthor(signalState(), { authorId, tier }, localIsoDate()))
    toaster(`Moved ${target.name} to ${tier}`)
  }

  const openWelcomeWizard = () => {
    setIsFirstLaunch(true)
    setCanCloseOnboarding(true)
    setOnboardingSessionKey((k) => k + 1)
    setOnboardingOpen(true)
  }

  const openAuthorOnboarding = () => {
    setIsFirstLaunch(false)
    setCanCloseOnboarding(true)
    setOnboardingSessionKey((k) => k + 1)
    setOnboardingOpen(true)
  }

  const handleOnboardingMatchup = (pair: { a: PairSide; b: PairSide; winner: "a" | "b" }) => {
    const cur = latestRef.current
    const r = recordMatchup(cur, pair, localIsoDate())
    if (!applySignal(r)) return
    const winnerTitle = pair.winner === "a" ? pair.a.title : pair.b.title
    toaster(`Taste updated — favored "${winnerTitle}"`)
  }

  const handleCompleteOnboarding = (picked: Author[], resetBooks: boolean) => {
    const cur = latestRef.current
    const nowIso = new Date().toISOString()
    const today = localIsoDate()
    const pickedIds = new Set(picked.map((a) => a.id))
    // Keep muted authors muted unless explicitly re-selected by the reader
    const preservedMuted = cur.authorsData.authors.filter(
      (a) => a.tier === "muted" && !pickedIds.has(a.id) && !picked.some((p) => sameAuthor(p, a, picked))
    )
    const nextAuthorsList = [...picked, ...preservedMuted]
    const nextAuthors: AuthorsData = {
      ...cur.authorsData,
      updated_at: nowIso,
      authors: nextAuthorsList,
    }

    const matchesPicked = (b: BookRecord) => {
      const aid = b.author_id || canonicalAuthorId(b.author)
      if (pickedIds.has(aid)) return true
      return picked.some((a) => sameAuthor(b.author, a, picked))
    }
    const isPersonalBook = (b: BookRecord) =>
      Boolean(
        b.is_cataloged ||
          (b.rating ?? 0) > 0 ||
          b.reading_status ||
          b.user_signal === "liked" ||
          (b.user_note && b.user_note.trim().length > 0)
      )

    let baseBooks: BookRecord[]
    if (resetBooks) {
      const keptPersonal = cur.booksData.books.filter(isPersonalBook)
      const matchedCurated = initialBooks.books.filter(matchesPicked)
      const existingPickedLive = cur.booksData.books.filter(
        (b) => !isPersonalBook(b) && matchesPicked(b)
      )
      const merged1 = mergeFetchedBooks(keptPersonal, matchedCurated).books
      baseBooks = mergeFetchedBooks(merged1, existingPickedLive).books
    } else {
      const matchedCurated = initialBooks.books.filter(matchesPicked)
      baseBooks = mergeFetchedBooks(cur.booksData.books, matchedCurated).books
    }

    const { books: dedupedBase } = dedupeLiveBooks(baseBooks, preferredLanguageRef.current)
    const nextBooks: BooksData = {
      ...cur.booksData,
      updated_at: nowIso,
      books: dedupedBase,
    }

    // Gently propagate chosen roster subgenres into the Bayesian prior
    const nextTaste = seedTasteFromRoster(cur.tasteData, picked)

    // Sync follows BEFORE persisting so the linked disk memory file captures everything atomically
    const baseFollows: FollowState = {
      ...followsRef.current,
      authors: Object.fromEntries(
        Object.entries(followsRef.current.authors).filter(([id]) => pickedIds.has(id))
      ),
    }
    const nextFollows = followAuthors(
      baseFollows,
      picked.filter((a) => a.tier !== "muted").map((a) => a.id),
      nextBooks.books,
      today,
      nextAuthorsList
    )
    followsRef.current = nextFollows
    setFollows(nextFollows)
    saveFollows(activeProfileIdRef.current, nextFollows)

    if (isFirstLaunch && picked.length > 0) {
      const zeroSummary = computePerihelionProgression({
        authors: [],
        books: [],
        taste: { ...initialTaste, feedback_history: [] },
        follows: EMPTY_FOLLOWS,
      })
      progressionRecordRef.current = createBaselineProgressionRecord(zeroSummary)
      prevPointsRef.current = 0
      progressionHydratedRef.current = true
    }

    setAuthorsData(nextAuthors)
    setTasteData(nextTaste)
    setBooksData(nextBooks)
    if (selectedBookId && !nextBooks.books.some((b) => b.id === selectedBookId)) {
      setSelectedBookId(nextBooks.books[0]?.id ?? null)
    }
    persistLocal(nextAuthors, nextTaste, nextBooks)

    setCalIndex(0)
    setCalBaseline(null)
    setCalFrozenIds(null)
    setCalFrozenMatchups(null)
    try {
      localStorage.setItem(INITIATED_KEY, "custom")
      localStorage.setItem(PROFILE_WIZARD_KEY, "done")
    } catch {
      // Ignore storage errors
    }
    setIsFirstLaunch(false)
    setCanCloseOnboarding(true)
    toaster(`Saved ${picked.length} ${picked.length === 1 ? "author" : "authors"} — fetching live catalog…`)

    const knownTags = Object.keys(nextTaste.tag_weights ?? {})
    let totalStreamed = 0
    setFetchingReleases(true)
    setFetchingStatus(`Fetching books for ${picked.length} authors…`)
    void fetchBooksForRoster(picked, knownTags, {
      maxPerAuthor: 3,
      todayIso: today,
      language: preferredLanguageRef.current,
      onProgress: (done, total, name) => {
        setFetchingStatus(`Scouring Open Library & Apple Books · ${name} (${done}/${total})`)
      },
      onBatch: (batch) => {
        const latest = latestRef.current
        const { books: merged, addedCount } = mergeFetchedBooks(latest.booksData.books, batch)
        if (addedCount > 0) {
          totalStreamed += addedCount
          const updatedBooksData = {
            ...latest.booksData,
            updated_at: new Date().toISOString(),
            books: merged,
          }
          const snap = snapshotFor(merged, followsRef.current, latest.authorsData.authors)
          const syncedFollows = { ...followsRef.current, ...snap }
          followsRef.current = syncedFollows
          setFollows(syncedFollows)
          saveFollows(activeProfileIdRef.current, syncedFollows)
          setBooksData(updatedBooksData)
          persistLocal(latest.authorsData, latest.tasteData, updatedBooksData)
        }
      },
    })
      .then(() => {
        const latest = latestRef.current
        if (totalStreamed > 0) {
          toaster(`Loaded ${totalStreamed} live ${totalStreamed === 1 ? "release" : "releases"} for your roster`)
        } else {
          toaster(`Roster ready (${latest.booksData.books.length} books on radar)`)
        }
      })
      .finally(() => {
        setFetchingReleases(false)
        setFetchingStatus(null)
      })
  }

  const handleLoadShowcase = () => {
    progressionHydratedRef.current = false
    prevPointsRef.current = null
    const latestTaste = latestRef.current.tasteData
    const keepQuizTaste =
      latestTaste.feedback_history.some((e) => e.action === "matchup") ||
      latestTaste.feedback_history.length > initialTaste.feedback_history.length
    const nextTaste = keepQuizTaste ? latestTaste : initialTaste
    setAuthorsData(initialAuthors)
    setBooksData(initialBooks)
    setTasteData(nextTaste)
    persistLocal(initialAuthors, nextTaste, initialBooks)
    setCalIndex(0)
    setCalBaseline(null)
    setCalFrozenIds(null)
    setCalFrozenMatchups(null)
    try {
      localStorage.setItem(INITIATED_KEY, "showcase")
      localStorage.setItem(PROFILE_WIZARD_KEY, "done")
    } catch {
      // Ignore storage errors
    }
    setIsFirstLaunch(false)
    setCanCloseOnboarding(true)
    toaster(`Loaded curated ${initialBooks.books.length}-book Perihelion radar`)
  }

  const handleCommitGitHub = async () => {
    if (!ghToken) {
      setSyncOpen(true)
      toaster("Add your GitHub PAT in Sync & Feeds first")
      return
    }
    // The scan reads discovery_focus and the saved posterior (taste.model),
    // so both are written from the model as it stands now.
    const local = {
      authorsData,
      booksData,
      tasteData: { ...tasteData, discovery_focus: computeDiscoveryFocus(tasteData, model) },
    }
    try {
      toaster("Committing calibration to GitHub…")
      // Optimistic concurrency per file: GET → merge → PUT with sha, retry
      // on conflict (lib/sync.ts), so a scan commit in between is kept (B3).
      const { merged } = await syncToGitHub({
        fetch: (input, init) => fetch(input, init),
        repo: ghRepo,
        branch: ghBranch,
        token: ghToken,
        local,
        model: savePosterior(model.post),
        now: new Date().toISOString(),
      })
      // Rebase anything done during the sync onto what GitHub now holds
      // (lib/merge.ts rebaseAfterSync), instead of overwriting it (A6).
      const next = rebaseAfterSync(latestRef.current, merged)
      const synced = sameContent(next, merged)
      setAuthorsData(next.authorsData)
      setTasteData(next.tasteData)
      setBooksData(next.booksData)
      // Keep what GitHub now holds locally (the static build may lag behind
      // the repo); synced only if nothing changed during the sync.
      try {
        localStorage.setItem(
          profileStorageKey(activeProfileId),
          JSON.stringify({ saved_at: new Date().toISOString(), synced, ...next })
        )
      } catch {
        // Ignore quota errors
      }
      setDirty(!synced)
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
    () => buildDynamicThemes(learnedTaste, allScoredBooks, authorsData.authors),
    [learnedTaste, allScoredBooks, authorsData.authors]
  )
  const coreThemes = React.useMemo(
    () => dynamicThemes.filter((t) => t.horizonKind === "core"),
    [dynamicThemes]
  )
  const frontierThemes = React.useMemo(
    () => dynamicThemes.filter((t) => t.horizonKind !== "core"),
    [dynamicThemes]
  )
  const frontierStageCount = React.useMemo(
    () => {
      const cut = horizonCutoff(stageBooks)
      return stageBooks.filter((b) => b.match_score < cut && b.user_signal !== "liked").length
    },
    [stageBooks]
  )
  const horizonNudges = React.useMemo(
    () =>
      todayIso
        ? pickHorizonNudges(allScoredBooks, authorsData.authors, learnedTaste, 6, horizonCutoff(allScoredBooks), {
            model,
            week: isoWeek(todayIso),
            themes: model.themes,
            hints: discoveryHints,
          })
        : [],
    [allScoredBooks, authorsData.authors, learnedTaste, model, todayIso, discoveryHints]
  )

  const handleScoutThemeLive = React.useCallback(
    async (themeKey: string, label: string) => {
      if (scoutingThemeKey) return
      setScoutingThemeKey(themeKey)
      try {
        const curSnap = latestRef.current
        const curBooks = curSnap.booksData.books
        const excludeIds = new Set(curBooks.map((b) => b.id))
        const excludeNormTitles = new Set(curBooks.map((b) => normalize(stripSeriesSuffix(b.title))))
        const queryStr = themeSearchQuery(themeKey, label)
        const raw = await searchBooksLiveByQuery(queryStr, {
          knownTagKeys: Object.keys(curSnap.tasteData.tag_weights ?? {}),
          fallbackTags: [themeKey],
          excludeIds,
          excludeNormTitles,
          limit: 12,
          todayIso: todayIso ?? localIsoDate(),
          language: preferredLanguageRef.current,
        })
        // J11: drop query-only matches and confident dislikes, keep the 5 with the most upside.
        const found = screenScouted(model, raw, { fallbackTags: [themeKey], limit: 5 })
        if (found.length === 0) {
          toaster(`No fresh titles found right now for ${label}`, {
            description: "Try scouting again shortly or adding a custom theme query.",
          })
          return
        }
        const latestSnap = latestRef.current
        const { books: merged, addedCount } = mergeFetchedBooks(latestSnap.booksData.books, found)
        if (addedCount > 0) {
          const nextBooksData: BooksData = {
            ...latestSnap.booksData,
            updated_at: new Date().toISOString(),
            books: merged,
          }
          latestRef.current = { ...latestSnap, booksData: nextBooksData }
          setBooksData(nextBooksData)
          persistLocal(latestSnap.authorsData, latestSnap.tasteData, nextBooksData)
          setActiveThemeKey(themeKey)
          toaster(`Scouted ${addedCount} fresh ${addedCount === 1 ? "book" : "books"} for ${label}`, {
            description: "Added to <75% Deep Radar — elect any title to automatically add its author.",
          })
        } else {
          toaster(`All top matches for ${label} are already on your radar`)
        }
      } finally {
        setScoutingThemeKey(null)
      }
    },
    [scoutingThemeKey, persistLocal, todayIso, toaster, model]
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
  const nextApproach = releaseBooks
    .filter((b) => b.days_until_release !== null && b.days_until_release >= 0)
    .sort((a, b) => (a.days_until_release ?? 0) - (b.days_until_release ?? 0))[0]
  const activeAuthorCount = authorsData.authors.filter((a) => a.tier !== "muted").length
  const activeProfile = profiles.find((p) => p.id === activeProfileId) ?? DEFAULT_PROFILE

  // Share of prior uncertainty about subgenre weights removed (det Σ ratio).
  const tasteCertainty = certainty(model)
  const certaintyPct = Math.round(tasteCertainty * 100)

  return (
    <div className="relative h-dvh w-screen overflow-hidden bg-[#04060b] text-foreground">
      {/* MAIN SPATIAL STAGE: LINEAR ORBITAL TRAJECTORY (DEFAULT) OR DYNAMIC THEME GALAXY */}
      <main className="fixed inset-0 pt-[104px] pb-[64px]">
        {lens === "trajectory" ? (
          <OrbitalTrajectory
            books={stageBooks}
            authors={authorsData.authors}
            themes={dynamicThemes}
            selectedBookId={selectedBook?.id ?? null}
            dossierOpen={dossierOpen}
            activeThemeKey={activeThemeKey}
            frontierOnly={frontierOnly}
            scoutingThemeKey={scoutingThemeKey}
            todayIso={todayIso}
            fallbackIso={booksData.updated_at || "2026-12-09"}
            boostWave={boostWave}
            onSelectBook={(id) => {
              setSelectedBookId(id)
              setDossierOpen(true)
              setCalOpen(false)
            }}
            onDismissDossier={() => setDossierOpen(false)}
            onScoutTheme={(k, lbl) => void handleScoutThemeLive(k, lbl)}
            onClearFilter={() => {
              setActiveThemeKey(null)
              setFrontierOnly(false)
            }}
          />
        ) : (
          <OrbitalBridge
            books={stageBooks}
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
                <span>{releaseBooks.length} SIGNALS</span>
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

          <div className="relative">
            <button
              type="button"
              onClick={() => setRankDrawerOpen(true)}
              title={`${progression.rank.title} · ${progression.points.toLocaleString()} Telemetry Points${progression.nextRank ? ` (${progression.pointsToNextRank.toLocaleString()} TP to ${progression.nextRank.title})` : ""}`}
              aria-label={`Rank ${progression.rank.index + 1}: ${progression.rank.title}, ${progression.points} Telemetry Points`}
              className={`relative flex h-8 cursor-pointer items-center gap-1.5 overflow-hidden rounded-md border px-2 text-xs transition-all hover:brightness-125 ${
                progression.rank.index >= 9 ? "peri-rank-sovereign" : ""
              }`}
              style={{
                borderColor: `${progression.rank.accentHex}55`,
                background: `linear-gradient(180deg, ${progression.rank.accentHex}18, rgba(8,13,26,0.92))`,
              }}
            >
              <span
                className="size-2 shrink-0 rounded-full"
                style={{
                  backgroundColor: progression.rank.accentHex,
                  boxShadow: `0 0 8px ${progression.rank.accentHex}`,
                }}
              />
              <span className="hidden font-display text-[11px] font-semibold tracking-wide text-white xl:inline">
                {progression.rank.shortTitle}
              </span>
              <span
                className="font-mono text-[10.5px] font-semibold tabular-nums"
                style={{ color: progression.rank.accentHex }}
              >
                {progression.points.toLocaleString()} TP
              </span>
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 bottom-0 h-[2px] bg-white/10"
              >
                <span
                  className="block h-full transition-all duration-500"
                  style={{
                    width: `${progression.progressPct}%`,
                    backgroundColor: progression.rank.accentHex,
                  }}
                />
              </span>
            </button>
            {floatingTp && (
              <span
                key={floatingTp.seq}
                aria-live="polite"
                className="peri-tp-float absolute -bottom-6 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full border border-cyan-400/50 bg-[#060c18]/95 px-2 py-0.5 font-mono text-[10px] font-bold text-cyan-200 shadow-lg"
              >
                +{floatingTp.delta} TP
              </span>
            )}
          </div>

          <Button
            data-variant="ghost"
            className="alert-bell h-8 gap-1.5 px-2 text-xs text-slate-300 hover:text-amber-200"
            data-unread={unreadHonorGroups.length + unreadFollows.length > 0 || undefined}
            onClick={() => {
              setAlertTab(
                unreadHonorGroups.length === 0 && unreadFollows.length > 0 ? "following" : "awards"
              )
              setAwardsOpen(true)
            }}
          >
            <BellIcon className="size-3.5" />
            <span className="max-md:sr-only">Alerts</span>
            {unreadHonorGroups.length + unreadFollows.length > 0 && (
              <span className="alert-bell-count">
                {unreadHonorGroups.length + unreadFollows.length}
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

          <SaveProfilePopover
            profileName={profileNameInput}
            onChangeProfileName={handleChangeProfileName}
            cloudSyncKey={cloudSyncKey}
            cloudSyncStatus={cloudSyncStatus}
            cloudSyncVersion={cloudSyncVersion}
            cloudSyncLastAt={cloudSyncLastAt}
            cloudSyncError={cloudSyncError}
            onSyncCloudNow={() => {
              void flushCloudSyncNow(false)
            }}
            onLinkCloudKey={handleLinkCloudKey}
            linkedFileName={linkedFileName}
            linkedFileNeedsReconnect={linkedFileNeedsReconnect}
            supportsDiskMemory={diskSupported}
            onLinkNewMemoryFile={handleLinkNewMemoryFile}
            onOpenMemoryFile={handleOpenMemoryFile}
            onReconnectMemoryFile={handleReconnectMemoryFile}
            onUnlinkMemoryFile={handleUnlinkMemoryFile}
            onExportArchive={handleExportProfile}
            onImportArchive={handleImportArchiveFile}
            onOpenWelcomeWizard={openWelcomeWizard}
            onOpenProfileDrawer={() => setProfileOpen(true)}
          />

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
            data-active={activeThemeKey === null && !frontierOnly ? true : undefined}
            onClick={() => {
              setActiveThemeKey(null)
              setFrontierOnly(false)
            }}
            className="theme-pill pl-2.5"
          >
            <span>All Themes</span>
            <span className="font-mono text-[9.5px] opacity-70">{visibleBooks.length}</span>
          </button>

          <button
            type="button"
            data-active={frontierOnly || undefined}
            style={{ "--pill-hex": "#e879f9" } as React.CSSProperties}
            onClick={() => setFrontierOnly((v) => !v)}
            title="Spotlight <75% Deep Radar stretch books, adjacent genres, and untracked authors"
            className="theme-pill border-fuchsia-500/35 pl-2.5 text-fuchsia-200 hover:border-fuchsia-400/70"
          >
            <span className="size-1.5 shrink-0 rounded-full bg-fuchsia-400 shadow-[0_0_8px_#e879f9]" />
            <span>&lt;75% Horizon</span>
            <span className="font-mono text-[9.5px] opacity-80">{frontierStageCount}</span>
          </button>

          {coreThemes.map((t) => {
            const active = activeThemeKey === t.key
            const ThemeIcon = t.style.icon
            return (
              <button
                key={t.key}
                type="button"
                data-active={active || undefined}
                style={{ "--pill-hex": t.hex } as React.CSSProperties}
                onClick={() => setActiveThemeKey(active ? null : t.key)}
                title={`${t.label} · taste weight ${t.weight.toFixed(2)}× · ${t.count} releases (${t.frontierCount} <75%)`}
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

          {frontierThemes.length > 0 && (
            <>
              <span
                aria-hidden="true"
                className="mx-1 shrink-0 rounded border border-fuchsia-500/30 bg-fuchsia-500/10 px-1.5 py-0.5 font-mono text-[8.5px] font-semibold tracking-[0.14em] text-fuchsia-300 uppercase"
              >
                Frontier
              </span>
              {frontierThemes.map((t) => {
                const active = activeThemeKey === t.key
                const ThemeIcon = t.style.icon
                return (
                  <button
                    key={t.key}
                    type="button"
                    data-active={active || undefined}
                    style={{ "--pill-hex": t.hex } as React.CSSProperties}
                    onClick={() => setActiveThemeKey(active ? null : t.key)}
                    title={`${t.label} · Adjacent frontier genre · ${t.count} releases (${t.newAuthorCount} new voices)`}
                    className="theme-pill border-dashed border-fuchsia-400/30"
                  >
                    <span className="neuro-socket inline-flex size-5 shrink-0 items-center justify-center overflow-hidden rounded-full">
                      <ThemeIcon className="size-3" style={{ color: t.hex }} />
                    </span>
                    <span>{t.label}</span>
                    <span className="font-mono text-[9.5px] opacity-70">{t.count}</span>
                  </button>
                )
              })}
            </>
          )}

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

      {/* VISIBLE DISMISSIBLE SAVE-PROFILE NUDGE BAR (ONLY IF NEITHER CLOUD SYNC NOR LOCAL FILE IS ACTIVE) */}
      {handleChecked && !onboardingOpen && !linkedFileName && !cloudSyncKey && !saveNudgeDismissed && (
        <div
          role="region"
          aria-label="Profile backup reminder"
          className="pointer-events-none fixed inset-x-0 top-[108px] z-25 flex justify-center px-4"
        >
          <div className="pointer-events-auto flex w-full max-w-5xl flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-400/45 bg-gradient-to-r from-[#1a130b]/95 via-[#0b1120]/95 to-[#091322]/95 px-4 py-2 shadow-2xl backdrop-blur-md">
            <div className="flex min-w-0 items-center gap-2.5 text-xs text-amber-100/90">
              <span className="size-2 shrink-0 animate-pulse rounded-full bg-amber-400 shadow-[0_0_8px_#fbbf24]" />
              <span>
                <strong className="font-semibold text-white">Save your profile locally:</strong>{" "}
                Link an auto-saving file or download a backup so your authors, ratings, and Taste Quiz stay yours across
                visits &amp; updates.
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={openWelcomeWizard}
                className="cursor-pointer rounded-md border border-amber-400/75 bg-amber-500/20 px-3 py-1 font-mono text-[10px] font-semibold tracking-wider text-amber-100 uppercase transition-colors hover:border-amber-300 hover:bg-amber-500/30"
              >
                Create Profile &amp; Quiz
              </button>
              <button
                type="button"
                onClick={diskSupported ? handleLinkNewMemoryFile : handleExportProfile}
                className="cursor-pointer rounded-md border border-cyan-400/45 bg-cyan-950/50 px-2.5 py-1 font-mono text-[10px] tracking-wider text-cyan-100 uppercase transition-colors hover:border-cyan-300 hover:text-white"
              >
                {diskSupported ? "Link Save File" : "Download Backup"}
              </button>
              <button
                type="button"
                onClick={() => {
                  setSaveNudgeDismissed(true)
                  try {
                    localStorage.setItem(SAVE_NUDGE_DISMISSED_KEY, "1")
                  } catch {
                    // Ignore storage errors
                  }
                }}
                aria-label="Dismiss save reminder"
                className="cursor-pointer rounded px-1.5 py-0.5 font-mono text-xs text-slate-400 hover:text-white"
              >
                ×
              </button>
            </div>
          </div>
        </div>
      )}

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
              onSaveNote={handleSaveBookNote}
              onSetPages={handleSetPages}
              finish={
                todayIso
                  ? estimateFinish(selectedBook, booksData.books, todayIso)
                  : null
              }
              follow={(() => {
                const s = seriesOf(selectedBook, booksData.books)
                return {
                  author: Boolean(follows?.authors[authorOf(selectedBook)]),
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
                books={everyScoredBook}
                model={model}
                taste={tasteData}
                authors={authorsData.authors}
                todayIso={todayIso}
                onOpen={handleOpenDossier}
                onWatchAuthor={(authorName, tags) => handleAddAuthor(authorName, "watchlist", tags)}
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
              certainty={tasteCertainty}
              taste={learnedTaste}
              onSwitchMode={() => {
                setCalMode((m) => (m === "triage" ? "matchup" : "triage"))
                setCalIndex(0)
                setCalBaseline(null)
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
                setCalBaseline(null)
                setCalFrozenIds(null)
                setCalFrozenMatchups(null)
              }}
              onSyncGitHub={handleCommitGitHub}
            />

            <div className="grid grid-cols-1 items-center gap-4 rounded-lg border border-slate-800/90 bg-[#070b14]/90 p-4 sm:grid-cols-[200px_1fr]">
              <TasteDrift taste={learnedTaste} inputs={modelInputs} todayIso={todayIso} axes={themeAxes} />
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
                  {(learnedTaste.discovery_focus ?? []).map((tag) => {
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
            <SegmentedControlItem value="backlist">Backlist</SegmentedControlItem>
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
                <SegmentedControlItem value="backlist">Backlist</SegmentedControlItem>
              </SegmentedControl>

              <Button
                data-variant="ghost"
                className="h-7 px-2 font-mono text-[11px] text-slate-400"
                onClick={() => setSortBy((s) => (s === "date" ? "score" : "date"))}
              >
                <span key={sortBy} className="gyro-flip inline-block">
                  {sortBy === "date" ? "Date ↑" : "Predicted ↓"}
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
                            {releaseLabel(book)}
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
                            {book.rating ? `${book.rating.toFixed(1)}★` : formatPrediction(book.prediction)}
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
        books={releaseBooks}
        todayIso={todayIso}
        onOpenBook={handleOpenDossier}
        onWantToRead={(book) => handleSetReadingStatus(book.id, "want")}
      />

      {/* Command Palette (⌘K) */}
      <RatePrompt
        book={ratePromptBook}
        taste={tasteData}
        model={model}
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
        onOpenWelcomeWizard={openWelcomeWizard}
        onOpenAuthorOnboarding={openAuthorOnboarding}
      />

      <AwardWatchDrawer
        open={awardsOpen}
        onOpenChange={setAwardsOpen}
        alerts={honorAlerts}
        seen={seenHonorKeys}
        todayIso={todayIso}
        onOpenBook={(bookId, keys) => {
          markHonorsSeen(keys)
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

      {/* Opt-In Catalog Update Banner (preserves user memory unless accepted) */}
      {pendingUpdate && (
        <div
          role="region"
          aria-label="Catalog update available"
          className="fixed right-4 bottom-20 z-50 flex max-w-sm flex-col gap-2 rounded-xl border border-amber-500/45 bg-neutral-950/95 p-3.5 text-neutral-100 shadow-2xl backdrop-blur-md"
        >
          <div className="font-mono text-[10px] uppercase tracking-wider text-amber-400">
            Catalog Update Available
          </div>
          <p className="text-xs text-neutral-300">
            {pendingUpdate.newBooksForUser + pendingUpdate.newStarterBooks > 0
              ? `${pendingUpdate.newBooksForUser + pendingUpdate.newStarterBooks} new releases`
              : "Updated release dates & honors"}{" "}
            available. Merge updates while keeping all your ratings, authors &amp; notes?
          </p>
          <div className="flex gap-2">
            <Button data-variant="solid" className="h-7 px-3 text-xs" onClick={handleMergeUpstreamCatalog}>
              Merge &amp; Keep Memory
            </Button>
            <Button data-variant="ghost" className="h-7 px-2.5 text-xs text-neutral-400" onClick={handleDismissUpstreamUpdate}>
              Keep As-Is
            </Button>
          </div>
        </div>
      )}

      {/* First-Boot 3-Step Guided Setup (Profile & Save -> Taste Quiz -> Authors) */}
      <AuthorOnboarding
        key={onboardingSessionKey}
        open={onboardingOpen}
        isFirstLaunch={isFirstLaunch}
        canClose={canCloseOnboarding}
        knownTagKeys={Object.keys(tasteData.tag_weights ?? {})}
        taste={tasteData}
        curatedBookCount={initialBooks.books.length}
        existingAuthors={authorsData.authors}
        catalogAuthors={initialAuthors.authors}
        profileName={profileNameInput}
        profilePatchId={activeProfile.patchId}
        preferredLanguage={preferredLanguage}
        cloudSyncKey={cloudSyncKey}
        onLinkCloudKey={handleLinkCloudKey}
        linkedFileName={linkedFileName}
        supportsDiskMemory={diskSupported}
        onChangeProfileName={handleChangeProfileName}
        onChangeProfilePatch={(patchId) => handleUpdateProfilePatch(activeProfile.id, patchId)}
        onChangePreferredLanguage={handleChangePreferredLanguage}
        onLinkNewMemoryFile={handleLinkNewMemoryFile}
        onOpenMemoryFile={handleOpenMemoryFile}
        onImportArchive={handleImportArchiveFile}
        onExportArchive={handleExportProfile}
        onRecordMatchup={handleOnboardingMatchup}
        onOpenChange={(nextOpen) => {
          setOnboardingOpen(nextOpen)
          if (!nextOpen) {
            try {
              localStorage.setItem(PROFILE_WIZARD_KEY, "done")
            } catch {
              // Ignore storage errors
            }
          }
        }}
        onComplete={handleCompleteOnboarding}
        onLoadShowcase={handleLoadShowcase}
      />

      {/* Live Catalog Fetch Progress HUD Whisper */}
      {fetchingStatus && (
        <div
          role="status"
          aria-live="polite"
          className="fixed right-4 bottom-20 z-60 flex items-center gap-2.5 rounded-lg border border-cyan-400/45 bg-[#070d1b]/95 px-4 py-2 font-mono text-[11px] text-cyan-200 shadow-2xl backdrop-blur-md"
        >
          <span className="size-2 animate-pulse rounded-full bg-amber-400 shadow-[0_0_8px_#fbbf24]" />
          <span>{fetchingStatus}</span>
        </div>
      )}

      {/* Draggable Drawers */}
      <ProfileDrawer
        open={profileOpen}
        onOpenChange={setProfileOpen}
        profiles={profiles}
        activeProfileId={activeProfileId}
        progression={progression}
        onOpenRankDrawer={() => setRankDrawerOpen(true)}
        preferredLanguage={preferredLanguage}
        cloudSyncKey={cloudSyncKey}
        cloudSyncStatus={cloudSyncStatus}
        cloudSyncVersion={cloudSyncVersion}
        cloudSyncLastAt={cloudSyncLastAt}
        cloudSyncError={cloudSyncError}
        onSyncCloudNow={() => {
          void flushCloudSyncNow(false)
        }}
        onLinkCloudKey={handleLinkCloudKey}
        linkedFileName={linkedFileName}
        linkedFileNeedsReconnect={linkedFileNeedsReconnect}
        supportsDiskMemory={diskSupported}
        onSwitchProfile={handleSwitchProfile}
        onCreateProfile={handleCreateProfile}
        onUpdateProfilePatch={handleUpdateProfilePatch}
        onChangePreferredLanguage={handleChangePreferredLanguage}
        onDeleteProfile={handleDeleteProfile}
        onExportProfile={handleExportProfile}
        onImportProfile={handleImportProfile}
        onLinkNewMemoryFile={handleLinkNewMemoryFile}
        onOpenMemoryFile={handleOpenMemoryFile}
        onReconnectMemoryFile={handleReconnectMemoryFile}
        onUnlinkMemoryFile={handleUnlinkMemoryFile}
        onMergeUpstreamCatalog={handleMergeUpstreamCatalog}
        onOpenWelcomeWizard={openWelcomeWizard}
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
        books={booksData.books}
        taste={tasteData}
        follows={follows}
        knownTagKeys={Object.keys(tasteData.tag_weights ?? {})}
        fetchingReleases={fetchingReleases}
        expansionSuggestions={expansionSuggestions}
        liveExpansionHits={liveExpansionHits}
        scoutingExpansion={scoutingExpansion}
        onAddAuthor={handleAddAuthor}
        onMoveAuthor={handleMoveAuthor}
        onRemoveAuthor={handleRemoveAuthor}
        onToggleFollowAuthor={(authorId) => {
          const target = authorsData.authors.find((a) => a.id === authorId)
          if (target) handleToggleFollowAuthor({ author: target.name, author_id: target.id })
        }}
        onDismissSuggestion={handleDismissSuggestion}
        onScoutLiveExpansion={handleScoutLiveExpansion}
        onRefreshReleases={handleRefreshReleases}
        onOpenOnboarding={openAuthorOnboarding}
      />

      <TasteDrawer
        open={tasteOpen}
        onOpenChange={setTasteOpen}
        taste={tasteData}
        axes={themeAxes}
        themeCandidates={themeCandidates}
        themeTargets={themeTargets}
        dynamicThemes={dynamicThemes}
        horizonNudges={horizonNudges}
        scoutingThemeKey={scoutingThemeKey}
        onThemeDecision={handleThemeDecision}
        onScoutTheme={(k, lbl) => void handleScoutThemeLive(k, lbl)}
        onSelectTheme={(k) => {
          setActiveThemeKey(k)
          setTasteOpen(false)
        }}
        onOpenBook={(book) => {
          setTasteOpen(false)
          handleOpenDossier(book)
        }}
        onWatchAuthor={(name, tags) => handleAddAuthor(name, "watchlist", tags)}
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

      <TelemetryRankDrawer
        open={rankDrawerOpen}
        onOpenChange={setRankDrawerOpen}
        summary={progression}
        profileName={activeProfile.name}
        onPreviewRank={handlePreviewRankAnimation}
      />

      <TelemetryCelebrationOverlay
        celebration={activeCelebration}
        onDismiss={() => setActiveCelebration(null)}
        onOpenRankDrawer={() => setRankDrawerOpen(true)}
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
