/**
 * Reading Sync — Zero-knowledge E2E encrypted profile sync Worker + D1.
 *
 * Shared backend for Perihelion (perihelion.davidparker.se) and
 * Emberglass (emberglass.davidparker.se).
 *
 * Security model:
 * - The browser holds a random Sync Key and never sends it to this Worker.
 * - Client derives three domain-separated SHA-256 outputs from the Sync Key:
 *     1. vaultId     (64-char hex)  — opaque lookup key in D1
 *     2. writeToken  (64-char hex)  — Bearer credential; Worker stores SHA-256(writeToken)
 *     3. encKey      (AES-256-GCM)  — stays strictly in the browser
 * - Every read, write, and delete authenticates with `writeToken` compared in
 *   constant time against the stored `auth_hash`.
 * - Writes use optimistic concurrency (`expected_version`) so multiple devices
 *   can resolve conflicts by decrypting, merging, and retrying without losing edits.
 */

const VALID_APPS = new Set(["perihelion", "emberglass"] as const)
type SyncApp = "perihelion" | "emberglass"

const VALID_ENCODINGS = new Set(["aes-gcm-v1", "aes-gcm-gzip-v1"] as const)
type VaultEncoding = "aes-gcm-v1" | "aes-gcm-gzip-v1"

const HEX_64_RE = /^[0-9a-f]{64}$/
const BASE64_RE = /^[A-Za-z0-9+/=_-]+$/
const MAX_CIPHERTEXT_CHARS = 524_288 // 512 KB base64 (~1.5+ MB raw JSON after gzip)
const MAX_BODY_BYTES = 560_000

const DEFAULT_ALLOWED_ORIGINS = [
  "https://perihelion.davidparker.se",
  "https://emberglass.davidparker.se",
]

interface VaultRow {
  vault_id: string
  app: SyncApp
  auth_hash: string
  version: number
  ciphertext: string
  iv: string
  encoding: VaultEncoding
  byte_length: number
  created_at: string
  updated_at: string
}

interface PutVaultBody {
  expected_version: number
  ciphertext: string
  iv: string
  encoding: VaultEncoding
}

interface SubtleWithTimingSafeEqual extends SubtleCrypto {
  timingSafeEqual?: (a: ArrayBufferView | ArrayBuffer, b: ArrayBufferView | ArrayBuffer) => boolean
}

function parseAllowedOrigins(raw: string | undefined): Set<string> {
  const set = new Set<string>(DEFAULT_ALLOWED_ORIGINS)
  if (!raw) return set
  for (const entry of raw.split(",")) {
    const trimmed = entry.trim()
    if (trimmed) set.add(trimmed)
  }
  return set
}

function isAllowedOrigin(origin: string | null, allowed: Set<string>): boolean {
  if (!origin) return false
  if (allowed.has(origin)) return true
  try {
    const parsed = new URL(origin)
    if (
      parsed.protocol === "http:" &&
      (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")
    ) {
      return true
    }
  } catch {
    return false
  }
  return false
}

function buildHeaders(origin: string | null, allowed: Set<string>, allowAnyOrigin = false): Headers {
  const headers = new Headers({
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    Vary: "Origin",
  })
  if (allowAnyOrigin) {
    headers.set("Access-Control-Allow-Origin", "*")
  } else if (origin && isAllowedOrigin(origin, allowed)) {
    headers.set("Access-Control-Allow-Origin", origin)
    headers.set("Access-Control-Allow-Methods", "GET, PUT, DELETE, OPTIONS")
    headers.set("Access-Control-Allow-Headers", "Authorization, Content-Type")
    headers.set("Access-Control-Max-Age", "86400")
  }
  return headers
}

function jsonResponse(
  payload: unknown,
  status: number,
  origin: string | null,
  allowed: Set<string>,
  allowAnyOrigin = false
): Response {
  const headers = buildHeaders(origin, allowed, allowAnyOrigin)
  headers.set("Content-Type", "application/json; charset=utf-8")
  return new Response(JSON.stringify(payload), { status, headers })
}

async function sha256Bytes(text: string): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))
  return new Uint8Array(digest)
}

function bytesToHex(bytes: Uint8Array): string {
  let out = ""
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0")
  }
  return out
}

function hexToBytes(hex: string): Uint8Array | null {
  if (!HEX_64_RE.test(hex)) return null
  const out = new Uint8Array(32)
  for (let i = 0; i < 32; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  }
  return out
}

function constantTimeEqual32(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== 32 || b.byteLength !== 32) return false
  const subtle = crypto.subtle as SubtleWithTimingSafeEqual
  if (typeof subtle.timingSafeEqual === "function") {
    return subtle.timingSafeEqual(a, b)
  }
  let diff = 0
  for (let i = 0; i < 32; i++) {
    diff |= a[i] ^ b[i]
  }
  return diff === 0
}

function extractWriteToken(request: Request): string | null {
  const auth = request.headers.get("Authorization")
  if (!auth) return null
  const match = /^Bearer\s+([0-9a-f]{64})$/i.exec(auth.trim())
  return match ? match[1].toLowerCase() : null
}

async function readBoundedUtf8(
  request: Request,
  maxBytes: number
): Promise<{ ok: true; text: string } | { ok: false; status: number; error: string }> {
  const contentLengthHeader = request.headers.get("Content-Length")
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader)
    if (Number.isFinite(declared) && declared > maxBytes) {
      return { ok: false, status: 413, error: "payload_too_large" }
    }
  }
  if (!request.body) {
    return { ok: false, status: 400, error: "empty_body" }
  }
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel()
        return { ok: false, status: 413, error: "payload_too_large" }
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return { ok: true, text: new TextDecoder().decode(merged) }
}

function validatePutBody(raw: unknown): { ok: true; body: PutVaultBody } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "invalid_json_object" }
  }
  const obj = raw as Record<string, unknown>
  const expectedVersion = obj.expected_version
  if (
    typeof expectedVersion !== "number" ||
    !Number.isInteger(expectedVersion) ||
    expectedVersion < 0 ||
    expectedVersion > 1_000_000_000
  ) {
    return { ok: false, error: "invalid_expected_version" }
  }
  const encoding = obj.encoding
  if (typeof encoding !== "string" || !VALID_ENCODINGS.has(encoding as VaultEncoding)) {
    return { ok: false, error: "invalid_encoding" }
  }
  const iv = obj.iv
  if (typeof iv !== "string" || iv.length < 16 || iv.length > 24 || !BASE64_RE.test(iv)) {
    return { ok: false, error: "invalid_iv" }
  }
  const ciphertext = obj.ciphertext
  if (
    typeof ciphertext !== "string" ||
    ciphertext.length === 0 ||
    ciphertext.length > MAX_CIPHERTEXT_CHARS ||
    !BASE64_RE.test(ciphertext)
  ) {
    return { ok: false, error: "invalid_ciphertext" }
  }
  return {
    ok: true,
    body: {
      expected_version: expectedVersion,
      ciphertext,
      iv,
      encoding: encoding as VaultEncoding,
    },
  }
}

function serializeVault(row: VaultRow) {
  return {
    app: row.app,
    version: row.version,
    ciphertext: row.ciphertext,
    iv: row.iv,
    encoding: row.encoding,
    byte_length: row.byte_length,
    updated_at: row.updated_at,
  }
}

function logEvent(fields: Record<string, unknown>): void {
  console.log(JSON.stringify({ service: "reading-sync", ...fields }))
}

async function handleVaultRequest(
  request: Request,
  env: Env,
  app: SyncApp,
  vaultId: string,
  origin: string | null,
  allowedOrigins: Set<string>,
  startedAt: number
): Promise<Response> {
  const writeToken = extractWriteToken(request)
  if (!writeToken) {
    logEvent({ event: "auth_missing", method: request.method, app, status: 401 })
    return jsonResponse({ error: "unauthorized" }, 401, origin, allowedOrigins)
  }

  const presentedHashBytes = await sha256Bytes(writeToken)
  const presentedHashHex = bytesToHex(presentedHashBytes)

  if (request.method === "GET") {
    const row = await env.SYNC_DB.prepare(
      "SELECT vault_id, app, auth_hash, version, ciphertext, iv, encoding, byte_length, created_at, updated_at FROM vaults WHERE vault_id = ? AND app = ?"
    )
      .bind(vaultId, app)
      .first<VaultRow>()

    if (!row) {
      logEvent({ event: "vault_get", app, status: 404, duration_ms: Date.now() - startedAt })
      return jsonResponse({ error: "not_found" }, 404, origin, allowedOrigins)
    }

    const storedHashBytes = hexToBytes(row.auth_hash)
    if (!storedHashBytes || !constantTimeEqual32(presentedHashBytes, storedHashBytes)) {
      logEvent({ event: "vault_get_forbidden", app, status: 403, duration_ms: Date.now() - startedAt })
      return jsonResponse({ error: "forbidden" }, 403, origin, allowedOrigins)
    }

    logEvent({
      event: "vault_get",
      app,
      status: 200,
      version: row.version,
      bytes: row.byte_length,
      duration_ms: Date.now() - startedAt,
    })
    return jsonResponse({ ok: true, ...serializeVault(row) }, 200, origin, allowedOrigins)
  }

  if (request.method === "PUT") {
    const rawBody = await readBoundedUtf8(request, MAX_BODY_BYTES)
    if (!rawBody.ok) {
      logEvent({ event: "vault_put_rejected", app, status: rawBody.status, error: rawBody.error })
      return jsonResponse({ error: rawBody.error }, rawBody.status, origin, allowedOrigins)
    }

    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(rawBody.text)
    } catch {
      return jsonResponse({ error: "malformed_json" }, 400, origin, allowedOrigins)
    }

    const validated = validatePutBody(parsedJson)
    if (!validated.ok) {
      return jsonResponse({ error: validated.error }, 400, origin, allowedOrigins)
    }

    const { expected_version, ciphertext, iv, encoding } = validated.body
    const byteLength = ciphertext.length
    const now = new Date().toISOString()

    const existing = await env.SYNC_DB.prepare(
      "SELECT vault_id, app, auth_hash, version, ciphertext, iv, encoding, byte_length, created_at, updated_at FROM vaults WHERE vault_id = ? AND app = ?"
    )
      .bind(vaultId, app)
      .first<VaultRow>()

    if (!existing) {
      if (expected_version !== 0) {
        logEvent({ event: "vault_put_conflict_missing", app, status: 409, expected_version })
        return jsonResponse(
          { error: "version_conflict", current_version: 0, vault: null },
          409,
          origin,
          allowedOrigins
        )
      }

      try {
        await env.SYNC_DB.prepare(
          "INSERT INTO vaults (vault_id, app, auth_hash, version, ciphertext, iv, encoding, byte_length, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?)"
        )
          .bind(vaultId, app, presentedHashHex, ciphertext, iv, encoding, byteLength, now, now)
          .run()

        logEvent({
          event: "vault_created",
          app,
          status: 201,
          version: 1,
          bytes: byteLength,
          duration_ms: Date.now() - startedAt,
        })
        return jsonResponse(
          { ok: true, app, version: 1, byte_length: byteLength, updated_at: now },
          201,
          origin,
          allowedOrigins
        )
      } catch {
        // Handle concurrent first-write race: re-read winner and return 409 if authorized
        const raced = await env.SYNC_DB.prepare(
          "SELECT vault_id, app, auth_hash, version, ciphertext, iv, encoding, byte_length, created_at, updated_at FROM vaults WHERE vault_id = ? AND app = ?"
        )
          .bind(vaultId, app)
          .first<VaultRow>()

        if (!raced) throw new Error("Failed to insert vault")
        const racedHashBytes = hexToBytes(raced.auth_hash)
        if (!racedHashBytes || !constantTimeEqual32(presentedHashBytes, racedHashBytes)) {
          return jsonResponse({ error: "forbidden" }, 403, origin, allowedOrigins)
        }
        return jsonResponse(
          { error: "version_conflict", current_version: raced.version, vault: serializeVault(raced) },
          409,
          origin,
          allowedOrigins
        )
      }
    }

    const storedHashBytes = hexToBytes(existing.auth_hash)
    if (!storedHashBytes || !constantTimeEqual32(presentedHashBytes, storedHashBytes)) {
      logEvent({ event: "vault_put_forbidden", app, status: 403, duration_ms: Date.now() - startedAt })
      return jsonResponse({ error: "forbidden" }, 403, origin, allowedOrigins)
    }

    if (expected_version !== existing.version) {
      logEvent({
        event: "vault_put_conflict",
        app,
        status: 409,
        expected_version,
        current_version: existing.version,
        duration_ms: Date.now() - startedAt,
      })
      return jsonResponse(
        {
          error: "version_conflict",
          current_version: existing.version,
          vault: serializeVault(existing),
        },
        409,
        origin,
        allowedOrigins
      )
    }

    const updateRes = await env.SYNC_DB.prepare(
      "UPDATE vaults SET version = version + 1, ciphertext = ?, iv = ?, encoding = ?, byte_length = ?, updated_at = ? WHERE vault_id = ? AND app = ? AND version = ?"
    )
      .bind(ciphertext, iv, encoding, byteLength, now, vaultId, app, expected_version)
      .run()

    if ((updateRes.meta?.changes ?? 0) !== 1) {
      const latest = await env.SYNC_DB.prepare(
        "SELECT vault_id, app, auth_hash, version, ciphertext, iv, encoding, byte_length, created_at, updated_at FROM vaults WHERE vault_id = ? AND app = ?"
      )
        .bind(vaultId, app)
        .first<VaultRow>()

      return jsonResponse(
        {
          error: "version_conflict",
          current_version: latest?.version ?? 0,
          vault: latest ? serializeVault(latest) : null,
        },
        409,
        origin,
        allowedOrigins
      )
    }

    const nextVersion = existing.version + 1
    logEvent({
      event: "vault_updated",
      app,
      status: 200,
      version: nextVersion,
      bytes: byteLength,
      duration_ms: Date.now() - startedAt,
    })
    return jsonResponse(
      { ok: true, app, version: nextVersion, byte_length: byteLength, updated_at: now },
      200,
      origin,
      allowedOrigins
    )
  }

  if (request.method === "DELETE") {
    const existing = await env.SYNC_DB.prepare(
      "SELECT auth_hash FROM vaults WHERE vault_id = ? AND app = ?"
    )
      .bind(vaultId, app)
      .first<{ auth_hash: string }>()

    if (!existing) {
      return jsonResponse({ error: "not_found" }, 404, origin, allowedOrigins)
    }

    const storedHashBytes = hexToBytes(existing.auth_hash)
    if (!storedHashBytes || !constantTimeEqual32(presentedHashBytes, storedHashBytes)) {
      return jsonResponse({ error: "forbidden" }, 403, origin, allowedOrigins)
    }

    await env.SYNC_DB.prepare("DELETE FROM vaults WHERE vault_id = ? AND app = ?")
      .bind(vaultId, app)
      .run()

    logEvent({ event: "vault_deleted", app, status: 200, duration_ms: Date.now() - startedAt })
    return jsonResponse({ ok: true, deleted: true }, 200, origin, allowedOrigins)
  }

  return jsonResponse({ error: "method_not_allowed" }, 405, origin, allowedOrigins)
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const startedAt = Date.now()
    const origin = request.headers.get("Origin")
    const allowedOrigins = parseAllowedOrigins(env.ALLOWED_ORIGINS)

    try {
      const url = new URL(request.url)

      if (request.method === "OPTIONS") {
        if (origin && !isAllowedOrigin(origin, allowedOrigins)) {
          return jsonResponse({ error: "origin_not_allowed" }, 403, origin, allowedOrigins)
        }
        return new Response(null, {
          status: 204,
          headers: buildHeaders(origin, allowedOrigins),
        })
      }

      if (url.pathname === "/health" && request.method === "GET") {
        return jsonResponse(
          {
            ok: true,
            service: "reading-sync",
            apps: ["perihelion", "emberglass"],
            encryption: "client-side-aes-256-gcm",
          },
          200,
          origin,
          allowedOrigins,
          true
        )
      }

      // Reject disallowed browser origins explicitly on API routes
      if (origin && !isAllowedOrigin(origin, allowedOrigins)) {
        logEvent({ event: "cors_blocked", method: request.method, status: 403 })
        return jsonResponse({ error: "origin_not_allowed" }, 403, origin, allowedOrigins)
      }

      const match = /^\/v1\/vault\/([a-z]+)\/([0-9a-f]{64})$/.exec(url.pathname)
      if (!match) {
        return jsonResponse({ error: "not_found" }, 404, origin, allowedOrigins)
      }

      const [, rawApp, vaultId] = match
      if (!VALID_APPS.has(rawApp as SyncApp)) {
        return jsonResponse({ error: "invalid_app" }, 400, origin, allowedOrigins)
      }

      return await handleVaultRequest(
        request,
        env,
        rawApp as SyncApp,
        vaultId,
        origin,
        allowedOrigins,
        startedAt
      )
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.error(
        JSON.stringify({
          service: "reading-sync",
          event: "unhandled_error",
          method: request.method,
          error: message,
          duration_ms: Date.now() - startedAt,
        })
      )
      return jsonResponse({ error: "internal_server_error" }, 500, origin, allowedOrigins)
    }
  },
} satisfies ExportedHandler<Env>
