/*
 * Zero-knowledge, end-to-end encrypted cloud profile sync via Cloudflare Workers + D1.
 *
 * Security model:
 *  - Each browser auto-generates a 120-bit cryptographic Sync Key
 *    (e.g. `K7M9-P4QX-R2VN-T8WJ-B3YF-C6HD`) stored in localStorage.
 *  - The raw Sync Key NEVER leaves the browser.
 *  - From the Sync Key we derive three domain-separated SHA-256 values:
 *      1. vaultId    = SHA-256("reading-sync:v1:id:" + key)    -> URL path lookup
 *      2. writeToken = SHA-256("reading-sync:v1:auth:" + key)  -> Bearer auth token
 *      3. encKey     = SHA-256("reading-sync:v1:enc:" + key)   -> AES-256-GCM key
 *  - Before upload, profiles are optionally gzip-compressed and encrypted with a
 *    fresh 96-bit random IV. Cloudflare D1 only ever sees opaque ciphertext.
 *  - Writes use optimistic concurrency (`expected_version`). If another device
 *    saved a newer version, a 409 Conflict returns the remote ciphertext; this
 *    client decrypts it, merges both profiles via `mergeProfileData`, and retries.
 */
import type { FollowState } from "./follows"
import {
  type MemoryAppId,
  type MemoryFileEnvelope,
  parseMemoryEnvelope,
} from "./local-memory"
import { mergeProfileData } from "./merge"
import { mergeProgressionRecords } from "./progression"

export const DEFAULT_SYNC_API_BASE =
  (typeof process !== "undefined" && process.env?.NEXT_PUBLIC_SYNC_API_URL) ||
  "https://reading-sync.davidparker.workers.dev"

export type CloudSyncState = "idle" | "syncing" | "synced" | "offline" | "error"

export interface CloudSyncMeta {
  syncKey: string
  version: number
  lastSyncedAt: string | null
  enabled: boolean
}

export type VaultEncoding = "aes-gcm-v1" | "aes-gcm-gzip-v1"

export interface EncryptedVaultPayload {
  ciphertext: string
  iv: string
  encoding: VaultEncoding
}

interface RemoteVaultWire extends EncryptedVaultPayload {
  app?: MemoryAppId
  version: number
  byte_length?: number
  updated_at?: string
}

export type PullCloudResult =
  | { status: "ok"; version: number; updatedAt: string; envelope: MemoryFileEnvelope }
  | { status: "not_found" }
  | { status: "error"; message: string; offline?: boolean }

export type PushCloudResult =
  | {
      status: "ok"
      version: number
      updatedAt: string
      byteLength: number
      mergedEnvelope?: MemoryFileEnvelope
    }
  | { status: "error"; message: string; offline?: boolean }

// Unambiguous Crockford-like Base32 (no 0/O, 1/I/L)
const KEY_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
const BASE32_KEY_RE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{24}$/
const GENERIC_KEY_RE = /^[A-Z0-9]{20,64}$/

export function generateSyncKey(): string {
  // 15 random bytes = 120 bits = exactly 24 base32 characters (5 bits each)
  const bytes = new Uint8Array(15)
  crypto.getRandomValues(bytes)
  let bits = 0
  let value = 0
  let raw = ""
  for (let i = 0; i < bytes.length; i++) {
    value = (value << 8) | bytes[i]
    bits += 8
    while (bits >= 5) {
      bits -= 5
      raw += KEY_ALPHABET[(value >>> bits) & 31]
    }
  }
  return formatSyncKey(raw)
}

export function formatSyncKey(compact: string): string {
  const clean = compact.toUpperCase().replace(/[^A-Z0-9]/g, "")
  if (clean.length === 24) {
    return clean.match(/.{1,4}/g)?.join("-") ?? clean
  }
  return clean
}

/**
 * Accepts a raw Sync Key (with or without dashes/spaces) or even a full
 * Magic Sync Link (`https://.../#sync=XXXX-...`) and returns the canonical key.
 */
export function normalizeSyncKey(input: string): string | null {
  let trimmed = input.trim()
  if (!trimmed) return null
  // Extract from full URL or hash fragment if pasted
  const hashMatch = /(?:#|&|\?)sync=([^&\s]+)/i.exec(trimmed)
  if (hashMatch) {
    try {
      trimmed = decodeURIComponent(hashMatch[1])
    } catch {
      trimmed = hashMatch[1]
    }
  }
  let compact = trimmed.toUpperCase().replace(/^SYNC[-:\s]+/, "").replace(/[^A-Z0-9]/g, "")
  // Friendly typo normalization for Base32 24-char keys
  if (compact.length === 24) {
    compact = compact.replace(/0/g, "O").replace(/1/g, "I")
    if (BASE32_KEY_RE.test(compact)) return formatSyncKey(compact)
  }
  if (GENERIC_KEY_RE.test(compact)) {
    return compact.length === 24 ? formatSyncKey(compact) : compact
  }
  return null
}

export function isValidSyncKey(input: string): boolean {
  return normalizeSyncKey(input) !== null
}

export function extractSyncKeyFromHash(hash: string): string | null {
  if (!hash) return null
  const match = /(?:^#|&)sync=([^&\s]+)/i.exec(hash.trim())
  if (!match) return null
  try {
    return normalizeSyncKey(decodeURIComponent(match[1]))
  } catch {
    return normalizeSyncKey(match[1])
  }
}

export function buildMagicSyncLink(syncKey: string, baseUrl?: string): string {
  const normalized = normalizeSyncKey(syncKey) ?? syncKey.trim()
  const base =
    baseUrl ??
    (typeof window !== "undefined"
      ? `${window.location.origin}${window.location.pathname}`
      : "https://perihelion.davidparker.se/")
  return `${base.replace(/#.*$/, "")}#sync=${encodeURIComponent(normalized)}`
}

// ---------------------------------------------------------------- crypto

function bytesToHex(bytes: Uint8Array): string {
  let out = ""
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0")
  }
  return out
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = ""
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(bin)
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64.replace(/\s/g, ""))
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i)
  }
  return out
}

async function sha256Bytes(text: string): Promise<Uint8Array<ArrayBuffer>> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))
  return new Uint8Array(digest)
}

export interface DerivedSyncCredentials {
  normalizedKey: string
  vaultId: string
  writeToken: string
  encKey: CryptoKey
}

export async function deriveSyncCredentials(syncKey: string): Promise<DerivedSyncCredentials> {
  const normalizedKey = normalizeSyncKey(syncKey)
  if (!normalizedKey) {
    throw new Error("Invalid Sync Key format")
  }
  const [idBytes, authBytes, encBytes] = await Promise.all([
    sha256Bytes(`reading-sync:v1:id:${normalizedKey}`),
    sha256Bytes(`reading-sync:v1:auth:${normalizedKey}`),
    sha256Bytes(`reading-sync:v1:enc:${normalizedKey}`),
  ])
  const encKey = await crypto.subtle.importKey(
    "raw",
    encBytes,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  )
  return {
    normalizedKey,
    vaultId: bytesToHex(idBytes),
    writeToken: bytesToHex(authBytes),
    encKey,
  }
}

async function gzipCompress(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer> | null> {
  if (typeof CompressionStream === "undefined") return null
  try {
    const cs = new CompressionStream("gzip")
    const stream = new Blob([bytes]).stream().pipeThrough(cs)
    const buf = await new Response(stream).arrayBuffer()
    return new Uint8Array(buf)
  } catch {
    return null
  }
}

async function gzipDecompress(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  if (typeof DecompressionStream === "undefined") {
    throw new Error("Browser lacks gzip decompression support")
  }
  const ds = new DecompressionStream("gzip")
  const stream = new Blob([bytes]).stream().pipeThrough(ds)
  const buf = await new Response(stream).arrayBuffer()
  return new Uint8Array(buf)
}

/** Strip catalog-owned dense vector embeddings before cloud serialization. */
function compactEnvelopeForCloud(envelope: MemoryFileEnvelope): MemoryFileEnvelope {
  const books = envelope.state.booksData.books
  const needsStrip = books.some((b) => Array.isArray(b.embedding) && b.embedding.length > 0)
  if (!needsStrip) return envelope
  return {
    ...envelope,
    state: {
      ...envelope.state,
      booksData: {
        ...envelope.state.booksData,
        books: books.map((b) => {
          if (!b.embedding) return b
          const copy = { ...b }
          delete copy.embedding
          return copy
        }),
      },
    },
  }
}

export async function encryptEnvelope(
  syncKey: string,
  envelope: MemoryFileEnvelope
): Promise<EncryptedVaultPayload> {
  const { encKey } = await deriveSyncCredentials(syncKey)
  const compact = compactEnvelopeForCloud(envelope)
  const rawBytes = new Uint8Array(new TextEncoder().encode(JSON.stringify(compact)))
  const compressed = await gzipCompress(rawBytes)
  const plaintext = compressed ?? rawBytes
  const encoding: VaultEncoding = compressed ? "aes-gcm-gzip-v1" : "aes-gcm-v1"

  const iv = new Uint8Array(12)
  crypto.getRandomValues(iv)
  const encryptedBuf = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, encKey, plaintext)
  return {
    ciphertext: bytesToBase64(new Uint8Array(encryptedBuf)),
    iv: bytesToBase64(iv),
    encoding,
  }
}

export async function decryptEnvelope(
  syncKey: string,
  payload: EncryptedVaultPayload,
  expectedApp: MemoryAppId
): Promise<MemoryFileEnvelope> {
  const { encKey } = await deriveSyncCredentials(syncKey)
  const iv = new Uint8Array(base64ToBytes(payload.iv))
  const cipherBytes = new Uint8Array(base64ToBytes(payload.ciphertext))

  let plainBuf: ArrayBuffer
  try {
    plainBuf = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, encKey, cipherBytes)
  } catch {
    throw new Error("Could not decrypt profile — verify your Sync Key")
  }

  let rawBytes: Uint8Array = new Uint8Array(plainBuf)
  if (payload.encoding === "aes-gcm-gzip-v1") {
    rawBytes = await gzipDecompress(new Uint8Array(plainBuf))
  }
  const text = new TextDecoder().decode(rawBytes)
  const envelope = parseMemoryEnvelope(text, expectedApp)
  if (!envelope) {
    throw new Error("Decrypted vault did not contain a valid profile")
  }
  return envelope
}

// ---------------------------------------------------------------- merge

function mergeFollowStates(local?: FollowState, remote?: FollowState): FollowState | undefined {
  if (!local && !remote) return undefined
  if (!local) return remote
  if (!remote) return local
  return {
    authors: { ...remote.authors, ...local.authors },
    series: { ...remote.series, ...local.series },
    known: Array.from(new Set([...(remote.known ?? []), ...(local.known ?? [])])),
    dates: { ...remote.dates, ...local.dates },
    seen: Array.from(new Set([...(remote.seen ?? []), ...(local.seen ?? [])])),
  }
}

function mergeMarginalia(
  local?: Record<string, string>,
  remote?: Record<string, string>
): Record<string, string> | undefined {
  if (!local && !remote) return undefined
  const out: Record<string, string> = { ...(remote ?? {}) }
  for (const [k, v] of Object.entries(local ?? {})) {
    if (v.trim().length > 0 || !(k in out)) out[k] = v
  }
  return out
}

export function mergeMemoryEnvelopes(
  local: MemoryFileEnvelope,
  remote: MemoryFileEnvelope
): MemoryFileEnvelope {
  const mergedState = mergeProfileData(local.state, remote.state, { addNew: true })
  const mergedSeenHonors =
    local.seen_honors || remote.seen_honors
      ? Array.from(new Set([...(remote.seen_honors ?? []), ...(local.seen_honors ?? [])]))
      : undefined
  return {
    app: local.app,
    schema_version: 1,
    saved_at: new Date().toISOString(),
    profile_name: local.profile_name || remote.profile_name,
    preferred_language: local.preferred_language ?? remote.preferred_language,
    catalog_fingerprint: local.catalog_fingerprint ?? remote.catalog_fingerprint,
    state: mergedState,
    follows: mergeFollowStates(local.follows, remote.follows),
    seen_honors: mergedSeenHonors,
    progression: mergeProgressionRecords(local.progression, remote.progression),
    marginalia: mergeMarginalia(local.marginalia, remote.marginalia),
  }
}

// ---------------------------------------------------------------- storage

export function cloudSyncStorageKey(app: MemoryAppId, profileId = "default"): string {
  if (app === "perihelion" && profileId !== "default") {
    return `perihelion_cloud_sync_${profileId}_v1`
  }
  return `${app}_cloud_sync_v1`
}

export function loadCloudSyncMeta(storageKey: string): CloudSyncMeta | null {
  if (typeof window === "undefined") return null
  try {
    const raw = localStorage.getItem(storageKey)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<CloudSyncMeta>
    const key = typeof parsed.syncKey === "string" ? normalizeSyncKey(parsed.syncKey) : null
    if (!key) return null
    return {
      syncKey: key,
      version: typeof parsed.version === "number" && Number.isInteger(parsed.version) && parsed.version >= 0 ? parsed.version : 0,
      lastSyncedAt: typeof parsed.lastSyncedAt === "string" ? parsed.lastSyncedAt : null,
      enabled: parsed.enabled !== false,
    }
  } catch {
    return null
  }
}

export function saveCloudSyncMeta(storageKey: string, meta: CloudSyncMeta): void {
  if (typeof window === "undefined") return
  try {
    localStorage.setItem(storageKey, JSON.stringify(meta))
  } catch {
    // Ignore storage quota errors
  }
}

export function ensureCloudSyncMeta(storageKey: string): CloudSyncMeta {
  const existing = loadCloudSyncMeta(storageKey)
  if (existing) return existing
  const created: CloudSyncMeta = {
    syncKey: generateSyncKey(),
    version: 0,
    lastSyncedAt: null,
    enabled: true,
  }
  saveCloudSyncMeta(storageKey, created)
  return created
}

export async function requestPersistentStorage(): Promise<boolean> {
  if (typeof navigator === "undefined" || !navigator.storage?.persist) return false
  try {
    return await navigator.storage.persist()
  } catch {
    return false
  }
}

// ---------------------------------------------------------------- network API

function isNetworkFailure(err: unknown): boolean {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true
  if (err instanceof TypeError) return true
  return false
}

export async function pullCloudProfile(opts: {
  app: MemoryAppId
  syncKey: string
  apiBase?: string
  fetchImpl?: typeof fetch
}): Promise<PullCloudResult> {
  const apiBase = (opts.apiBase ?? DEFAULT_SYNC_API_BASE).replace(/\/+$/, "")
  const fetchFn = opts.fetchImpl ?? fetch
  try {
    const creds = await deriveSyncCredentials(opts.syncKey)
    const res = await fetchFn(`${apiBase}/v1/vault/${opts.app}/${creds.vaultId}`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${creds.writeToken}`,
      },
      cache: "no-store",
    })
    if (res.status === 404) return { status: "not_found" }
    if (!res.ok) {
      const errBody = (await res.json().catch(() => ({}))) as { error?: string }
      return { status: "error", message: errBody.error || `HTTP ${res.status}` }
    }
    const wire = (await res.json()) as RemoteVaultWire
    const envelope = await decryptEnvelope(creds.normalizedKey, wire, opts.app)
    return {
      status: "ok",
      version: wire.version,
      updatedAt: wire.updated_at ?? envelope.saved_at,
      envelope,
    }
  } catch (err) {
    return {
      status: "error",
      message: err instanceof Error ? err.message : "Cloud pull failed",
      offline: isNetworkFailure(err),
    }
  }
}

export async function pushCloudProfile(opts: {
  app: MemoryAppId
  syncKey: string
  envelope: MemoryFileEnvelope
  expectedVersion: number
  apiBase?: string
  fetchImpl?: typeof fetch
  maxRetries?: number
}): Promise<PushCloudResult> {
  const apiBase = (opts.apiBase ?? DEFAULT_SYNC_API_BASE).replace(/\/+$/, "")
  const fetchFn = opts.fetchImpl ?? fetch
  const maxRetries = opts.maxRetries ?? 3

  try {
    const creds = await deriveSyncCredentials(opts.syncKey)
    let workingEnvelope = opts.envelope
    let expectedVersion = opts.expectedVersion
    let didMergeRemote = false

    for (let attempt = 0; attempt < maxRetries; attempt++) {
      const encrypted = await encryptEnvelope(creds.normalizedKey, workingEnvelope)
      const res = await fetchFn(`${apiBase}/v1/vault/${opts.app}/${creds.vaultId}`, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${creds.writeToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          expected_version: expectedVersion,
          ciphertext: encrypted.ciphertext,
          iv: encrypted.iv,
          encoding: encrypted.encoding,
        }),
        cache: "no-store",
      })

      if (res.ok) {
        const data = (await res.json()) as {
          version: number
          updated_at?: string
          byte_length?: number
        }
        return {
          status: "ok",
          version: data.version,
          updatedAt: data.updated_at ?? new Date().toISOString(),
          byteLength: data.byte_length ?? encrypted.ciphertext.length,
          mergedEnvelope: didMergeRemote ? workingEnvelope : undefined,
        }
      }

      if (res.status === 409) {
        const conflict = (await res.json().catch(() => ({}))) as {
          current_version?: number
          vault?: RemoteVaultWire | null
        }
        expectedVersion = typeof conflict.current_version === "number" ? conflict.current_version : 0
        if (conflict.vault) {
          const remoteEnv = await decryptEnvelope(creds.normalizedKey, conflict.vault, opts.app)
          workingEnvelope = mergeMemoryEnvelopes(workingEnvelope, remoteEnv)
          didMergeRemote = true
        }
        continue
      }

      const errBody = (await res.json().catch(() => ({}))) as { error?: string }
      return { status: "error", message: errBody.error || `HTTP ${res.status}` }
    }

    return { status: "error", message: "Sync conflict persisted after retries" }
  } catch (err) {
    return {
      status: "error",
      message: err instanceof Error ? err.message : "Cloud save failed",
      offline: isNetworkFailure(err),
    }
  }
}

export async function deleteCloudProfile(opts: {
  app: MemoryAppId
  syncKey: string
  apiBase?: string
  fetchImpl?: typeof fetch
}): Promise<{ ok: boolean; message?: string }> {
  const apiBase = (opts.apiBase ?? DEFAULT_SYNC_API_BASE).replace(/\/+$/, "")
  const fetchFn = opts.fetchImpl ?? fetch
  try {
    const creds = await deriveSyncCredentials(opts.syncKey)
    const res = await fetchFn(`${apiBase}/v1/vault/${opts.app}/${creds.vaultId}`, {
      method: "DELETE",
      headers: {
        Authorization: `Bearer ${creds.writeToken}`,
      },
      cache: "no-store",
    })
    if (res.status === 404 || res.ok) return { ok: true }
    const errBody = (await res.json().catch(() => ({}))) as { error?: string }
    return { ok: false, message: errBody.error || `HTTP ${res.status}` }
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : "Delete failed" }
  }
}
